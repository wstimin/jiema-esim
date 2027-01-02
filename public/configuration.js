import {esc as e,notify} from './common.js'

export function effective(d){
  const items=[
    ['结算汇率','¥ '+d.fx,'每美元折合人民币'],
    ['固定汇率卡种',d.effective.fixed+' 种','沿用创建时汇率'],
    ['资源总上限',d.effective.auto+d.effective.tools+' 个','当前配置实际生效值'],
    ['工具计费',!d.tools_enabled?'入口关闭':d.tools_cdk?'按次收费':'免费','在账号工具页管理']
  ]
  return items.map(([label,value,note])=>`<div><small>${label}</small><strong>${e(value)}</strong><small>${note}</small></div>`).join('')
}
const receipts={
  exchangeRate:d=>'每美元折合 ¥ '+d.fx,
  proxy:d=>(d.auto_proxy_enabled&&d.effective.networkCount?'已启用':'未启用')+' · 已存 '+d.effective.networkCount+' 条地址',
  phone:d=>d.phone_verify?'开关已开启':'开关已关闭',
  concurrency:d=>{
    const auto=d.effective.auto,tools=d.effective.tools
    const capped=Number.isSafeInteger(d.auto_concurrency)&&d.auto_concurrency>auto
    return '实际生效：自动接码 '+auto+(capped?'（设定 '+d.auto_concurrency+'，代理节点 '+d.effective.networkCount+' 个，按节点数×2 限制）':'')+' · 账号工具 '+tools+' · 合计 '+(auto+tools)
  }
}
export function bindBusiness(d,post,safe,proxyStatusHtml){
  const root=document.querySelector('#view')
  let saving=false
  const dirty=new Set()
  for(const form of root.querySelectorAll('form')){
    const section=form.elements.section?.value||form.id
    if(!Object.hasOwn(receipts,section))continue
    const state=document.createElement('div')
    state.className='configReceipt'
    state.setAttribute('role','status')
    form.prepend(state)
    const show=prefix=>{state.textContent=prefix+' · V'+d.versions[section]+' · '+receipts[section](d)}
    show('已保存')
    form.oninput=()=>{
      dirty.add(form)
      state.dataset.state='pending'
      show('有修改未保存')
    }
    form.onsubmit=ev=>{
      ev.stopPropagation()
      ev.preventDefault()
      if(saving)return
      const body=Object.fromEntries(new FormData(form))
      body.revision=d.versions[section]
      const controls=Array.from(form.elements).filter(x=>!x.disabled)
      saving=true
      for(const el of controls)el.disabled=true
      state.textContent='正在核对版本并保存…'
      safe(async()=>{
        try{
          const result=await post(section==='exchangeRate'?'exchangeRate':'settings',body)
          if(!form.isConnected)return
          const fresh=result.business
          if(fresh.versions[section]!==result.revision)throw Error('配置再次发生变化，请刷新核对')
          // Keep other forms, including their original revisions and unsaved drafts.
          d.versions[section]=result.revision
          if(section==='exchangeRate')form.elements.previous.value=fresh.fx
          if(section==='proxy'){
            form.elements.auto_proxy.value=''
            form.elements.clearNetwork.checked=false
            root.querySelector('#proxyStatus').innerHTML=proxyStatusHtml(fresh.proxyNodes)
          }
          root.querySelector('#effectiveConfig').innerHTML=effective(fresh)
          d.effective=fresh.effective
          if(section==='exchangeRate')d.fx=fresh.fx
          if(section==='proxy')d.auto_proxy_enabled=fresh.auto_proxy_enabled
          if(section==='phone')d.phone_verify=fresh.phone_verify
          if(section==='concurrency'){
            d.auto_concurrency=fresh.auto_concurrency
            d.tools_concurrency=fresh.tools_concurrency
            form.elements.auto_concurrency.value=fresh.auto_concurrency
            form.elements.tools_concurrency.value=fresh.tools_concurrency
          }
          for(const item of root.querySelectorAll('form')){
            const k=item.elements.section?.value||item.id
            const note=item.querySelector('.configReceipt')
            if(note&&d.versions[k]!==fresh.versions[k]){
              note.dataset.state='error'
              note.textContent='此组已在其他窗口更新，请先保留草稿并刷新核对'
            }
          }
          const other=root.querySelector('#settings-concurrency .configReceipt')
          if(section==='proxy'&&other&&!other.dataset.state?.match(/pending|error/) && d.versions.concurrency===fresh.versions.concurrency)
            other.textContent='已保存 · V'+d.versions.concurrency+' · '+receipts.concurrency(d)
          dirty.delete(form)
          state.dataset.state='saved'
          show('已保存并回读')
          notify('设置已保存')
        }catch(err){
          state.dataset.state='error'
          state.textContent=err.message
          throw err
        }finally{
          saving=false
          for(const el of controls)el.disabled=false
        }
      })
    }
  }
  return {dirty:()=>dirty.size>0,canLeave:()=>{
    if(saving){notify('正在保存设置，请稍后再试');return false}
    return !dirty.size||confirm('还有未保存的业务设置，确定放弃修改吗？')
  }}
}

export function relations(s){
  const a=s.impact,n=a.orders+a.phones
  return `<div class="sourceRelations"><span>${a.projects} 项目 · ${a.goods} 卡种</span>
    <small class="${n?'attention':''}">${n?'订单 '+a.orders+' · 手机 '+a.phones:'无未结记录'}</small></div>`
}

let previewNumber=0
export function clearPreview(){
  const target=document.querySelector('#impactReview')
  if(!target)return true
  if(target.dataset.saving){notify('正在提交供应商状态变更');return false}
  previewNumber++
  target.hidden=true
  target.replaceChildren()
  return true
}
export async function reviewChange(sources,ids,enabled,post,apply,safe){
  const target=document.querySelector('#impactReview')
  if(!clearPreview())return
  const requestNumber=previewNumber
  const versions=Object.fromEntries(sources.filter(s=>ids.includes(s.id)).map(s=>[s.id,s.revision]))
  const request={ids,enabled,versions}
  const result=await post('sourceImpact',request)
  if(!target?.isConnected||requestNumber!==previewNumber)return
  const {changed,projects,goods,review}=result
  const action=enabled?'启用':'停用'
  const list=rows=>rows.length?rows.map(x=>e(x.name)+' (#'+x.id+')').join('、'):'无'
  const total=k=>changed.reduce((n,s)=>n+s[k],0)
  target.innerHTML=`<div class="row"><strong>确认${action} ${changed.length} 家供应商</strong>
    <button type="button" class="link" data-dismiss>取消</button></div>
    <p>${list(changed)}</p>
    <dl class="impactList">
      ${enabled?'':'<div><dt>将失去全部关联的上架项目 · '+projects.length+'</dt><dd>'+list(projects)+'</dd></div>'}
      <div><dt>直接关联的卡种 · ${goods.length}</dt><dd>${list(goods)}</dd></div>
      <div><dt>未结记录</dt><dd>订单 ${total('orders')} 笔 · 手机记录 ${total('phones')} 条</dd></div>
    </dl>
    <p>仅变更列出的供应商状态。原有订单仍归原供应商，历史汇率与账单保持不变。项目统计按当前上架和目录关联计算，不代表实时库存。</p>
    <div class="tools"><button type="button" class="outline ${enabled?'':'danger'}" data-apply>确认${action}以上供应商</button>
      <span role="alert"></span></div>`
  target.hidden=false
  const button=target.querySelector('[data-apply]'),cancel=target.querySelector('[data-dismiss]')
  cancel.onclick=clearPreview
  button.onclick=()=>{
    if(button.disabled)return
    target.dataset.saving='1'
    button.disabled=cancel.disabled=true
    safe(async()=>{
      try{
        const result=await post('toggleMany',{...request,type:'sources',review})
        notify('已'+action+' '+result.done+' 家供应商')
        delete target.dataset.saving
        if(target.isConnected)await apply()
      }catch(err){
        delete target.dataset.saving
        cancel.disabled=false
        target.querySelector('[role=alert]').textContent=err.message+'，请取消后重新核对。'
        throw err
      }
    })
  }
  target.scrollIntoView({block:'nearest'})
  cancel.focus({preventScroll:true})
}

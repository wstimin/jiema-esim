import {resourceState} from './resource-state.js'
import {esc as e,icon,money,time,labels,notify} from './common.js'

const issues={review:'待核对',to_refund:'待退款',incomplete:'账目缺项'}
const stages={open:'待跟进',checking:'核对中',noted:'已记录结论'}
const kinds={all:'入账明细',order:'订单',tool:'工具核销',expense:'其他支出',reduction:'成本冲回',refund:'退回记录'}
const postingTime=ms=>ms?new Date(ms).toLocaleString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'}):'—'
const entity=k=>k==='order'?'订单':'采购'
const percent=(value,total)=>total?(value/total*100).toFixed(1)+'%':'—'
const tag=(name,text)=>`<span class="tag ${name}">${text}</span>`
function switches(values,active){
  return '<div class="flatOptions">'+Object.entries(values).map(([k,v])=>
    `<button type="button" data-tab="${k}" aria-pressed="${active===k}">${v}</button>`).join('')+'</div>'
}
function pages({total,page,last}){
  return `<div class="row bookPager"><small>共 ${total} 条 · 第 ${page} / ${last} 页</small><div class="tools">
    <button class="outline" data-turn="${page-1}" ${page<=1?'disabled':''}>上一页</button>
    <button class="outline" data-turn="${page+1}" ${page>=last?'disabled':''}>下一页</button>
  </div></div>`
}
export function financialSummary(d,table){
  const {total:t,matched,difference,missing,undated}=d.reconcile
  const audit=d.reconcile.toolAudit
  const toolWarning=audit&&(audit.cards>0||audit.unlinked>0)
  const partial=missing>0||undated>0
  const rows=Object.entries({today:'今日',yesterday:'昨日',month:'本月',all:'累计'}).map(([k,name])=>{
    const r=d.periods[k]
    return [name,r.count,money(r.sales),money(r.spend),money(r.expense),money(r.profit),percent(r.profit,r.sales)]
  })
  const hint=matched?'日报、项目汇总和支出明细加总一致。':
    `差额为 ${difference.count} 次，收入 ${money(difference.sales)}，采购 ${money(difference.spend)}，支出 ${money(difference.expense)}。`
  return `<section class="panel reportBalance">
    <div class="row"><h2>区间对账</h2>${!matched?tag('cost','存在差额'):partial||toolWarning?tag('waiting','账目待核实'):tag('done','汇总一致')}</div>
    <p>${d.from} 至 ${d.to} · ${hint}</p>
    ${partial?`<p class="watchStale">区间内有 ${missing} 笔金额不全，全库有 ${undated} 笔日期缺失或无效。合计按已知金额暂算，请核实后再使用利润数据。</p>`:''}
    ${toolWarning?`<p class="watchStale">全库工具卡核对发现 ${audit.cards} 张卡的次数、金额或基础资料异常，另有 ${audit.unlinked} 笔流水无法关联卡片。以下合计仍按原流水计算。</p>`:''}
    <div class="netRow">${[['核销收入',t.sales],['减采购成本',t.spend],['减其他支出',t.expense],['核销利润',t.profit]].map(([name,value])=>
      `<div><small>${name}</small><strong>${money(value)}</strong></div>`).join('')}</div>
    <p>核销 ${t.count} 次 · 利润率 ${percent(t.profit,t.sales)} · 该区间订单已记录 ${d.reductions.n} 笔成本冲回，合计 ${money(d.reductions.amount)}。采购成本已扣除冲回金额。</p>
    <small>仅核对系统已入账数据，不代表与上游账单或实际收款完成核对。</small>
    </section>
    <section class="panel"><div class="row"><h2>经营对比</h2><small>按北京时间 · 截至 ${d.today}，不随区间筛选变化</small></div>
    ${table('周期|次数|核销收入|采购成本|其他支出|核销利润|利润率',rows)}</section>
    <section class="panel" id="lineBook"><h2>核对流水</h2><div class="lineBody" aria-live="polite">正在读取…</div></section>`
}
export function bindLines(d,post,table,onAuth,saveText){
  const box=document.querySelector('#lineBook .lineBody')
  let version=0,stale=false
  const download=document.querySelector('#range [data-action="csv"]')
  function invalidate(){
    stale=true
    version++
    box.removeAttribute('aria-busy')
    download.disabled=true
    const header=document.querySelector('.reportBalance .row .tag')
    header.className='tag waiting'
    header.textContent='报表已过期'
    box.innerHTML='<p class="watchStale" role="status">账本已更新，当前报表为上次读取的结果。请刷新报表后核对。</p><button class="outline">刷新报表</button>'
    box.onclick=ev=>{if(ev.target.closest('button'))document.querySelector('#reload').click()}
  }
  download.onclick=async ev=>{
    ev.stopPropagation()
    if(stale||download.disabled)return
    download.disabled=true
    try{
      const state=await post('financeLines',{from:d.from,to:d.to,snapshot:d.snapshot,checkOnly:true})
      if(stale||!box.isConnected)return
      if(state.stale||state.current!==true){invalidate();notify('账本已更新，请刷新后再导出');return}
      saveText('核销日报-'+d.to+'.csv','\uFEFF日期,次数,收入,采购成本,支出,利润\r\n'+d.summary.map(x=>[x.day,x.count,...[x.sales,x.spend,x.expense,x.profit].map(v=>(v/100).toFixed(2))].join(',')).join('\r\n'))
    }catch(err){
      if(!box.isConnected)return
      if(err.status===401)return onAuth(err)
      notify('无法核对报表版本，未导出日报')
    }finally{download.disabled=stale}
  }
  async function load(kind,page){
    const id=++version
    box.setAttribute('aria-busy','true')
    try{
      const r=await post('financeLines',{from:d.from,to:d.to,kind,page,snapshot:d.snapshot})
      if(id!==version||!box.isConnected)return
      if(r.stale)return invalidate()
      const html=kind==='refund'?'<p>按状态完成日筛选。退回记录仅用于核对，不代表现金退款，未再次计入利润。</p>'+
        table('完成日期|来源|关联订单|记录含义',r.rows.map(x=>[postingTime(x.finished),entity(x.kind)+' #'+x.id,
          x.order_id?'#'+x.order_id:'未关联',x.kind==='order'?'订单已退回或确认无扣费':'上游采购已退回'])):
        kind==='reduction'?'<p>按原订单入账日筛选。仅显示启用本版本后记录的采购成本减少，不能据此推断用户退款。</p>'+
        table('原入账日|关联订单|变更时间|原成本|现成本|冲回金额',r.rows.map(x=>[e(x.day),'#'+x.order_id,postingTime(x.at),money(x.previous),money(x.current),money(x.previous-x.current)])):
        table('入账日|来源|项目 / 状态|收入|采购|其他支出|净额',r.rows.map(x=>[e(x.day),kinds[x.kind]+' #'+x.id,
          e(x.project)+'<small>'+e(x.provider||'')+' '+e(labels[x.state]||'')+'</small>',x.missingSales?'待核实':money(x.sales),x.missingSpend?'待核实':money(x.spend),x.missingExpense?'待核实':money(x.expense),x.missingSpend||x.missingSales||x.missingExpense?'—':money(x.sales-x.spend-x.expense)]))
      box.innerHTML=switches(kinds,kind)+html+pages(r)
      box.onclick=ev=>{
        const button=ev.target.closest('button')
        if(button?.dataset.tab)load(button.dataset.tab,1)
        if(button?.dataset.turn)load(kind,Number(button.dataset.turn))
      }
    }catch(err){
      if(id!==version||!box.isConnected)return
      if(err.status===401)return onAuth(err)
      box.innerHTML='<p>流水读取失败，未更新报表。</p><button class="outline">重新读取</button>'
      box.onclick=ev=>{if(ev.target.closest('button'))load(kind,page)}
    }finally{if(id===version)box.removeAttribute('aria-busy')}
  }
  load('all',1)
}

export function reviewDesk(d,table){
  const r=d.desk,hist=r.filter==='history'
  const tabs={all:'当前全部',...Object.fromEntries(Object.entries(issues).map(([k,name])=>[k,name+' '+r.counts[k]])),history:'处理记录'}
  const links=x=>`<button type="button" class="link" data-review="${x.kind}" data-id="${hist?x.target:x.id}">查看核对</button>`
  const body=hist?table('时间|操作账号|关联记录|问题|跟进状态|说明|操作',r.rows.map(x=>[
    time(x.at),e(x.actor),entity(x.kind)+' #'+x.target,issues[x.issue],stages[x.stage],e(x.reason),links(x)])):
    table('关联记录|时间|项目 / 供应商|当前问题|跟进状态|最近处理|操作',r.rows.map(x=>[
      entity(x.kind)+' #'+x.id,time(x.created),e(x.project)+'<small>'+e(x.provider)+'</small>',
      tag('waiting',issues[x.issue]),stages[x.stage],x.actor?e(x.actor)+'<small>'+time(x.at)+'</small>':'—',links(x)]),'当前没有符合条件的异常记录')
  return `<section class="panel reviewList"><div class="row"><h2>待核对事项</h2><small>更新于 ${time(r.at)}</small></div>
    <p>按订单和采购记录分别列出。核对结论只作记录，原始问题消失后自动从当前列表移除。</p>
    ${switches(tabs,r.filter)}${body}${pages(r)}</section>
    <section class="panel" id="caseNotes" tabindex="-1"><h2>核对详情</h2><p>选择一条记录查看原始状态与处理历史。</p></section>`
}

export function bindDesk(d,post,table,navigate,onAuth){
  const list=document.querySelector('.reviewList'),area=document.querySelector('#caseNotes')
  let version=0,saving=false
  const dirty=()=>!!area.querySelector('textarea')?.value.trim()
  const canLeave=()=>!saving&&(!dirty()||confirm('放弃未保存的核对说明？'))
  list.onclick=ev=>{
    const b=ev.target.closest('button')
    if(!b||saving)return
    if(b.dataset.tab)return navigate(b.dataset.tab,1)
    if(b.dataset.turn)return navigate(d.desk.filter,Number(b.dataset.turn))
    if(b.dataset.review&&canLeave())open(b.dataset.review,Number(b.dataset.id))
  }
  async function open(kind,id){
    const token=++version
    area.textContent='正在读取…'
    try{
      const {item,history}=await post('reviewDetail',{kind,id})
      if(token!==version||!area.isConnected)return
      area.innerHTML=`<h2>${entity(kind)} #${id} · 核对详情</h2>`+(item?
        `<p>${issues[item.issue]} · ${e(item.project)} · ${e(item.provider||'未记录供应商')} · ${time(item.created)}</p>
          ${item.issue==='incomplete'?`<p>原入账日 ${e(item.day||'缺失')} · 收入 ${item.state==='cost'?'不计收入':item.revenue==null?'缺失':money(item.revenue)} · 采购成本 ${item.spend==null?'缺失':money(item.spend)}</p>`:''}
          <form><fieldset><legend>跟进状态</legend>${Object.entries(stages).map(([k,label])=>
          `<label><input type="radio" name="stage" value="${k}" ${item.stage===k?'checked':''}>${label}</label>`).join('')}</fieldset>
          <label>核对说明<textarea name="reason" required rows="3" maxlength="240" placeholder="填写核对依据或待办事项，请勿输入密码、验证码和个人信息"></textarea></label>
          <div class="row"><small role="status">只保存说明，不改变原订单、扣次或退款。</small><button class="primary">保存核对记录</button></div>
        </form>`:'<p>该记录已离开当前异常列表，历史说明仍可查阅。</p>')+
        '<h3>处理历史 · 最近 100 条</h3>'+table('时间|操作账号|问题|跟进状态|说明',history.map(x=>[time(x.at),e(x.actor),issues[x.issue],stages[x.stage],e(x.reason)]))
      area.focus()
      const form=area.querySelector('form')
      if(!form)return
      form.onsubmit=async ev=>{
        ev.preventDefault();ev.stopPropagation()
        if(saving)return
        const {revision,issue,state,day,revenue,spend}=item
        const data={kind,id,revision,issue,state,day,revenue,spend,...Object.fromEntries(new FormData(form))}
        form.inert=saving=true
        try{
          await post('reviewRecord',data)
          form.reset();saving=false;notify('已保存核对记录')
          if(area.isConnected)await navigate(d.desk.filter,d.desk.page)
        }catch(err){
          if(err.status===401)onAuth(err)
          else form.querySelector('[role=status]').textContent=err.message
        }finally{form.inert=saving=false}
      }
    }catch(error){
      if(token!==version||!area.isConnected)return
      if(error.status===401)return onAuth(error)
      area.textContent=error.message
    }
  }
  return {canLeave,dirty}
}

export function loadOverview(r){
  if(!r)return ''
  const values={capacity:'总容量',used:'使用中',free:'空闲',queued:'排队',waiting:'待输入',confirm:'待确认'}
  return `<section class="panel" id="resourceWatch"><div class="row"><h2>${icon('Server')} 全局资源</h2>
    <small role="status"></small></div><div class="loadCard adminLoad"><dl>${Object.entries(values).map(([key,name])=>`<div><dt>${name}</dt><dd data-value="${key}">${r[key]}</dd></div>`).join('')}</dl></div>
    <div class="watchRate"><span></span><progress max="100" value="0"></progress><div aria-label="本页资源使用率趋势" class="sampleBars"></div></div>
    <small>容量按槽位，排队与等待按明细统计。趋势显示本页最近 30 次采样，页面可见时每 30 秒更新。</small>
    <div class="watchIssues"><strong>异常跟进</strong>${Object.entries(issues).map(([k,name])=>`<a href="#exceptions" data-issue="${k}">${name} <b>${r.exceptions[k]}</b></a>`).join('')}</div></section>`
}
export function monitor(r,post,select,onAuth){
  const root=document.querySelector('#resourceWatch')
  if(!root)return
  const samples=[],status=root.querySelector('[role=status]')
  let timer,active=true,busy=false
  function paint(snapshot){
    const state=resourceState(snapshot)
    if(state==='数据异常')throw Error()
    r=snapshot
    for(const cell of root.querySelectorAll('[data-value]'))cell.textContent=r[cell.dataset.value]
    for(const link of root.querySelectorAll('[data-issue]')){
      link.querySelector('b').textContent=r.exceptions[link.dataset.issue]
      link.onclick=()=>select(link.dataset.issue)
    }
    const rate=r.capacity?Math.round(100*r.used/r.capacity):0
    root.querySelector('.watchRate span').textContent=r.capacity?'使用率 '+rate+'%':'暂无容量'
    root.querySelector('progress').value=Math.min(rate,100)
    samples.push(rate)
    if(samples.length>30)samples.shift()
    root.querySelector('.sampleBars').innerHTML=samples.length<2?'<small>等待下一次采样</small>':'<svg viewBox="0 0 240 28" aria-hidden="true">'+samples.map((n,i)=>{
      const h=Math.max(2,Math.min(26,n*.26))
      return `<rect x="${i*8}" width="5" y="${28-h}" height="${h}" rx="2"/>`
    }).join('')+'</svg>'
    status.textContent=state+' · 更新于 '+time(r.at)
    status.className=''
  }
  async function poll(){
    clearTimeout(timer)
    if(!active||busy||document.hidden)return
    busy=true
    try{
      const next=await post('resourceStatus')
      if(active)paint(next)
    }catch(err){
      if(!active)return
      if(err.status===401)return onAuth(err)
      status.textContent=(err.status===409?'更新维护中':'更新失败')+' · 保留 '+time(r.at)+' 数据'
      status.className='watchStale'
    }finally{
      busy=false
      if(active&&!document.hidden)timer=setTimeout(poll,30000)
    }
  }
  paint(r)
  timer=setTimeout(poll,30000)
  document.addEventListener('visibilitychange',poll)
  return ()=>{active=false;clearTimeout(timer);document.removeEventListener('visibilitychange',poll)}
}

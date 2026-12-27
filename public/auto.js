import {$,icon,icons,api,esc,copy,notify,money,time,labels} from './common.js'
icons()
icons()
let site,cdk,jobId=null,busy=false
async function load(){
  site=await api('catalog')
  $('#brand').textContent=site.brand
  document.title=site.brand+' · 自主接码'
}
load().catch(()=>notify('暂时无法连接服务器'))
function toast(msg,tp='info'){notify(msg)}
function reset(){
  cdk=null;jobId=null
  $('#wallet').innerHTML=''
  $('#progress').hidden=true
  $('#exportRow').hidden=true
  $('#accountList').innerHTML=''
  $('#cntTotal').textContent='0';$('#cntSuccess').textContent='0';$('#cntFail').textContent='0'
  $('#jobStatus').textContent='待处理';$('#jobStatus').className='tag pending'
}
$('#paste').onclick=async()=>{
  reset()
  try{$('#code').value=(await navigator.clipboard.readText()).trim()}
  catch{notify('请在输入框中手动粘贴兑换码')}
  $('#code').focus()
}
$('#code').oninput=reset
$('#accounts').oninput=()=>{$('#submit').disabled=false}
async function validate(){
  const code=$('#code').value.trim().replace(/[-\s]/g,'').toUpperCase()
  if(!code)return notify('请输入兑换码')
  busy=true;$('#validate').disabled=true
  try{
    const r=await api('auto/validate',{code})
    cdk={code,r}
    $('#wallet').innerHTML=`<div class="pass">
      <div class="row"><strong>…${esc(r.tail)}</strong><span>模式：${r.mode==='auto'?'自动接码':'手动接码'}</span></div>
      <div class="counters"><span>剩余次数<b>${r.total-r.used}</b></span><span>已使用<b>${r.used}</b></span><span>总次数<b>${r.total}</b></span></div>
      <progress value="${r.total-r.used}" max="${r.total}"></progress>
      <small>有效期 ${r.expires?time(r.expires):'永久有效'} · 自动接码后扣 1 次</small>
    </div>`
    $('#progress').hidden=false
    notify('CDK 验证成功，可提交账号')
  }catch(e){
    notify(e.message||'验证失败')
  }finally{busy=false;$('#validate').disabled=false}
}
$('#validate').onclick=validate
$('#code').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();validate()}}
async function submit(){
  if(!cdk)return notify('请先验证兑换码')
  const raw=$('#accounts').value.trim()
  if(!raw)return notify('请输入账号列表')
  const lines=raw.split(/\r?\n/).map(l=>l.trim()).filter(Boolean)
  if(lines.length>500)return notify('最多提交 500 个账号')
  const accounts=lines.map(l=>{
    const parts=l.split('----').map(s=>s.trim())
    if(parts.length<2)return null
    return {account:parts[0],password:parts[1]||'',secret:parts[2]||'',type:parts.length>=3?(parts[2].includes('@')||parts[2].includes('http')?'link':'2fa'):'auto',sms_url:parts[parts.length-1]||''}
  }).filter(Boolean)
  if(!accounts.length)return notify('账号格式无效，至少需要：账号----密码')
  busy=true;$('#submit').disabled=true
  try{
    const r=await api('auto/submit',{code:cdk.code,accounts})
    jobId=r.job_id
    $('#cntTotal').textContent=r.total
    $('#jobStatus').textContent='处理中';$('#jobStatus').className='tag running'
    $('#exportRow').hidden=true
    notify('已提交 '+r.total+' 个账号，开始自动处理')
    poll()
  }catch(e){
    notify(e.message||'提交失败')
  }finally{busy=false;$('#submit').disabled=false}
}
$('#submit').onclick=submit
let isPolling=false
async function poll(){
  if(!jobId || isPolling) return
  isPolling=true
  let st=''
  try{
    const r=await storeFetchJob(jobId)
    if(!r){notify('作业不存在');return}
    $('#cntTotal').textContent=r.total||0
    $('#cntSuccess').textContent=r.success||0
    $('#cntFail').textContent=r.fail||0
    st=r.status
    $('#jobStatus').textContent={pending:'待处理',running:'处理中',done:'已完成',failed:'失败',cancelled:'已取消'}[st]||st
    $('#jobStatus').className='tag '+(st==='done'?'done':st==='running'||st==='pending'?'running':'closed')
    $('#accountList').innerHTML=(r.accounts||[]).map(a=>{
      const stLabel={pending:'待处理',processing:'处理中',confirm:'待确认',done:'已完成',failed:'失败',skipped:'跳过'}[a.status]||a.status
      const typeLabel={microsoft:'邮箱验证码',twofa:'2FA 动态码',link:'接码链接',manual:'手动验证码',auto:'短信验证码'}[a.type]||a.type||'自动'
      return `<article class="${a.status==='done'?'success':''}">
        <div class="row"><strong>${esc(a.account)}</strong><span class="tag ${a.status==='done'?'done':a.status==='failed'?'closed':'running'}">${stLabel}</span><small>${typeLabel}</small></div>
        ${a.phone_no?`<div class="row value"><span>手机号</span><b>${esc(a.phone_no)}</b><small>已换 ${a.phone_attempts||0} 个号</small></div>`:''}
        ${a.phone?`<div class="row value"><span>号码</span><b>${esc(a.phone)}</b></div>`:''}
        ${a.code?`<div class="row value"><span>验证码</span><b>${esc(a.code)}</b><button class="link" data-copy="${esc(a.code)}">${icon('Copy',14)}</button></div>`:''}
        ${a.result?`<div class="row value"><span>结果</span><small>${esc(a.result)}</small></div>`:''}
        ${a.status==='confirm'?`<div class="row"><button class="primary" data-confirm="continue" data-acc="${a.id}">继续（扣 1 次并换号）</button><button class="outline" data-confirm="cancel" data-acc="${a.id}">取消（扣 1 次并结束）</button></div>`:''}
      </article>`
    }).join('')
    if(st==='done'||st==='failed'||st==='cancelled'){
      $('#exportRow').hidden=false
      $('#export').onclick=()=>{
        const url='/api/auto/export?job_id='+jobId
        const a=document.createElement('a');a.href=url;a.download='auto-job-'+jobId+'.csv';a.click()
      }
      return
    }
  }catch(e){notify('进度查询失败：'+(e.message||''))}
  finally{
    isPolling=false
  }
  if(jobId && st !== 'done' && st !== 'failed' && st !== 'cancelled') setTimeout(poll,3000)
}
async function storeFetchJob(id){
  const res=await fetch('/api/auto/job/'+id)
  if(!res.ok)return null
  return res.json()
}
$('#export').onclick=()=>{
  const url='/api/auto/export?job_id='+jobId
  const a=document.createElement('a');a.href=url;a.download='auto-job-'+jobId+'.csv';a.click()
}
$('#accountList').onclick=async ev=>{
  const b=ev.target.closest('[data-copy]')
  if(b)return copy(b.dataset.copy)
  const c=ev.target.closest('[data-confirm]')
  if(!c)return
  c.disabled=true
  try{
    await api('auto/confirm',{job_id:jobId,account_id:Number(c.dataset.acc),action:c.dataset.confirm})
    notify(c.dataset.confirm==='cancel'?'已取消并结束该账号':'已确认继续，将换号重试')
    poll()
  }catch(e){
    notify(e.message||'操作失败')
    c.disabled=false
  }
}

import {$,icons,api,esc,copy,notify,time} from './common.js'
import {value,debitText,billNote,balanced,balanceText,rowCharge,rowLabel,issueText,scrubSession,autoProgress} from './auto-receipt.js'
import {applySite} from './site-frame.js'
icons()
let cdk,jobId=null,busy=false,jobToken='',phase=1,job=null
let codeDrafts=new Map(),codeBusy=false,exportFmtValue='txt',lastSig=''
const STORE_KEY='mayu.auto.job'
let clearing=false
try{scrubSession(sessionStorage,STORE_KEY)}catch{}
function saveJob(){
  if(clearing)return
  try{sessionStorage.setItem(STORE_KEY,JSON.stringify({jobId,token:jobToken}))}catch{}
}
function clearJob(){try{sessionStorage.removeItem(STORE_KEY)}catch{}}
function notice(message=''){
  const box=$('#accountNotice')
  if(box.textContent!==message)box.textContent=message
  box.hidden=!message
}
function wipeInputs(){
  for(const el of document.querySelectorAll('textarea,input:not([type=checkbox],[type=radio])'))el.value=''
}
window.addEventListener('pagehide',wipeInputs)
window.addEventListener('pageshow',ev=>{if(ev.persisted)location.reload()})
function reviewErase(open){
  $('#eraseSession').setAttribute('aria-expanded',String(open))
  $('#eraseSession').hidden=open
  $('#eraseReview').hidden=!open
  $(open?'#keepSession':'#eraseSession').focus()
}
$('#eraseSession').onclick=()=>reviewErase(true)
$('#keepSession').onclick=()=>reviewErase(false)
$('#confirmErase').onclick=()=>{
  clearing=true
  clearTimeout(pollTimer)
  wipeInputs()
  jobId=null;jobToken='';cdk=null;job=null
  codeDrafts.clear();lastSig=''
  $('#accountList').innerHTML='<li class="placeholder">提交账号后，这里显示每个账号的实时进度</li>'
  $('#wallet').replaceChildren()
  clearReceipt()
  try{
    sessionStorage.removeItem(STORE_KEY)
  }catch{
    notice('已清空本页输入，无法确认浏览器会话是否删除。请关闭当前标签页。')
    return
  }
  location.replace(location.pathname)
}
function syncControls(){
  $('#submit').disabled=busy||!cdk
  const ready=phase>=4&&!!jobId
  $('#export').disabled=!ready
  $('#exportCopy').disabled=!ready
}
function codeRow(a,index){
  return `<div class="mailitem" data-code-row="${a.id}">
    <span class="mailname">记录 ${index+1}</span>
    <span class="mailtime">等待输入邮箱验证码</span>
    <input data-code-input="${a.id}" inputmode="numeric" maxlength="10" autocomplete="one-time-code" aria-label="记录 ${index+1} 邮箱验证码" placeholder="4–10 位验证码" value="${esc(codeDrafts.get(a.id)||'')}">
    <button type="button" class="primary" data-code-send="${a.id}">提交验证码</button>
  </div>`
}
function confirmRow(a,index){
  return `<div class="mailitem confirmItem" data-confirm-row="${a.id}">
    <span class="mailname">记录 ${index+1}</span>
    <span class="mailtime">已扣 1 次，待确认</span>
    <div class="confirmBtns"><button type="button" class="primary" data-confirm="continue" data-acc="${a.id}">继续（换号重试）</button><button type="button" class="outline" data-confirm="cancel" data-acc="${a.id}">取消（结束）</button></div>
  </div>`
}
function resultRows(accounts){
  return accounts.map((a,i)=>({a,i})).filter(({a})=>['done','failed','skipped'].includes(a.status)).map(({a,i})=>{
    if(a.status==='done')return `<div class="resultRow ok"><strong>记录 ${i+1}</strong><b>已完成</b></div>`
    if(a.status==='skipped')return `<div class="resultRow"><strong>记录 ${i+1}</strong><b>已跳过</b></div>`
    if(a.billing?.cancelledBy)return `<div class="resultRow"><strong>记录 ${i+1}</strong><b>已取消</b></div>`
    return `<div class="resultRow fail"><strong>记录 ${i+1}</strong><b>失败</b><span class="reason">${esc(a.reason||'任务失败，请查看结果或联系商家')}</span></div>`
  }).join('')
}
function renderProgress(extra={}){
  const list=$('#orderProgress')
  const badge=$('#jobStatus')
  if(!list||!badge)return
  const accounts=Array.isArray(job?.accounts)?job.accounts:[]
  const data=autoProgress({
    phase,status:job?.status||'',accounts,total:job?.total||0,success:job?.success,...extra
  })
  badge.dataset.tone=data.tone
  if(badge.textContent!==data.label)badge.textContent=data.label
  const waiting=accounts.map((a,i)=>({a,i})).filter(x=>x.a.need_code)
  const confirms=accounts.map((a,i)=>({a,i})).filter(x=>x.a.status==='confirm')
  const doneList=accounts.filter(a=>['done','failed','skipped'].includes(a.status))
  const sig=JSON.stringify([
    data.steps.map(s=>[s.key,s.title,s.note,s.state,s.hidden]),
    waiting.map(x=>[x.a.id,x.i]),
    confirms.map(x=>[x.a.id,x.i]),
    doneList.map(a=>[a.id,a.status,a.reason||'',a.billing?.cancelledBy||''])
  ])
  if(sig===lastSig)return
  lastSig=sig
  const active=document.activeElement
  const focusId=active&&active.getAttribute?active.getAttribute('data-code-input'):null
  const caret=focusId&&typeof active.selectionStart==='number'?active.selectionStart:null
  list.innerHTML=data.steps.filter(s=>!s.hidden).map(s=>{
    let rows=''
    if(s.key==='code'&&waiting.length)rows=`<div class="stepRows">${waiting.map(({a,i})=>codeRow(a,i)).join('')}</div>`
    if(s.key==='confirm'&&confirms.length)rows=`<div class="stepRows">${confirms.map(({a,i})=>confirmRow(a,i)).join('')}</div>`
    if(s.key==='deliver'){const r=resultRows(accounts);if(r)rows=`<div class="stepRows">${r}</div>`}
    return `<li data-step="${s.key}" data-progress="${s.state}"${s.state==='current'?' aria-current="step"':''}><strong>${esc(s.title)}</strong><p>${esc(s.note)}</p>${rows}</li>`
  }).join('')
  if(focusId){
    const inp=list.querySelector('[data-code-input="'+focusId+'"]')
    if(inp){inp.focus();try{inp.setSelectionRange(caret??inp.value.length,caret??inp.value.length)}catch{}}
  }
}
function setPhase(p){
  phase=p
  const badge=$('#heroBadge')
  if(badge){
    const m={1:['locked','未验证 CDK'],2:['ok','CDK 已就绪'],3:['run','处理中'],4:['done','已完成']}[p]||['locked','未验证 CDK']
    badge.dataset.state=m[0];badge.textContent=m[1]
  }
  renderProgress()
  syncControls()
}
async function load(){
  try{
    const site=await api('catalog')
    applySite(site,'自动接码')
  }catch{notice('站点信息暂时不可用，无法确认账单状态。')}
  try{
    const saved=JSON.parse(sessionStorage.getItem(STORE_KEY)||'null')
    if(saved&&saved.jobId&&saved.token){jobId=saved.jobId;jobToken=saved.token;setPhase(3);schedulePoll(0)}
  }catch{}
  renderProgress()
}
function reset(){
  cdk=null;jobId=null;jobToken='';job=null;clearJob()
  codeDrafts.clear();lastSig=''
  notice()
  $('#wallet').innerHTML=''
  clearReceipt()
  $('#accountList').innerHTML='<li class="placeholder">提交账号后，这里显示每个账号的实时进度</li>'
  if($('#jobProgress'))$('#jobProgress').value=0
  setPhase(1)
}
$('#paste').onclick=async()=>{
  reset()
  try{$('#code').value=(await navigator.clipboard.readText()).trim()}
  catch{notify('请在输入框中手动粘贴兑换码')}
  $('#code').focus()
}
$('#code').oninput=reset
const BASE32=/^[A-Z2-7]{16,64}$/i
const FMT_HINTS={
 auto:'<code>邮箱----密码----2FA密钥----接码地址（可选）</code>，一行一个，字段按顺序用 ---- 分隔，密码可含任意字符。密码必填；账号有 2FA 密钥就要加上；接码地址可选，留空则到时弹窗手填验证码',
 '2fa':'<code>邮箱----密码----2FA密钥----接码地址（可选）</code>，字段按顺序用 ---- 分隔，密码可含任意字符。密码必填；账号有 2FA 密钥就要加上',
 link:'<code>邮箱----密码----接码地址</code>，或 <code>邮箱----接码地址</code>（免密码），字段按顺序用 ---- 分隔'
}
function showFmt(kind){
  for(const b of document.querySelectorAll('#fmtTabs button'))b.setAttribute('aria-pressed',String(b.dataset.fmt===kind))
  $('#fmtHint div').innerHTML=FMT_HINTS[kind]||FMT_HINTS.auto
  const ph={auto:'每行一个账号，可混合粘贴', '2fa':'user@example.com----pass123----ABCDEFGHIJK234567----https://example.com/code', link:'user@example.com----pass123----https://example.com/code\nuser@example.com----https://example.com/code'}
  $('#accounts').placeholder=ph[kind]||ph.auto
}
$('#fmtTabs').onclick=ev=>{
  const b=ev.target.closest('button[data-fmt]')
  if(b)showFmt(b.dataset.fmt)
}
showFmt('auto')
const URL_RE=/^https?:\/\//i
// Prefer the documented 4+ hyphen separator so emails and passwords may contain single hyphens,
// double hyphens or |. Only fall back to | or tab when the line has no ---- at all.
function splitAccountLine(l){
  const sep=/-{4,}/.test(l)?/\s*-{4,}\s*/:/\s*(?:\||\t)\s*/
  return l.split(sep).map(s=>s.trim()).filter(Boolean)
}
// Field order is fixed: email----password----[2FA key]----[sms url], or email----sms url (no password).
// Passwords are taken as-is, regardless of @, --, | or Base32-looking text.
function parseAccounts(raw){
  const lines=raw.split(/\r?\n/).map(l=>l.trim()).filter(Boolean)
  const invalid=[],seen=new Set(),dupes=new Set(),accounts=[]
  lines.forEach((l,idx)=>{
    const parts=splitAccountLine(l)
    if(parts.length<2||!parts[0].includes('@')){invalid.push({line:idx+1,reason:parts.length<2?'缺少密码或接码地址':'第一段不是邮箱'});return}
    const account=parts[0]
    let password='',secret='',sms_url='',type='auto'
    const rest=parts.slice(1)
    if(URL_RE.test(rest[0]))sms_url=rest[0]
    else password=rest[0]
    for(const p of rest.slice(1)){
      if(URL_RE.test(p)){if(!sms_url)sms_url=p}
      else if(!secret)secret=p
    }
    if(!password&&!secret&&!sms_url){invalid.push({line:idx+1,reason:'缺少密码或接码地址'});return}
    const key=account.toLowerCase()
    if(seen.has(key)){dupes.add(key);return}
    seen.add(key)
    if(secret)type=BASE32.test(secret)?'2fa':'refresh'
    else if(sms_url&&!password)type='link'
    accounts.push({account,password,secret,type,sms_url})
  })
  return {count:lines.length,accounts,invalid,dupes:dupes.size}
}
function updateStats(){
  const r=parseAccounts($('#accounts').value)
  const bad=r.invalid.slice(0,3).map(x=>'第 '+x.line+' 行'+x.reason).join('；')
  $('#accStats small').textContent='输入 '+r.count+' 条 · 重复 '+r.dupes+' 条 · 可提交 '+r.accounts.length+' 个账号'+(bad?' · '+bad:'')
  syncControls()
}
$('#accounts').oninput=updateStats
async function checkCode(code,silent){
  if(!code){if(!silent)notify('请输入兑换码');return false}
  busy=true;$('#validate').disabled=true
  try{
    const r=await api('auto/validate',{code})
    if(clearing)return false
    notice()
    cdk={code,r}
    $('#wallet').innerHTML=`<div class="pass">
      <div class="row"><strong>卡片余额</strong><span>模式：${r.mode==='auto'?'自动接码':'手动接码'}</span></div>
      <div class="counters"><span>可用次数<b>${r.total-r.used-(r.inflight||0)}</b></span><span>已使用<b>${r.used}</b></span>${r.inflight?'<span>预留<b>'+r.inflight+'</b></span>':''}<span>总次数<b>${r.total}</b></span></div>
      <progress aria-label="验证时可用次数" value="${Math.max(0,r.total-r.used-(r.inflight||0))}" max="${r.total}"></progress>
      <small>验证时快照 · 有效期 ${r.expires?time(r.expires):'永久有效'}。当前扣次以本单记录为准。</small>
    </div>`
    if(phase<2)setPhase(2)
    if(!silent)notify('CDK 验证成功，可提交账号')
    return true
  }catch(e){
    if(!silent)notice(e?.message||'卡片状态未确认，请勿分享完整兑换码。')
    return false
  }finally{busy=false;$('#validate').disabled=false;syncControls()}
}
async function validate(){
  const code=$('#code').value.trim().replace(/[-\s]/g,'').toUpperCase()
  return checkCode(code,false)
}
$('#cdkForm').onsubmit=e=>{e.preventDefault();validate()}
$('#code').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();validate()}}
async function submit(){
  if(busy)return
  if(!cdk)return notify('请先验证兑换码')
  const raw=$('#accounts').value.trim()
  if(!raw)return notify('请输入账号列表')
  const parsed=parseAccounts(raw)
  if(parsed.invalid.length)return notify('第 '+parsed.invalid.slice(0,3).map(x=>x.line+' 行'+x.reason).join('；')+'，请检查后重试')
  const accounts=parsed.accounts
  if(!accounts.length)return notify('账号格式无效：至少需要 邮箱 和 接码地址/密码')
  if(accounts.length>500)return notify('最多提交 500 个账号')
  busy=true;$('#submit').disabled=true
  try{
    const r=await api('auto/submit',{code:cdk.code,accounts})
    if(clearing)return
    $('#accounts').value=''
    $('#code').value=''
    $('#accStats small').textContent='已清除本次输入内容'
    notice()
    clearReceipt()
    jobId=r.job_id;jobToken=r.token||'';job={status:'pending',total:r.total,success:0,accounts:[]};saveJob()
    codeDrafts.clear();lastSig=''
    $('#cntTotal').textContent=r.total
    $('#accountList').innerHTML='<li class="placeholder">已提交 '+r.total+' 条记录，等待处理结果</li>'
    setPhase(3)
    notify('已提交 '+r.total+' 个账号，开始自动处理')
    schedulePoll(0)
  }catch(e){
    notice(e?.message||'提交结果尚未确认。请勿重复提交或据此推算扣次。')
  }finally{busy=false;syncControls()}
}
$('#submit').onclick=submit
let isPolling=false,pollTimer=null
const schedulePoll=(ms=3000)=>{clearTimeout(pollTimer);pollTimer=setTimeout(()=>{pollTimer=null;poll()},ms)}
let receipt=null,review=null,stopping=false
function clearReceipt(){
  receipt=review=null
  $('#taskReceipt').hidden=$('#stopReview').hidden=true
  $('#taskReceipt').classList.remove('stale')
  for(const key of ['cntTotal','cntSuccess','cntFail','cntCancelled'])$('#'+key).textContent='—'
  for(const key of ['cardBalance','jobDebits','billContext','receiptStamp','stopImpact'])$('#'+key).textContent=''
  $('#receiptNote').textContent=''
}
function drawReceipt(r){
  const b=r.billing
  if(!b){
    clearReceipt()
    notice('缺少账单明细。失败与取消条数暂时无法分列，请联系商家核对。')
    return
  }
  receipt={job_id:jobId,expectedOpen:b.open,expectedUsed:r.cardUsed}
  $('#taskReceipt').hidden=false
  $('#jobDebits').textContent='本单 · '+debitText(b)
  $('#taskReceipt').dataset.tone=b.review||!b.exact||!balanced(r)?'review':'normal'
  $('#billContext').textContent=billNote(b)
  $('#receiptStamp').textContent='读取于 '+time(Date.now())
  $('#wallet').replaceChildren()
  $('#cntCancelled').textContent=value(b.cancelled)
  $('#cardBalance').textContent=balanceText(r)
  const open=b.open&&['pending','running'].includes(r.status)
  if(!open||review&&(review.expectedOpen!==b.open||review.expectedUsed!==r.cardUsed)){
    if(review&&!stopping)$('#receiptNote').textContent='进度已更新，请重新核对。'
    review=null
    $('#stopReview').hidden=true
  }
  $('#stopJob').hidden=!open||!!review
  $('#stopImpact').textContent='将取消剩余 '+b.open+' 条，不再扣次。保留已扣次数和已成功记录。'+
    (b.legacyConfirm?'含 '+b.legacyConfirm+' 条旧版未扣待确认记录，整单取消不补扣。':'')
}
$('#stopJob').onclick=()=>{
  if(!receipt||receipt.job_id!==jobId||stopping)return
  review={...receipt}
  $('#receiptNote').textContent=''
  $('#stopReview').hidden=false
  $('#stopJob').hidden=true
  $('#keepJob').focus({preventScroll:true})
}
$('#keepJob').onclick=()=>{
  review=null
  $('#stopReview').hidden=true
  $('#stopJob').hidden=false
  $('#stopJob').focus({preventScroll:true})
}
$('#confirmStop').onclick=async()=>{
  if(!review||review.job_id!==jobId||stopping)return
  const id=jobId
  stopping=true
  $('#confirmStop').disabled=$('#keepJob').disabled=true
  try{
    const res=await api('auto/cancel',{...review,token:jobToken})
    if(jobId===id)$('#receiptNote').textContent='本次取消 '+res.cancelled+' 条，新增扣次 0 次。'
  }catch(err){
    if(jobId===id)$('#receiptNote').textContent='取消结果尚未确认，请核对最新账单。'
  }finally{
    stopping=false
    $('#confirmStop').disabled=$('#keepJob').disabled=false
    if(jobId===id){
      review=null
      $('#stopReview').hidden=true
      schedulePoll(0)
    }
  }
}
function accountRow(a,index){
  const stLabel=rowLabel(a)
  const cancelled=!!a.billing?.cancelledBy
  const tone=a.status==='done'?'settled':a.status==='failed'||a.status==='skipped'||cancelled?'neutral':'hold'
  const reason=a.status==='failed'&&!cancelled?`<small class="recordReason">原因：${esc(a.reason||'任务失败，请查看结果或联系商家')}</small>`:''
  return `<li class="${a.status==='done'?'success':''}">
    <strong>记录 ${index+1}</strong>
    <span class="recordState ${tone}">${esc(stLabel)}</span>
    <div class="recordOps">
      ${reason}
      <small>${esc(rowCharge(a))}</small>
    </div>
  </li>`
}
async function poll(){
  if(!jobId || isPolling) return
  isPolling=true
  const requested=jobId
  let st=''
  try{
    const r=await storeFetchJob(requested)
    if(requested!==jobId||!r)return
    if($('#taskReceipt').classList.contains('stale')){
      $('#receiptNote').textContent=''
      $('#taskReceipt').classList.remove('stale')
    }
    notice()
    drawReceipt(r)
    job=r
    $('#cntTotal').textContent=value(r.total)
    $('#cntSuccess').textContent=value(r.success)
    $('#cntFail').textContent=value(r.billing?.failed)
    st=r.status
    const accounts=r.accounts||[]
    $('#accountList').innerHTML=accounts.length
      ?accounts.map(accountRow).join('')
      :'<li class="placeholder">已提交 '+(Number.isSafeInteger(r.total)?r.total:0)+' 条记录，等待处理结果</li>'
    const finished=accounts.filter(a=>['done','failed','skipped'].includes(a.status)).length
    $('#jobProgress').value=accounts.length?Math.round(finished/accounts.length*100):0
    if(st==='done'||st==='failed'||st==='cancelled'){
      if(phase<4)setPhase(4)
      $('#jobProgress').value=100
      renderProgress()
      const failCount=accounts.filter(a=>a.status==='failed'&&!a.billing?.cancelledBy).length
      const doneCount=accounts.filter(a=>a.status==='done').length
      const cancelled=st==='cancelled'||r.billing?.cancelled
      const text=cancelled?'已取消':st==='failed'?'失败':(failCount||r.fail)?(doneCount>0?'部分失败':'失败'):'已完成'
      if($('#heroBadge'))$('#heroBadge').textContent=text
      return
    }
    renderProgress()
  }catch(e){if(jobId===requested)markStale(e.status)}
  finally{
    isPolling=false
  }
  if(jobId && st !== 'done' && st !== 'failed' && st !== 'cancelled') schedulePoll()
}
function markStale(status){
  const box=$('#taskReceipt')
  if(box.hidden)clearReceipt()
  box.classList.add('stale')
  const message=issueText(status)
  notice(message)
  if(!box.hidden){
    $('#receiptNote').textContent='上次读取的记录仅供参考，最新扣次尚未确认。'
    $('#stopReview').hidden=true
    $('#stopJob').hidden=true
    review=null
  }
  renderProgress({stale:true})
}
async function storeFetchJob(id){
  const res=await fetch('/api/auto/job/'+id+'?token='+encodeURIComponent(jobToken))
  if(!res.ok||res.status===204){
    if(id===jobId)markStale(res.status)
    return null
  }
  const data=await res.json()
  if(!data&&id===jobId)markStale(404)
  return data
}
const EXPORT_EXT={txt:'.txt',sub2api:'-sub2api.json',cpa:'-cpa.zip','cpa-text':'-cpa.jsonl',cockpit:'-cockpit.json'}
const exportFmt=()=>EXPORT_EXT[exportFmtValue]?exportFmtValue:'txt'
$('#exportFmt').onclick=ev=>{
  const b=ev.target.closest('button[data-fmt]')
  if(!b)return
  exportFmtValue=b.dataset.fmt
  for(const x of $('#exportFmt').querySelectorAll('button[data-fmt]'))x.setAttribute('aria-pressed',String(x===b))
}
const exportUrl=fmt=>'/api/auto/export?job_id='+jobId+'&token='+encodeURIComponent(jobToken)+'&format='+encodeURIComponent(fmt)
$('#export').onclick=()=>{
  if(!jobId)return notify('暂无可导出的任务')
  const fmt=exportFmt()
  const a=document.createElement('a');a.href=exportUrl(fmt);a.download='auto-job-'+jobId+EXPORT_EXT[fmt];a.click()
}
$('#exportCopy').onclick=async()=>{
  if(!jobId)return notify('暂无可导出的任务')
  try{
    const res=await fetch(exportUrl('txt'))
    if(!res.ok)return notify('未能读取文件，敏感内容不会显示在提示中。')
    await copy(await res.text())
  }catch{notify('复制失败，请检查网络后重试')}
}
async function submitCode(accId,code,btn){
  if(codeBusy)return
  if(!/^\d{4,10}$/.test(code))return notify('请输入 4 至 10 位数字验证码')
  codeBusy=true
  if(btn)btn.disabled=true
  try{
    await api('auto/code',{job_id:jobId,token:jobToken,account_id:accId,code})
    notify('已提交验证码')
    codeDrafts.delete(accId)
    lastSig=''
    schedulePoll(0)
  }catch(e){notify(e?.message||'提交结果尚未确认，请勿重复提交。')}
  finally{codeBusy=false;if(btn)btn.disabled=false}
}
$('#orderProgress').addEventListener('input',ev=>{
  const inp=ev.target.closest('[data-code-input]')
  if(inp)codeDrafts.set(Number(inp.dataset.codeInput),inp.value)
})
$('#orderProgress').onclick=async ev=>{
  const sb=ev.target.closest('[data-code-send]')
  if(sb){
    const inp=document.querySelector('[data-code-input="'+sb.dataset.codeSend+'"]')
    return submitCode(Number(sb.dataset.codeSend),(inp&&inp.value||'').trim(),sb)
  }
  const c=ev.target.closest('[data-confirm]')
  if(!c)return
  c.disabled=true
  try{
    const response=await api('auto/confirm',{job_id:jobId,token:jobToken,account_id:Number(c.dataset.acc),action:c.dataset.confirm})
    notify((c.dataset.confirm==='cancel'?'已取消本条':'已确认继续')+(response.chargedNow?'，旧记录补扣 1 次':'，本次未新增扣次'))
    lastSig=''
    schedulePoll(0)
  }catch(e){
    notice(e?.message||'操作结果尚未确认，请以账单为准。')
    c.disabled=false
  }
}
load()

import {$,icons,api,esc,copy,notify,time} from './common.js'
import {value,debitText,billNote,balanced,balanceText,rowCharge,rowLabel,issueText,scrubSession} from './auto-receipt.js'
import {applySite} from './site-frame.js'
icons()
let site,cdk,jobId=null,busy=false,jobToken='',phase=1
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
  jobId=null;jobToken='';cdk=null
  $('#accountList').replaceChildren()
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
function setCard(id,state){
  const c=$('#'+id);if(!c)return
  c.dataset.state=state
  const chip=c.querySelector('[data-chip]');if(chip)chip.textContent={locked:'未解锁',active:'当前步骤',done:'已完成'}[state]
  const body=c.querySelector('.step-body');if(body)body.toggleAttribute('inert',state==='locked')
}
function setPhase(p){
  phase=p
  const stage=p<=2?1:p===3?2:3
  for(const li of document.querySelectorAll('#stepper li')){
    const n=Number(li.dataset.step)
    li.className=n<stage?'done':n===stage?'active':''
  }
  setCard('card1',p<=1?'active':'done')
  setCard('card2',p<2?'locked':p===2?'active':'done')
  setCard('card3',p<3?'locked':p===3?'active':'done')
  setCard('card4',p<4?'locked':'active')
  const js=$('#jobStatus');if(js)js.hidden=p<3
  const badge=$('#heroBadge')
  if(badge){
    const m={1:['locked','未验证 CDK'],2:['ok','CDK 已就绪'],3:['run','处理中'],4:['done','已完成']}[p]||['locked','未验证 CDK']
    badge.dataset.state=m[0];badge.textContent=m[1]
  }
}
document.querySelectorAll('.step-card').forEach(c=>c.addEventListener('click',()=>{
  if(c.dataset.state!=='locked')return
  notify('请先完成前面的步骤')
  const active=document.querySelector('.step-card[data-state="active"]')
  if(active)active.scrollIntoView({behavior:'smooth',block:'center'})
},true))
async function load(){
  site=await api('catalog')
  applySite(site,'自动接码')
  setPhase(1)
  try{
    const saved=JSON.parse(sessionStorage.getItem(STORE_KEY)||'null')
    if(saved&&saved.jobId&&saved.token){jobId=saved.jobId;jobToken=saved.token;setPhase(3);schedulePoll(0)}
  }catch{}
}
load().catch(()=>notice('站点信息暂时不可用，无法确认账单状态。'))
function reset(){
  cdk=null;jobId=null;jobToken='';clearJob()
  notice()
  $('#wallet').innerHTML=''
  clearReceipt()
  $('#accountList').innerHTML='<div class="placeholder">提交账号后，这里显示每个账号的实时进度</div>'
  if($('#jobProgress'))$('#jobProgress').value=0
  $('#jobStatus').textContent='待处理';$('#jobStatus').className='tag pending'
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
 auto:'<code>邮箱----密码----2FA密钥----接码地址（可选）</code>，一行一个。密码必填；账号有 2FA 密钥就要加上；接码地址可选，留空则到时弹窗手填验证码',
 '2fa':'<code>邮箱----密码----2FA密钥----接码地址（可选）</code>。密码必填；账号有 2FA 密钥就要加上',
 link:'<code>邮箱----密码----接码地址</code>，或 <code>邮箱----接码地址</code>（免密码）'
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
function parseAccounts(raw){
  const lines=raw.split(/\r?\n/).map(l=>l.trim()).filter(Boolean)
  const invalid=[],seen=new Set(),dupes=new Set(),accounts=[]
  lines.forEach((l,idx)=>{
    const parts=l.split(/\s*(?:-{2,}|\||\t)\s*/).map(s=>s.trim()).filter(Boolean)
    if(parts.length<2||!parts[0].includes('@')){invalid.push(idx+1);return}
    const account=parts[0]
    let password='',secret='',sms_url='',type='auto'
    for(const p of parts.slice(1)){
      if(/^https?:\/\//i.test(p)){ if(!sms_url) sms_url=p }
      else if(BASE32.test(p)&&!secret){ secret=p }
      else if(p.length>=40&&p.includes('.')&&!secret){ secret=p }
      else if(!password){ password=p }
    }
    if(!password&&!secret&&!sms_url){invalid.push(idx+1);return}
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
  $('#accStats small').textContent='输入 '+r.count+' 条 · 重复 '+r.dupes+' 条 · 可提交 '+r.accounts.length+' 个账号'+(r.invalid.length?' · 第 '+r.invalid.slice(0,5).join('、')+' 行格式无效':'')
  $('#submit').disabled=busy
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
    if(!silent)notice('卡片状态未确认，请勿分享完整兑换码。')
    return false
  }finally{busy=false;$('#validate').disabled=false}
}
async function validate(){
  const code=$('#code').value.trim().replace(/[-\s]/g,'').toUpperCase()
  return checkCode(code,false)
}
$('#validate').onclick=validate
$('#code').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();validate()}}
async function submit(){
  if(busy)return
  if(!cdk)return notify('请先验证兑换码')
  const raw=$('#accounts').value.trim()
  if(!raw)return notify('请输入账号列表')
  const parsed=parseAccounts(raw)
  if(parsed.invalid.length)return notify('第 '+parsed.invalid.slice(0,5).join('、')+' 行格式无效，请检查后重试')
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
    jobId=r.job_id;jobToken=r.token||'';saveJob()
    $('#cntTotal').textContent=r.total
    $('#jobStatus').textContent='处理中';$('#jobStatus').className='tag running'
    $('#accountList').replaceChildren()
    setPhase(3)
    notify('已提交 '+r.total+' 个账号，开始自动处理')
    schedulePoll(0)
  }catch(e){
    notice('提交结果尚未确认。请勿重复提交或据此推算扣次。')
  }finally{busy=false;$('#submit').disabled=false}
}
$('#submit').onclick=submit
let isPolling=false,pollTimer=null
const schedulePoll=(ms=3000)=>{clearTimeout(pollTimer);pollTimer=setTimeout(()=>{pollTimer=null;poll()},ms)}
let receipt=null,review=null,stopping=false
function clearReceipt(){
  receipt=review=null
  $('#taskReceipt').hidden=$('#stopReview').hidden=true
  $('#taskReceipt').classList.remove('stale')
  $('#card3 [data-chip]').hidden=false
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
async function poll(){
  if(!jobId || isPolling) return
  isPolling=true
  const requested=jobId
  let st=''
  try{
    const r=await storeFetchJob(requested)
    if(requested!==jobId||!r)return
    $('#card3 [data-chip]').hidden=false
    if($('#taskReceipt').classList.contains('stale')){
      $('#receiptNote').textContent=''
      $('#taskReceipt').classList.remove('stale')
    }
    notice()
    drawReceipt(r)
    $('#cntTotal').textContent=value(r.total)
    $('#cntSuccess').textContent=value(r.success)
    $('#cntFail').textContent=value(r.billing?.failed)
    st=r.status
    $('#jobStatus').textContent={pending:'待处理',running:'处理中',done:'已完成',failed:'失败',cancelled:'已取消'}[st]||'待核对'
    $('#jobStatus').className='tag '+(st==='done'?'done':st==='running'||st==='pending'?'running':'closed')
    const accounts=r.accounts||[]
    $('#accountList').innerHTML=accounts.map((a,index)=>{
      const stLabel=rowLabel(a)
      return `<article class="${a.status==='done'?'success':''}">
        <div class="row receiptHead"><strong>记录 ${index+1}</strong><span class="tag ${a.status==='done'?'done':a.status==='failed'?'closed':'running'}">${esc(stLabel)}</span></div>
        <div class="row receiptCharge"><span>本条扣次</span><small>${esc(rowCharge(a))}</small></div>
        ${a.need_code?`<div class="row"><input data-code-input="${a.id}" inputmode="numeric" maxlength="10" autocomplete="one-time-code" placeholder="邮箱收到的验证码"><button class="primary" data-code-send="${a.id}">提交验证码</button></div>`:''}
        ${a.status==='confirm'?`<div class="row"><button class="primary" data-confirm="continue" data-acc="${a.id}">继续（换号重试）</button><button class="outline" data-confirm="cancel" data-acc="${a.id}">取消（结束）</button></div>`:''}
      </article>`
    }).join('')
    const waiting=accounts.find(a=>a.need_code&&!codeDismissed.has(a.id))
    if(waiting)openCodeDialog(waiting.id)
    const finished=accounts.filter(a=>['done','failed','skipped'].includes(a.status)).length
    $('#jobProgress').value=accounts.length?Math.round(finished/accounts.length*100):0
    if(st==='done'||st==='failed'||st==='cancelled'){
      if(phase<4)setPhase(4)
      $('#jobProgress').value=100
      $('#card3 [data-chip]').hidden=true
      if(st==='cancelled'||r.billing?.cancelled||st==='failed'||r.fail){
        const text=st==='cancelled'?'整单已取消':st==='failed'?'任务失败':'已结束'
        $('#jobStatus').textContent=text
        $('#jobStatus').className='tag closed'
        if($('#heroBadge'))$('#heroBadge').textContent=text
      }
      return
    }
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
  $('#jobStatus').textContent='状态待核对'
  $('#jobStatus').className='tag closed'
  $('#card3 [data-chip]').hidden=true
  notice(message)
  if(!box.hidden){
    $('#receiptNote').textContent='上次读取的记录仅供参考，最新扣次尚未确认。'
    $('#stopReview').hidden=true
    $('#stopJob').hidden=true
    review=null
  }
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
const exportFmt=()=>{const s=$('#exportFmt');return s&&EXPORT_EXT[s.value]?s.value:'txt'}
const exportUrl=fmt=>'/api/auto/export?job_id='+jobId+'&token='+encodeURIComponent(jobToken)+'&format='+encodeURIComponent(fmt)
$('#export').onclick=()=>{
  const fmt=exportFmt()
  const a=document.createElement('a');a.href=exportUrl(fmt);a.download='auto-job-'+jobId+EXPORT_EXT[fmt];a.click()
}
$('#exportCopy').onclick=async()=>{
  try{
    const res=await fetch(exportUrl('txt'))
    if(!res.ok)return notify('未能读取文件，敏感内容不会显示在提示中。')
    await copy(await res.text())
  }catch{notify('复制失败，请检查网络后重试')}
}
const codeDlg=$('#codeDlg')
let dlgFor=null,codeBusy=false
const codeDismissed=new Set()
function openCodeDialog(accId){
  if(!codeDlg||codeDlg.open)return
  dlgFor=accId
  $('#codeInput').value=''
  codeDlg.showModal()
  $('#codeInput').focus()
}
async function submitCode(accId,code,btn){
  if(codeBusy)return
  if(!/^\d{4,10}$/.test(code))return notify('请输入 4 至 10 位数字验证码')
  codeBusy=true
  if(btn)btn.disabled=true
  try{
    await api('auto/code',{job_id:jobId,token:jobToken,account_id:accId,code})
    notify('已提交验证码')
    codeDismissed.delete(accId)
    if(codeDlg&&codeDlg.open)codeDlg.close()
    schedulePoll(0)
  }catch{notify('提交结果尚未确认，请勿重复提交。')}
  finally{codeBusy=false;if(btn)btn.disabled=false}
}
if(codeDlg){
  codeDlg.addEventListener('close',()=>{$('#codeInput').value=''})
  $('#codeForm').onsubmit=ev=>{ev.preventDefault();submitCode(dlgFor,$('#codeInput').value.trim(),$('#codeForm button[type=submit]'))}
  $('#codeCancel').onclick=()=>{if(dlgFor!=null)codeDismissed.add(dlgFor);codeDlg.close()}
}
$('#accountList').onclick=async ev=>{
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
    schedulePoll(0)
  }catch(e){
    notice('操作结果尚未确认，请以账单为准。')
    c.disabled=false
  }
}

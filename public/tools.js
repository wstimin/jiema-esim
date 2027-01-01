import {$,icons,api,notify,copy,EXPORT_EXT} from './common.js'
import {applySite} from './site-frame.js'
import {toolTerms} from './fees.js'
import {value,issueText,scrubSession} from './auto-receipt.js'
import {toolBalance,toolBill} from './tool-receipt.js'
icons()
let site=null,cdk=null,kind='2fa',jobId=null,jobToken='',busy=false,phase=1
const STORE_KEY='mayu.tools.job'
const BASE32=/^[A-Z2-7]{16,64}$/i
const HINTS={
  '2fa':'<code>邮箱----密码----接码地址（可选）</code>，每行一个。密码必填；接码地址用于自动读邮箱验证码，留空则到时弹窗手填。账号须未开启 2FA。',
  change2fa:'<code>邮箱----密码----旧2FA密钥----接码地址（可选）</code>。密码和旧 2FA 密钥必填；用旧密钥登录后换新密钥，旧密钥立即失效。',
  email:'<code>旧邮箱----密码----2FA密钥（可选）----接码地址（可选）</code>，下方填新邮箱。密码必填；账号有 2FA 密钥就要加上；接码地址留空则到时弹窗手填验证码。',
  login:'<code>邮箱----密码----2FA密钥（可选）----接码地址（可选）</code>。密码必填；账号有 2FA 密钥就要加上；登录后导出 Codex 令牌。'
}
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
window.addEventListener('pagehide',()=>{
  clearing=true
  clearTimeout(pollTimer)
  wipeInputs()
  $('#app').hidden=true
})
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
  $('#wallet').replaceChildren()
  clearReceipt()
  $('#app').hidden=true
  $('#heroBadge').hidden=true
  try{
    sessionStorage.removeItem(STORE_KEY)
  }catch{
    notice('已清空本页输入，无法确认浏览器会话是否删除。请关闭当前标签页。')
    return
  }
  location.replace(location.pathname)
}

function clearReceipt(){
  notice()
  $('#taskReceipt').hidden=true
  for(const id of ['jobDebits','billContext','receiptStamp'])$('#'+id).textContent=''
  for(const id of ['cntTotal','cntSuccess','cntFail'])$('#'+id).textContent='—'
  $('#accountList').replaceChildren()
  $('#jobProgress').value=0
}
function showBill(mode){
  const data=toolBill(mode),box=$('#taskReceipt')
  notice()
  box.dataset.tone=data.review?'review':'normal'
  box.classList.remove('stale')
  $('#jobDebits').textContent=data.title
  $('#billContext').textContent=data.note
  $('#receiptStamp').textContent='读取于 '+new Date().toLocaleTimeString('zh-CN',{hour12:false})
  box.hidden=false
}
function unavailable(status){
  if([401,403,404].includes(status)){
    clearReceipt()
    $('#jobStatus').textContent='记录不可用'
    $('#wallet').replaceChildren()
    $('#heroBadge').hidden=true
    if(codeDlg?.open)codeDlg.close()
    $('#codeInput').value=''
    clearJob()
    jobId=null;jobToken=''
  }else if(!$('#taskReceipt').hidden){
    const box=$('#taskReceipt')
    if(!box.classList.contains('stale')){
      $('#receiptStamp').textContent='更新失败 · 上次'+$('#receiptStamp').textContent
      box.classList.add('stale')
    }
  }
  notice(($('#taskReceipt').hidden?'':'以下为上次读取的记录。')+issueText(status))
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
    const m={1:['locked','未验证 CDK'],2:['ok','已就绪'],3:['run','处理中'],4:['done','已完成']}[p]||['locked','未验证 CDK']
    badge.dataset.state=m[0];badge.textContent=m[1]
  }
  if(p>=2&&site&&site.tools&&!site.tools.cdk){const chip=$('#card1 [data-chip]');if(chip)chip.textContent='无需验证'}
}
document.querySelectorAll('.step-card').forEach(c=>c.addEventListener('click',()=>{
  if(c.dataset.state!=='locked')return
  notify('请先完成前面的步骤')
  const active=document.querySelector('.step-card[data-state="active"]')
  if(active)active.scrollIntoView({behavior:'smooth',block:'center'})
},true))

async function load(){
  site=await api('catalog')
  applySite(site,'账号工具')
  const tools=site.tools||{}
  const known=tools.enabled===true&&typeof tools.cdk==='boolean'
  $('#toolTerms').textContent=toolTerms(tools)
  if(!known&&tools.enabled!==false){$('#toolTerms').dataset.tone='review';return}
  if(!tools.enabled){$('#closed').hidden=false;$('#app').hidden=true;return}
  $('#heroBadge').hidden=false
  $('#closed').hidden=true;$('#app').hidden=false
  $('#cdkBox').hidden=!tools.cdk
  $('#freeTip').hidden=!!tools.cdk
  showKind(kind)
  setPhase(tools.cdk?1:2)
  try{
    const saved=JSON.parse(sessionStorage.getItem(STORE_KEY)||'null')
    if(Number.isSafeInteger(saved?.jobId)&&saved.jobId>0&&typeof saved.token==='string'&&saved.token.trim()){jobId=saved.jobId;jobToken=saved.token;setPhase(3);schedulePoll(0)}
  }catch{}
}
load().catch(()=>{
  $('#toolTerms').textContent=toolTerms()
  $('#toolTerms').dataset.tone='review'
  notice('无法读取服务设置，收费状态尚未确认。')
})

function showKind(k){
  kind=k
  for(const b of document.querySelectorAll('#kindTabs button'))b.setAttribute('aria-pressed',String(b.dataset.kind===k))
  $('#kindHint').innerHTML=HINTS[k]
  $('#pane2fa').hidden=k!=='2fa'
  $('#paneChange').hidden=k!=='change2fa'
  $('#paneEmail').hidden=k!=='email'
  $('#paneLogin').hidden=k!=='login'
  updateStats()
}
$('#kindTabs').onclick=ev=>{
  const b=ev.target.closest('button[data-kind]')
  if(b)showKind(b.dataset.kind)
}

function linesOf(raw){return String(raw||'').split(/\r?\n/).map(l=>l.trim()).filter(Boolean)}
function splitLine(l){return l.split(/\s*(?:-{2,}|\||\t)\s*/).map(s=>s.trim()).filter(Boolean)}

function parse2fa(raw){
  const lines=linesOf(raw),invalid=[],dupes=new Set(),seen=new Set(),accounts=[]
  lines.forEach((l,idx)=>{
    const parts=splitLine(l)
    if(parts.length<2||!parts[0].includes('@')){invalid.push(idx+1);return}
    const email=parts[0]
    let password='',sms_url=''
    for(const p of parts.slice(1)){
      if(/^https?:\/\//i.test(p)){if(!sms_url)sms_url=p}
      else if(!password)password=p
    }
    if(!password){invalid.push(idx+1);return}
    const key=email.toLowerCase()
    if(seen.has(key)){dupes.add(key);return}
    seen.add(key)
    accounts.push({email,password,sms_url})
  })
  return {count:lines.length,accounts,invalid,dupes:dupes.size}
}

function parseChange2fa(raw){
  const lines=linesOf(raw),invalid=[],dupes=new Set(),seen=new Set(),accounts=[]
  lines.forEach((l,idx)=>{
    const parts=splitLine(l)
    if(parts.length<3||!parts[0].includes('@')){invalid.push(idx+1);return}
    const email=parts[0]
    let password='',secret='',sms_url=''
    for(const p of parts.slice(1)){
      if(/^https?:\/\//i.test(p)){if(!sms_url)sms_url=p}
      else if(BASE32.test(p)&&!secret)secret=p
      else if(!password)password=p
    }
    if(!password||!secret){invalid.push(idx+1);return}
    const key=email.toLowerCase()
    if(seen.has(key)){dupes.add(key);return}
    seen.add(key)
    accounts.push({email,password,secret,sms_url})
  })
  return {count:lines.length,accounts,invalid,dupes:dupes.size}
}

function parseEmail(raw){
  const lines=linesOf(raw),invalid=[],dupes=new Set(),seen=new Set(),accounts=[]
  const multi=lines.length>1
  lines.forEach((l,idx)=>{
    const parts=splitLine(l)
    if(parts.length<2||!parts[0].includes('@')){invalid.push(idx+1);return}
    const email=parts[0]
    let password='',secret='',newEmail='',urls=[]
    for(const p of parts.slice(1)){
      if(/^https?:\/\//i.test(p))urls.push(p)
      else if(p.includes('@')){if(!newEmail)newEmail=p}
      else if(BASE32.test(p)&&!secret)secret=p
      else if(!password)password=p
    }
    const sms_url=urls[0]||''
    let newSms=urls[1]||''
    if(!password){invalid.push(idx+1);return}
    // 每行没写新邮箱/新地址时用下方输入框的值（多行也生效）
    newEmail=newEmail||$('#newEmail').value.trim()
    newSms=newSms||$('#newSms').value.trim()
    if(!newEmail||!newEmail.includes('@')){invalid.push(idx+1);return}
    const key=email.toLowerCase()
    if(seen.has(key)){dupes.add(key);return}
    seen.add(key)
    accounts.push({email,password,secret,sms_url,new_email:newEmail,new_sms_url:newSms})
  })
  return {count:lines.length,accounts,invalid,dupes:dupes.size}
}

function parseLogin(raw){
  const lines=linesOf(raw),invalid=[],dupes=new Set(),seen=new Set(),accounts=[]
  lines.forEach((l,idx)=>{
    const parts=splitLine(l)
    if(parts.length<2||!parts[0].includes('@')){invalid.push(idx+1);return}
    const email=parts[0]
    let password='',secret='',sms_url=''
    for(const p of parts.slice(1)){
      if(/^https?:\/\//i.test(p)){if(!sms_url)sms_url=p}
      else if(BASE32.test(p)&&!secret)secret=p
      else if(!password)password=p
      else if(!secret)secret=p
    }
    if(!password){invalid.push(idx+1);return}
    const key=email.toLowerCase()
    if(seen.has(key)){dupes.add(key);return}
    seen.add(key)
    accounts.push({email,password,secret,sms_url})
  })
  return {count:lines.length,accounts,invalid,dupes:dupes.size}
}

function updateStats(){
  if(!site)return
  if(kind==='2fa'){
    const r=parse2fa($('#accounts2fa').value)
    $('#stats2fa small').textContent='输入 '+r.count+' 条 · 重复 '+r.dupes+' 条 · 可提交 '+r.accounts.length+' 个账号'+(r.invalid.length?' · 第 '+r.invalid.slice(0,5).join('、')+' 行格式无效':'')
  }else if(kind==='change2fa'){
    const r=parseChange2fa($('#accountsChange').value)
    $('#statsChange small').textContent='输入 '+r.count+' 条 · 重复 '+r.dupes+' 条 · 可提交 '+r.accounts.length+' 个账号'+(r.invalid.length?' · 第 '+r.invalid.slice(0,5).join('、')+' 行格式无效':'')
  }else if(kind==='login'){
    const r=parseLogin($('#accountsLogin').value)
    $('#statsLogin small').textContent='输入 '+r.count+' 条 · 重复 '+r.dupes+' 条 · 可提交 '+r.accounts.length+' 个账号'+(r.invalid.length?' · 第 '+r.invalid.slice(0,5).join('、')+' 行格式无效':'')
  }else{
    const r=parseEmail($('#accountsEmail').value)
    $('#statsEmail small').textContent='输入 '+r.count+' 条 · 重复 '+r.dupes+' 条 · 可提交 '+r.accounts.length+' 个账号'+(r.invalid.length?' · 第 '+r.invalid.slice(0,5).join('、')+' 行格式无效':'')
  }
}
for(const id of ['accounts2fa','accountsChange','accountsEmail','accountsLogin','newEmail','newSms'])$('#'+id).oninput=updateStats

function reset(){
  cdk=null;jobId=null;jobToken='';jobKind='';syncExportOptions();clearJob()
  $('#wallet').innerHTML=''
  clearReceipt()
  $('#accountList').innerHTML='<div class="placeholder">记录仅显示序号和状态，隐藏邮箱及原始结果</div>'
  $('#cntTotal').textContent='0';$('#cntSuccess').textContent='0';$('#cntFail').textContent='0'
  $('#jobStatus').textContent='待处理';$('#jobStatus').className='tag pending'
  setPhase(site&&site.tools&&!site.tools.cdk?2:1)
}
$('#paste').onclick=async()=>{
  reset()
  try{$('#code').value=(await navigator.clipboard.readText()).trim()}
  catch{notify('请在输入框中手动粘贴兑换码')}
  $('#code').focus()
}
$('#code').oninput=reset

async function checkCode(code,silent){
  if(!code){if(!silent)notify('请输入兑换码');return false}
  busy=true;$('#validate').disabled=true
  try{
    const r=await api('tools/validate',{code})
    if(clearing)return false
    cdk={code}
    const balance=document.createElement('p')
    balance.className='pass'
    balance.textContent=toolBalance(r)+'（验证时）'
    $('#wallet').replaceChildren(balance)
    if(phase<2)setPhase(2)
    if(!silent)notify('CDK 验证成功，可提交账号')
    return true
  }catch{if(!silent)notice('未能核对卡片余额，请联系商家。');return false}
  finally{busy=false;$('#validate').disabled=false}
}
async function validate(){
  const code=$('#code').value.trim().replace(/[-\s]/g,'').toUpperCase()
  return checkCode(code,false)
}
$('#validate').onclick=validate
$('#code').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();validate()}}

async function submit(){
  if(busy)return
  if(site.tools.cdk&&!cdk)return notify('请先验证兑换码')
  const parsed=kind==='2fa'?parse2fa($('#accounts2fa').value):kind==='change2fa'?parseChange2fa($('#accountsChange').value):kind==='login'?parseLogin($('#accountsLogin').value):parseEmail($('#accountsEmail').value)
  if(parsed.invalid.length)return notify('第 '+parsed.invalid.slice(0,5).join('、')+' 行格式无效，请检查后重试')
  if(!parsed.accounts.length)return notify('请填写账号')
  if(parsed.accounts.length>200)return notify('最多提交 200 个账号')
  busy=true;$('#submit').disabled=true
  try{
    const body={kind,accounts:parsed.accounts}
    if(site.tools.cdk)body.code=cdk.code
    const r=await api('tools/submit',body)
    if(clearing)return
    clearReceipt()
    jobId=r.job_id;jobToken=r.token||'';saveJob()
    $('#wallet').replaceChildren()
    $('#cntTotal').textContent=value(r.total)
    $('#jobStatus').textContent='处理中';$('#jobStatus').className='tag running'
    setPhase(3)
    notify('已提交 '+r.total+' 个账号，开始处理')
    schedulePoll(0)
  }catch{notice('未能确认提交结果，请先核对记录，避免重复扣次。')}
  finally{busy=false;$('#submit').disabled=false}
}
$('#submit').onclick=submit

let isPolling=false
const TOOLS_EXPORT_EXT=EXPORT_EXT
const EXTRA_EXPORT=['sub2api','cpa','cpa-text','cockpit']
let jobKind=''
function syncExportOptions(){
  const s=$('#exportFmt');if(!s)return
  // 只有「邮箱转换格式」任务会拿到 OAuth 令牌，其他工具类型只保留 TXT 选项
  const login=jobKind==='login'
  for(const o of s.options)if(EXTRA_EXPORT.includes(o.value)){o.hidden=!login;o.disabled=!login}
  if(!login&&EXTRA_EXPORT.includes(s.value))s.value='txt'
}
const toolsExportFmt=()=>{const s=$('#exportFmt');return s&&TOOLS_EXPORT_EXT[s.value]&&!(s.selectedOptions[0]&&s.selectedOptions[0].hidden)?s.value:'txt'}
const toolsExportUrl=fmt=>'/api/tools/export?job_id='+jobId+'&token='+encodeURIComponent(jobToken)+'&format='+encodeURIComponent(fmt)
$('#export').onclick=()=>{
  const fmt=toolsExportFmt()
  const a=document.createElement('a');a.href=toolsExportUrl(fmt);a.download='tools-job-'+jobId+TOOLS_EXPORT_EXT[fmt];a.click()
}
$('#exportCopy').onclick=async()=>{
  try{
    const res=await fetch(toolsExportUrl('txt'))
    if(!res.ok)return notify('无法读取结果')
    await copy(await res.text())
  }catch{notify('复制失败，请检查网络后重试')}
}
const codeDlg=$('#codeDlg')
let dlgFor=null
const codeDismissed=new Set()
function openCodeDialog(accId,label){
  if(!codeDlg||codeDlg.open)return
  dlgFor=accId
  const title=$('#codeDlgTitle')
  if(title)title.textContent='输入'+(label||'邮箱验证码')
  $('#codeInput').value=''
  codeDlg.showModal()
  $('#codeInput').focus()
}
let codeBusy=false
async function submitCode(accId,code,btn){
  if(codeBusy)return
  if(!/^\d{4,10}$/.test(code))return notify('请输入 4 至 10 位数字验证码')
  codeBusy=true
  if(btn)btn.disabled=true
  try{
    await api('tools/code',{job_id:jobId,token:jobToken,account_id:accId,code})
    notify('已提交验证码')
    codeDismissed.delete(accId)
    if(codeDlg&&codeDlg.open)codeDlg.close()
    schedulePoll(0)
  }catch{notify('本次提交未确认')}
  finally{codeBusy=false;if(btn)btn.disabled=false}
}
if(codeDlg){
  $('#codeForm').onsubmit=ev=>{ev.preventDefault();submitCode(dlgFor,$('#codeInput').value.trim(),$('#codeForm button[type=submit]'))}
  $('#codeCancel').onclick=()=>{if(dlgFor!=null)codeDismissed.add(dlgFor);codeDlg.close()}
  document.addEventListener('click',ev=>{
    const b=ev.target.closest('[data-code-send]')
    if(!b)return
    const inp=document.querySelector('[data-code-input="'+b.dataset.codeSend+'"]')
    submitCode(Number(b.dataset.codeSend),(inp&&inp.value||'').trim(),b)
  })
}
let pollTimer=null
const schedulePoll=(ms=3000)=>{clearTimeout(pollTimer);pollTimer=setTimeout(()=>{pollTimer=null;poll()},ms)}
async function poll(){
  if(clearing||!jobId||isPolling)return
  const requested=jobId,credential=jobToken
  isPolling=true
  let st=''
  try{
    const res=await fetch('/api/tools/job/'+jobId+'?token='+encodeURIComponent(jobToken))
    const r=res.ok?await res.json():null
    if(clearing||jobId!==requested||jobToken!==credential)return
    if(!res.ok||!r){unavailable(res.ok?404:res.status);return}
    if(r.id!==requested||!Array.isArray(r.accounts)){unavailable(404);return}
    showBill(r.mode)
    $('#cntTotal').textContent=value(r.total)
    $('#cntSuccess').textContent=value(r.success)
    $('#cntFail').textContent=value(r.fail)
    st=r.status
    if(r.kind&&r.kind!==jobKind){jobKind=r.kind;syncExportOptions()}
    $('#jobStatus').textContent={pending:'待处理',running:'处理中',done:'已完成',failed:'失败',cancelled:'已取消'}[st]||'待核对'
    $('#jobStatus').className='tag '+(st==='done'?'done':st==='running'||st==='pending'?'running':'closed')
    const accounts=r.accounts||[]
    $('#accountList').innerHTML=accounts.map((a,index)=>{
      const stLabel={pending:'待处理',processing:'处理中',done:'已完成',failed:'失败'}[a.status]||'待核对'
      return `<article class="${a.status==='done'?'success':''}">
        <div class="row"><strong>记录 ${index+1}</strong><span class="tag ${a.status==='done'?'done':a.status==='failed'?'closed':'running'}">${stLabel}</span></div>
        ${a.need_code?`<div class="row"><input data-code-input="${a.id}" inputmode="numeric" maxlength="10" autocomplete="one-time-code" placeholder="邮箱收到的验证码"><button class="primary" data-code-send="${a.id}">提交验证码</button></div>`:''}
      </article>`
    }).join('')
    const waiting=accounts.find(a=>a.need_code&&!codeDismissed.has(a.id))
    if(waiting)openCodeDialog(waiting.id,waiting.code_label)
    const ended=accounts.filter(a=>['done','failed','skipped'].includes(a.status)).length
    $('#jobProgress').value=accounts.length?Math.round(100*ended/accounts.length):0
    if(st==='done'||st==='failed'||st==='cancelled'){
      if(phase<4)setPhase(4)
      return
    }
  }catch{if(!clearing&&requested===jobId&&credential===jobToken)unavailable(0)}
  finally{isPolling=false}
  if(jobId&&st!=='done'&&st!=='failed'&&st!=='cancelled')schedulePoll()
}

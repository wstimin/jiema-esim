import {$,icons,api,esc,notify,time,copy} from './common.js'
icons()
let site=null,cdk=null,kind='2fa',jobId=null,jobToken='',busy=false,phase=1
const STORE_KEY='mayu.tools.job'
const BASE32=/^[A-Z2-7]{16,64}$/i
const HINTS={
  '2fa':'每行一个账号：<code>邮箱----密码----接码地址</code><br>接码地址用于读取登录与重认证时发到该邮箱的 6 位验证码。账号必须尚未开启 2FA，成功后返回新的 TOTP 密钥。',
  change2fa:'每行一个账号：<code>邮箱----密码----旧2FA密钥----接码地址</code><br>先用旧密钥登录，再注册并激活新密钥，最后禁用旧因子。成功后返回新的 TOTP 密钥，旧密钥立即失效。',
  email:'每行一个账号：<code>旧邮箱----密码----2FA密钥----旧接码地址</code><br>2FA 密钥可留空（账号未开启 2FA 时）。单行提交时，新邮箱与新邮箱接码地址填在下方输入框；多行提交时，每行末尾追加 <code>----新邮箱----新邮箱接码地址</code>。新邮箱接码地址可留空——留空时处理到「等待新邮箱验证码」会弹窗让你手动输入收到的验证码，只输入一次，输错该账号直接失败。',
  login:'每行一个账号：<code>邮箱----密码----2FA密钥(可空)----接码地址</code><br>用邮箱密码登录并换取 Codex 令牌，成功后可在「导出结果」下载 sub2api 与 CPA 格式。第三段也可填 Refresh Token（直接刷新令牌）；接码地址用于读取登录时发到邮箱的 6 位验证码。需要手机号验证的账号会失败且不扣次。'
}
function saveJob(){try{sessionStorage.setItem(STORE_KEY,JSON.stringify({jobId,token:jobToken,code:cdk?.code||''}))}catch{}}
function clearJob(){try{sessionStorage.removeItem(STORE_KEY)}catch{}}
function setCard(id,state){
  const c=$('#'+id);if(!c)return
  c.dataset.state=state
  const chip=c.querySelector('[data-chip]');if(chip)chip.textContent={locked:'未解锁',active:'当前步骤',done:'已完成'}[state]
  const body=c.querySelector('.step-body');if(body)body.toggleAttribute('inert',state==='locked')
}
function setPhase(p){
  phase=p
  for(const li of document.querySelectorAll('#stepper li')){
    const n=Number(li.dataset.step)
    li.className=n<p?'done':n===p?'active':''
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
  if(p>=2&&site&&site.tools&&!site.tools.cdk&&!(site.tools.login&&site.tools.login.cdk)){const chip=$('#card1 [data-chip]');if(chip)chip.textContent='无需验证'}
}
document.querySelectorAll('.step-card').forEach(c=>c.addEventListener('click',()=>{
  if(c.dataset.state!=='locked')return
  notify('请先完成前面的步骤')
  const active=document.querySelector('.step-card[data-state="active"]')
  if(active)active.scrollIntoView({behavior:'smooth',block:'center'})
},true))

async function load(){
  site=await api('catalog')
  $('#brand').textContent=site.brand
  const buy=$('#buy')
  if(buy){buy.hidden=!site.buyUrl;if(site.buyUrl)buy.href=site.buyUrl}
  document.title=site.brand+' · 账号工具'
  const tools=site.tools||{}
  if(!tools.enabled){$('#closed').hidden=false;$('#app').hidden=true;return}
  $('#closed').hidden=true;$('#app').hidden=false
  const loginOn=!!(tools.login&&tools.login.enabled)
  const loginTab=$('#loginTab');if(loginTab)loginTab.hidden=!loginOn
  if(!loginOn&&kind==='login')kind='2fa'
  const anyCdk=!!tools.cdk||!!(tools.login&&tools.login.cdk)
  $('#cdkBox').hidden=!anyCdk
  $('#freeTip').hidden=anyCdk
  showKind(kind)
  setPhase(tools.cdk?1:2)
  try{
    const saved=JSON.parse(sessionStorage.getItem(STORE_KEY)||'null')
    if(saved&&saved.code&&anyCdk){$('#code').value=saved.code;await checkCode(saved.code,true)}
    if(saved&&saved.jobId&&saved.token){jobId=saved.jobId;jobToken=saved.token;setPhase(3);poll()}
  }catch{}
}
load().catch(()=>notify('暂时无法连接服务器'))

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
  if(!b)return
  showKind(b.dataset.kind)
  if(kind==='login'&&site&&site.tools&&site.tools.login&&site.tools.login.cdk&&!cdk)notify('邮箱转换格式需要兑换码，请先验证 CDK')
}

function linesOf(raw){return String(raw||'').split(/\r?\n/).map(l=>l.trim()).filter(Boolean)}
function splitLine(l){return l.split(/\s*(?:-{2,}|\||\t)\s*/).map(s=>s.trim()).filter(Boolean)}

function parse2fa(raw){
  const lines=linesOf(raw),invalid=[],dupes=new Set(),seen=new Set(),accounts=[]
  lines.forEach((l,idx)=>{
    const parts=splitLine(l)
    if(parts.length<3||!parts[0].includes('@')){invalid.push(idx+1);return}
    const email=parts[0]
    let password='',sms_url=''
    for(const p of parts.slice(1)){
      if(/^https?:\/\//i.test(p)){if(!sms_url)sms_url=p}
      else if(!password)password=p
    }
    if(!password||!sms_url){invalid.push(idx+1);return}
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
    if(parts.length<4||!parts[0].includes('@')){invalid.push(idx+1);return}
    const email=parts[0]
    let password='',secret='',sms_url=''
    for(const p of parts.slice(1)){
      if(/^https?:\/\//i.test(p)){if(!sms_url)sms_url=p}
      else if(BASE32.test(p)&&!secret)secret=p
      else if(!password)password=p
    }
    if(!password||!secret||!sms_url){invalid.push(idx+1);return}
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
    if(parts.length<3||!parts[0].includes('@')){invalid.push(idx+1);return}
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
    if(!password||!sms_url){invalid.push(idx+1);return}
    if(!multi){
      newEmail=$('#newEmail').value.trim()||newEmail
      newSms=$('#newSms').value.trim()||newSms
    }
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
    if(parts.length<3||!parts[0].includes('@')){invalid.push(idx+1);return}
    const email=parts[0]
    let password='',secret='',sms_url=''
    for(const p of parts.slice(1)){
      if(/^https?:\/\//i.test(p)){if(!sms_url)sms_url=p}
      else if(BASE32.test(p)&&!secret)secret=p
      else if(!password)password=p
      else if(!secret)secret=p
    }
    if(!password||!sms_url){invalid.push(idx+1);return}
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
  $('#accountList').innerHTML='<div class="placeholder">提交账号后，这里显示每个账号的实时进度</div>'
  lastIdx.clear()
  if($('#jobProgress'))$('#jobProgress').value=0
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
    cdk={code,r}
    const left=r.total-r.used-(r.inflight||0)
    $('#wallet').innerHTML=`<div class="pass">
      <div class="row"><strong>…${esc(r.tail)}</strong><span>${esc(r.name||'账号工具')}</span></div>
      <div class="counters"><span>剩余次数<b>${left}</b></span><span>已使用<b>${r.used}</b></span><span>处理中<b>${r.inflight||0}</b></span><span>总次数<b>${r.total}</b></span></div>
      <progress value="${r.used}" max="${r.total}"></progress>
      <small>每成功处理 1 个账号扣 1 次 · 失败不扣次</small>
    </div>`
    if(phase<2)setPhase(2)
    if(!silent)notify('CDK 验证成功，可提交账号')
    return true
  }catch(e){if(!silent)notify(e.message||'验证失败');return false}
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
  const needCdk=kind==='login'?!!(site.tools.login&&site.tools.login.cdk):!!site.tools.cdk
  if(needCdk&&!cdk)return notify('请先验证兑换码')
  const parsed=kind==='2fa'?parse2fa($('#accounts2fa').value):kind==='change2fa'?parseChange2fa($('#accountsChange').value):kind==='login'?parseLogin($('#accountsLogin').value):parseEmail($('#accountsEmail').value)
  if(parsed.invalid.length)return notify('第 '+parsed.invalid.slice(0,5).join('、')+' 行格式无效，请检查后重试')
  if(!parsed.accounts.length)return notify('请填写账号')
  if(parsed.accounts.length>200)return notify('最多提交 200 个账号')
  busy=true;$('#submit').disabled=true
  try{
    const body={kind,accounts:parsed.accounts}
    if(cdk)body.code=cdk.code
    const r=await api('tools/submit',body)
    jobId=r.job_id;jobToken=r.token||'';saveJob()
    $('#cntTotal').textContent=r.total
    $('#jobStatus').textContent='处理中';$('#jobStatus').className='tag running'
    lastIdx.clear();$('#accountList').innerHTML=''
    setPhase(3)
    notify('已提交 '+r.total+' 个账号，开始处理')
    poll()
  }catch(e){notify(e.message||'提交失败')}
  finally{busy=false;$('#submit').disabled=false}
}
$('#submit').onclick=submit

let isPolling=false
const MS_TOOLS={
  '2fa':{labels:['登录账号','重新验证','注册 2FA','激活 2FA','完成'],keys:[['登录账号','打开登录'],['重新验证登录状态'],['注册 2FA'],['激活 2FA'],[]]},
  'change2fa':{labels:['登录账号','注册新 2FA','激活新 2FA','移除旧因子','完成'],keys:[['登录账号','打开登录'],['注册新的 2FA'],['激活新的 2FA'],['移除旧的 2FA 因子'],[]]},
  'email':{labels:['登录原账号','提交换绑','重新登录','新邮箱验证码','验证新邮箱','新邮箱登录','完成'],keys:[['登录原账号','打开登录'],['提交换绑申请'],['重新登录原账号'],['等待新邮箱验证码'],['验证新邮箱'],['新邮箱重新登录'],[]]},
  'login':{labels:['登录账号','邮箱验证码','换取令牌','完成'],keys:[['打开 GPT 登录','提交邮箱','提交密码','提交 2FA 动态码'],['等待邮箱验证码','提交邮箱验证码'],['换取令牌'],[]]}
}
const lastIdx=new Map()
function msState(a){
  const def=MS_TOOLS[a.kind]||MS_TOOLS['2fa']
  const n=def.labels.length
  if(a.status==='done'){lastIdx.set(a.id,n-1);return {labels:def.labels,cur:n-1,n,done:true,fail:false,warn:false,pct:100}}
  let cur=a.status==='pending'?-1:0
  const text=String(a.step||'')
  if(cur>=0)for(let i=0;i<n;i++)if(def.keys[i].some(k=>text.includes(k)))cur=Math.max(cur,i)
  const remembered=lastIdx.get(a.id)
  if(remembered!==undefined&&remembered>cur)cur=remembered
  if(cur>=0)lastIdx.set(a.id,cur)
  const pct=cur<0?0:Math.round((cur+1)/n*100)
  return {labels:def.labels,cur,n,done:false,fail:a.status==='failed',warn:false,pct}
}
function msHtml(m){
  const n=m.n
  const fill=m.done?100:(m.cur<0?0:(m.cur+0.5)/n*100)
  const labels=m.labels.map((l,i)=>`<span class="${m.done||i<m.cur?'done':i===m.cur?'cur':''}">${l}</span>`).join('')
  const nodes=m.labels.map((l,i)=>{
    let cls=''
    if(m.done||i<m.cur)cls='done'
    else if(i===m.cur)cls=m.fail?'fail':'cur'
    return `<i class="ms-node ${cls}" data-i="${i}"></i>`
  }).join('')
  return `<div class="ms" data-n="${n}" data-fill="${fill.toFixed(2)}"><div class="ms-labels">${labels}</div><div class="ms-track"><i class="ms-fill"></i>${nodes}</div></div>`
}
function paintMs(root){
  for(const ms of root.querySelectorAll('.ms')){
    const n=Number(ms.dataset.n)||1
    ms.querySelector('.ms-labels').style.gridTemplateColumns='repeat('+n+',1fr)'
    ms.querySelector('.ms-fill').style.width=(Number(ms.dataset.fill)||0)+'%'
    for(const node of ms.querySelectorAll('.ms-node'))node.style.left=((Number(node.dataset.i)+0.5)/n*100).toFixed(2)+'%'
  }
}
const TOOLS_EXPORT_EXT={csv:'.csv',txt:'.txt',sub2api:'-sub2api.json',cpa:'-cpa.zip','cpa-text':'-cpa.jsonl'}
const EXTRA_EXPORT=['sub2api','cpa','cpa-text']
let jobKind=''
function syncExportOptions(){
  const s=$('#exportFmt');if(!s)return
  for(const o of s.options)if(EXTRA_EXPORT.includes(o.value))o.disabled=jobKind!=='login'
  if(s.selectedOptions[0]&&s.selectedOptions[0].disabled)s.value='csv'
}
const toolsExportFmt=()=>{const s=$('#exportFmt');return s&&TOOLS_EXPORT_EXT[s.value]&&!(s.selectedOptions[0]&&s.selectedOptions[0].disabled)?s.value:'csv'}
const toolsExportUrl=fmt=>'/api/tools/export?job_id='+jobId+'&token='+encodeURIComponent(jobToken)+'&format='+encodeURIComponent(fmt)
$('#export').onclick=()=>{
  const fmt=toolsExportFmt()
  const a=document.createElement('a');a.href=toolsExportUrl(fmt);a.download='tools-job-'+jobId+TOOLS_EXPORT_EXT[fmt];a.click()
}
$('#exportCopy').onclick=async()=>{
  try{
    const res=await fetch(toolsExportUrl('txt'))
    if(!res.ok){let m='导出失败';try{m=(await res.json()).error||m}catch{}return notify(m)}
    await copy(await res.text())
  }catch{notify('复制失败，请检查网络后重试')}
}
const codeDlg=$('#codeDlg')
let dlgFor=null
const codeDismissed=new Set()
function openCodeDialog(accId){
  if(!codeDlg||codeDlg.open)return
  dlgFor=accId
  $('#codeInput').value=''
  codeDlg.showModal()
  $('#codeInput').focus()
}
async function submitCode(accId,code,btn){
  if(!/^\d{6}$/.test(code))return notify('请输入 6 位数字验证码')
  if(btn)btn.disabled=true
  try{
    await api('tools/code',{job_id:jobId,token:jobToken,account_id:accId,code})
    notify('已提交验证码')
    codeDismissed.delete(accId)
    if(codeDlg&&codeDlg.open)codeDlg.close()
    poll()
  }catch(e){notify(e.message||'提交失败')}
  finally{if(btn)btn.disabled=false}
}
if(codeDlg){
  $('#codeForm').onsubmit=ev=>{ev.preventDefault();submitCode(dlgFor,$('#codeInput').value.trim(),null)}
  $('#codeCancel').onclick=()=>{if(dlgFor!=null)codeDismissed.add(dlgFor);codeDlg.close()}
  document.addEventListener('click',ev=>{
    const b=ev.target.closest('[data-code-send]')
    if(!b)return
    const inp=document.querySelector('[data-code-input="'+b.dataset.codeSend+'"]')
    submitCode(Number(b.dataset.codeSend),(inp&&inp.value||'').trim(),b)
  })
}
async function poll(){
  if(!jobId||isPolling)return
  isPolling=true
  let st=''
  try{
    const res=await fetch('/api/tools/job/'+jobId+'?token='+encodeURIComponent(jobToken))
    const r=res.ok?await res.json():null
    if(!r){notify('任务不存在');return}
    $('#cntTotal').textContent=r.total||0
    $('#cntSuccess').textContent=r.success||0
    $('#cntFail').textContent=r.fail||0
    st=r.status
    if(r.kind&&r.kind!==jobKind){jobKind=r.kind;syncExportOptions()}
    $('#jobStatus').textContent={pending:'待处理',running:'处理中',done:'已完成',failed:'失败',cancelled:'已取消'}[st]||st
    $('#jobStatus').className='tag '+(st==='done'?'done':st==='running'||st==='pending'?'running':'closed')
    const accounts=r.accounts||[]
    let sum=0
    $('#accountList').innerHTML=accounts.map(a=>{
      const m=msState(a);sum+=m.pct
      const stLabel={pending:'待处理',processing:'处理中',done:'已完成',failed:'失败'}[a.status]||a.status
      const label=a.kind==='email'?'换绑邮箱':a.kind==='change2fa'?'更换 2FA':a.kind==='login'?'邮箱转换格式':'开启 2FA'
      return `<article class="${a.status==='done'?'success':''}">
        <div class="row"><strong>${esc(a.email)}</strong><span class="tag ${a.status==='done'?'done':a.status==='failed'?'closed':'running'}">${stLabel}</span><small>${label}</small></div>
        ${a.new_email?`<div class="row value"><span>新邮箱</span><b>${esc(a.new_email)}</b></div>`:''}
        ${msHtml(m)}
        ${a.step&&a.status!=='done'&&a.status!=='failed'?`<div class="row value"><span>当前步骤</span><small>${esc(a.step)}</small></div>`:''}
        ${a.need_code?`<div class="row"><input data-code-input="${a.id}" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="新邮箱收到的验证码"><button class="primary" data-code-send="${a.id}">提交验证码</button></div>`:''}
        ${a.result?`<div class="row value"><span>结果</span><small>${esc(a.result)}</small></div>`:''}
      </article>`
    }).join('')
    paintMs($('#accountList'))
    const waiting=accounts.find(a=>a.need_code&&!codeDismissed.has(a.id))
    if(waiting)openCodeDialog(waiting.id)
    $('#jobProgress').value=accounts.length?Math.round(sum/accounts.length):(st==='done'?100:0)
    if(st==='done'||st==='failed'||st==='cancelled'){
      if(phase<4)setPhase(4)
      return
    }
  }catch(e){notify('进度查询失败：'+(e.message||''))}
  finally{isPolling=false}
  if(jobId&&st!=='done'&&st!=='failed'&&st!=='cancelled')setTimeout(poll,3000)
}
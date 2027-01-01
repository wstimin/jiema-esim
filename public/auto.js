import {$,icon,icons,api,esc,copy,notify,money,time,labels} from './common.js'
icons()
icons()
let site,cdk,jobId=null,busy=false,jobToken='',phase=1
const STORE_KEY='mayu.auto.job'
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
  $('#brand').textContent=site.brand
  const buy=$('#buy')
  if(buy){buy.hidden=!site.buyUrl;if(site.buyUrl)buy.href=site.buyUrl}
  document.title=site.brand+' · 自动接码'
  setPhase(1)
  try{
    const saved=JSON.parse(sessionStorage.getItem(STORE_KEY)||'null')
    if(saved&&saved.code){$('#code').value=saved.code;await checkCode(saved.code,true)}
    if(saved&&saved.jobId&&saved.token){jobId=saved.jobId;jobToken=saved.token;setPhase(3);schedulePoll(0)}
  }catch{}
}
load().catch(()=>notify('暂时无法连接服务器'))
function toast(msg,tp='info'){notify(msg)}
function reset(){
  cdk=null;jobId=null;jobToken='';clearJob()
  $('#wallet').innerHTML=''
  $('#accountList').innerHTML='<div class="placeholder">提交账号后，这里显示每个账号的实时进度</div>'
  lastIdx.clear()
  if($('#jobProgress'))$('#jobProgress').value=0
  $('#cntTotal').textContent='0';$('#cntSuccess').textContent='0';$('#cntFail').textContent='0'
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
    cdk={code,r}
    $('#wallet').innerHTML=`<div class="pass">
      <div class="row"><strong>…${esc(r.tail)}</strong><span>模式：${r.mode==='auto'?'自动接码':'手动接码'}</span></div>
      <div class="counters"><span>剩余次数<b>${r.total-r.used-(r.inflight||0)}</b></span><span>已使用<b>${r.used}</b></span>${r.inflight?'<span>处理中<b>'+r.inflight+'</b></span>':''}<span>总次数<b>${r.total}</b></span></div>
      <progress value="${r.total-r.used}" max="${r.total}"></progress>
      <small>有效期 ${r.expires?time(r.expires):'永久有效'} · 自动接码后扣 1 次${r.stats?' · 并发 '+r.stats.resources+' · 空闲 '+r.stats.free:''}</small>
    </div>`
    if(phase<2)setPhase(2)
    if(!silent)notify('CDK 验证成功，可提交账号')
    return true
  }catch(e){
    if(!silent)notify(e.message||'验证失败')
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
    jobId=r.job_id;jobToken=r.token||'';saveJob()
    $('#cntTotal').textContent=r.total
    $('#jobStatus').textContent='处理中';$('#jobStatus').className='tag running'
    lastIdx.clear();$('#accountList').innerHTML=''
    setPhase(3)
    notify('已提交 '+r.total+' 个账号，开始自动处理')
    schedulePoll(0)
  }catch(e){
    notify(e.message||'提交失败')
  }finally{busy=false;$('#submit').disabled=false}
}
$('#submit').onclick=submit
let isPolling=false,pollTimer=null
const schedulePoll=(ms=3000)=>{clearTimeout(pollTimer);pollTimer=setTimeout(()=>{pollTimer=null;poll()},ms)}
const MS_LOGIN={labels:['打开登录','提交邮箱','验证身份','邮箱验证码','手机验证','换取令牌','完成'],keys:[['打开 GPT 登录'],['提交邮箱'],['提交密码','提交 2FA 动态码'],['等待邮箱验证码','提交邮箱验证码'],['手机号验证','购买手机号','提交手机号','等待手机验证码','提交手机验证码'],['换取令牌'],['登录成功']]}
const MS_REFRESH={labels:['刷新令牌','完成'],keys:[['刷新令牌'],['登录成功']]}
const lastIdx=new Map()
function msState(a){
  const text=String(a.result||'')
  const def=(a.type==='refresh'||text.includes('刷新令牌'))?MS_REFRESH:MS_LOGIN
  const n=def.labels.length
  if(a.status==='done'){lastIdx.set(a.id,n-1);return {labels:def.labels,cur:n-1,n,done:true,fail:false,warn:false,pct:100}}
  let cur=a.status==='pending'?-1:0
  if(cur>=0)for(let i=0;i<n;i++)if(def.keys[i].some(k=>text.includes(k)))cur=Math.max(cur,i)
  const remembered=lastIdx.get(a.id)
  if(remembered!==undefined&&remembered>cur)cur=remembered
  if(a.status==='confirm')cur=Math.max(cur,4)
  if(cur>=0)lastIdx.set(a.id,cur)
  const pct=cur<0?0:Math.round((cur+1)/n*100)
  return {labels:def.labels,cur,n,done:false,fail:a.status==='failed',warn:a.status==='confirm',pct}
}
function msHtml(m){
  const n=m.n
  const fill=m.done?100:(m.cur<0?0:(m.cur+0.5)/n*100)
  const labels=m.labels.map((l,i)=>`<span class="${m.done||i<m.cur?'done':i===m.cur?'cur':''}">${l}</span>`).join('')
  const nodes=m.labels.map((l,i)=>{
    let cls=''
    if(m.done||i<m.cur)cls='done'
    else if(i===m.cur)cls=m.fail?'fail':(m.warn?'cur warn':'cur')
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
    if(r.stats){const s=r.stats;$('#poolStats small').textContent='资源 '+s.resources+' · 进行中 '+s.inUse+' · 空闲 '+s.free+' · 排队 '+s.queued+(s.needCode?' · 待填码 '+s.needCode:'')+(s.confirm?' · 待确认 '+s.confirm:'')}
    st=r.status
    $('#jobStatus').textContent={pending:'待处理',running:'处理中',done:'已完成',failed:'失败',cancelled:'已取消'}[st]||st
    $('#jobStatus').className='tag '+(st==='done'?'done':st==='running'||st==='pending'?'running':'closed')
    const accounts=r.accounts||[]
    let sum=0
    $('#accountList').innerHTML=accounts.map(a=>{
      const m=msState(a);sum+=m.pct
      const stLabel={pending:'待处理',processing:'处理中',need_code:'等待验证码',confirm:'待确认',done:'已完成',failed:'失败',skipped:'跳过'}[a.status]||a.status
      const typeLabel={microsoft:'邮箱验证码',twofa:'2FA 动态码','2fa':'2FA 验证码',refresh:'RefreshToken',link:'接码链接',manual:'手动验证码',auto:'短信验证码'}[a.type]||a.type||'自动'
      return `<article class="${a.status==='done'?'success':''}">
        <div class="row"><strong>${esc(a.account)}</strong><span class="tag ${a.status==='done'?'done':a.status==='failed'?'closed':'running'}">${stLabel}</span><small>${typeLabel}</small></div>
        ${msHtml(m)}
        ${a.need_code?`<div class="row"><input data-code-input="${a.id}" inputmode="numeric" maxlength="10" autocomplete="one-time-code" placeholder="邮箱收到的验证码"><button class="primary" data-code-send="${a.id}">提交验证码</button></div>`:''}
        ${a.phone_no?`<div class="row value"><span>手机号</span><b>${esc(a.phone_no)}</b><small>已换 ${a.phone_attempts||0} 个号</small></div>`:''}
        ${a.phone?`<div class="row value"><span>号码</span><b>${esc(a.phone)}</b></div>`:''}
        ${a.code?`<div class="row value"><span>验证码</span><b>${esc(a.code)}</b><button class="link" data-copy="${esc(a.code)}">${icon('Copy',14)}</button></div>`:''}
        ${a.result?`<div class="row value"><span>结果</span><small>${esc(a.result)}</small></div>`:''}
        ${a.status==='confirm'?`<div class="row"><button class="primary" data-confirm="continue" data-acc="${a.id}">继续（换号重试）</button><button class="outline" data-confirm="cancel" data-acc="${a.id}">取消（结束）</button></div>`:''}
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
  finally{
    isPolling=false
  }
  if(jobId && st !== 'done' && st !== 'failed' && st !== 'cancelled') schedulePoll()
}
async function storeFetchJob(id){
  const res=await fetch('/api/auto/job/'+id+'?token='+encodeURIComponent(jobToken))
  if(!res.ok)return null
  return res.json()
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
    if(!res.ok){let m='导出失败';try{m=(await res.json()).error||m}catch{}return notify(m)}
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
  }catch(e){notify(e.message||'提交失败')}
  finally{codeBusy=false;if(btn)btn.disabled=false}
}
if(codeDlg){
  $('#codeForm').onsubmit=ev=>{ev.preventDefault();submitCode(dlgFor,$('#codeInput').value.trim(),$('#codeForm button[type=submit]'))}
  $('#codeCancel').onclick=()=>{if(dlgFor!=null)codeDismissed.add(dlgFor);codeDlg.close()}
}
$('#accountList').onclick=async ev=>{
  const sb=ev.target.closest('[data-code-send]')
  if(sb){
    const inp=document.querySelector('[data-code-input="'+sb.dataset.codeSend+'"]')
    return submitCode(Number(sb.dataset.codeSend),(inp&&inp.value||'').trim(),sb)
  }
  const b=ev.target.closest('[data-copy]')
  if(b)return copy(b.dataset.copy)
  const c=ev.target.closest('[data-confirm]')
  if(!c)return
  c.disabled=true
  try{
    await api('auto/confirm',{job_id:jobId,token:jobToken,account_id:Number(c.dataset.acc),action:c.dataset.confirm})
    notify(c.dataset.confirm==='cancel'?'已取消并结束该账号':'已确认继续，将换号重试')
    schedulePoll(0)
  }catch(e){
    notify(e.message||'操作失败')
    c.disabled=false
  }
}

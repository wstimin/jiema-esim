import {$,icons,api,esc,notify,time} from './common.js'
icons()
let site=null,cdk=null,kind='2fa',jobId=null,jobToken='',busy=false
const STORE_KEY='mayu.tools.job'
const BASE32=/^[A-Z2-7]{16,64}$/i
const HINTS={
  '2fa':'每行一个账号：<code>邮箱----密码----接码地址</code><br>接码地址用于读取登录与重认证时发到该邮箱的 6 位验证码。账号必须尚未开启 2FA，成功后返回新的 TOTP 密钥。',
  change2fa:'每行一个账号：<code>邮箱----密码----旧2FA密钥----接码地址</code><br>先用旧密钥登录，再注册并激活新密钥，最后禁用旧因子。成功后返回新的 TOTP 密钥，旧密钥立即失效。',
  email:'每行一个账号：<code>旧邮箱----密码----2FA密钥----旧接码地址</code><br>2FA 密钥可留空（账号未开启 2FA 时）。单行提交时，新邮箱与新邮箱接码地址填在下方输入框；多行提交时，每行末尾追加 <code>----新邮箱----新邮箱接码地址</code>。'
}
function saveJob(){try{sessionStorage.setItem(STORE_KEY,JSON.stringify({jobId,token:jobToken}))}catch{}}
function clearJob(){try{sessionStorage.removeItem(STORE_KEY)}catch{}}

async function load(){
  site=await api('catalog')
  $('#brand').textContent=site.brand
  const buy=$('#buy')
  if(buy){buy.hidden=!site.buyUrl;if(site.buyUrl)buy.href=site.buyUrl}
  document.title=site.brand+' · 账号工具'
  const tools=site.tools||{}
  if(!tools.enabled){$('#closed').hidden=false;$('#app').hidden=true;return}
  $('#closed').hidden=true;$('#app').hidden=false
  $('#cdkBox').hidden=!tools.cdk
  $('#freeTip').hidden=!!tools.cdk
  showKind(kind)
  try{
    const saved=JSON.parse(sessionStorage.getItem(STORE_KEY)||'null')
    if(saved&&saved.jobId&&saved.token){jobId=saved.jobId;jobToken=saved.token;$('#progress').hidden=false;poll()}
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
    if(!newEmail||!newEmail.includes('@')||!newSms){invalid.push(idx+1);return}
    const key=email.toLowerCase()
    if(seen.has(key)){dupes.add(key);return}
    seen.add(key)
    accounts.push({email,password,secret,sms_url,new_email:newEmail,new_sms_url:newSms})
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
  }else{
    const r=parseEmail($('#accountsEmail').value)
    $('#statsEmail small').textContent='输入 '+r.count+' 条 · 重复 '+r.dupes+' 条 · 可提交 '+r.accounts.length+' 个账号'+(r.invalid.length?' · 第 '+r.invalid.slice(0,5).join('、')+' 行格式无效':'')
  }
}
for(const id of ['accounts2fa','accountsChange','accountsEmail','newEmail','newSms'])$('#'+id).oninput=updateStats

function reset(){
  cdk=null;jobId=null;jobToken='';clearJob()
  $('#wallet').innerHTML=''
  $('#progress').hidden=true
  $('#exportRow').hidden=true
  $('#accountList').innerHTML=''
  if($('#jobProgress'))$('#jobProgress').value=0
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

async function validate(){
  const code=$('#code').value.trim().replace(/[-\s]/g,'').toUpperCase()
  if(!code)return notify('请输入兑换码')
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
    notify('CDK 验证成功，可提交账号')
  }catch(e){notify(e.message||'验证失败')}
  finally{busy=false;$('#validate').disabled=false}
}
$('#validate').onclick=validate
$('#code').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();validate()}}

async function submit(){
  if(busy)return
  if(site.tools.cdk&&!cdk)return notify('请先验证兑换码')
  const parsed=kind==='2fa'?parse2fa($('#accounts2fa').value):kind==='change2fa'?parseChange2fa($('#accountsChange').value):parseEmail($('#accountsEmail').value)
  if(parsed.invalid.length)return notify('第 '+parsed.invalid.slice(0,5).join('、')+' 行格式无效，请检查后重试')
  if(!parsed.accounts.length)return notify('请填写账号')
  if(parsed.accounts.length>200)return notify('最多提交 200 个账号')
  busy=true;$('#submit').disabled=true
  try{
    const body={kind,accounts:parsed.accounts}
    if(site.tools.cdk)body.code=cdk.code
    const r=await api('tools/submit',body)
    jobId=r.job_id;jobToken=r.token||'';saveJob()
    $('#cntTotal').textContent=r.total
    $('#jobStatus').textContent='处理中';$('#jobStatus').className='tag running'
    $('#exportRow').hidden=true
    notify('已提交 '+r.total+' 个账号，开始处理')
    poll()
  }catch(e){notify(e.message||'提交失败')}
  finally{busy=false;$('#submit').disabled=false}
}
$('#submit').onclick=submit

let isPolling=false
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
    $('#jobStatus').textContent={pending:'待处理',running:'处理中',done:'已完成',failed:'失败',cancelled:'已取消'}[st]||st
    $('#jobStatus').className='tag '+(st==='done'?'done':st==='running'||st==='pending'?'running':'closed')
    const accounts=r.accounts||[]
    let sum=0
    $('#accountList').innerHTML=accounts.map(a=>{
      const pct=a.status==='done'?100:a.status==='failed'?100:a.status==='processing'?50:0
      sum+=pct
      const stLabel={pending:'待处理',processing:'处理中',done:'已完成',failed:'失败'}[a.status]||a.status
      const label=a.kind==='email'?'换绑邮箱':a.kind==='change2fa'?'更换 2FA':'开启 2FA'
      return `<article class="${a.status==='done'?'success':''}">
        <div class="row"><strong>${esc(a.email)}</strong><span class="tag ${a.status==='done'?'done':a.status==='failed'?'closed':'running'}">${stLabel}</span><small>${label}</small></div>
        ${a.new_email?`<div class="row value"><span>新邮箱</span><b>${esc(a.new_email)}</b></div>`:''}
        <div class="row"><progress value="${pct}" max="100"></progress><small>${pct}%</small></div>
        ${a.step&&a.status!=='done'&&a.status!=='failed'?`<div class="row value"><span>当前步骤</span><small>${esc(a.step)}</small></div>`:''}
        ${a.result?`<div class="row value"><span>结果</span><small>${esc(a.result)}</small></div>`:''}
      </article>`
    }).join('')
    $('#jobProgress').value=accounts.length?Math.round(sum/accounts.length):(st==='done'?100:0)
    if(st==='done'||st==='failed'||st==='cancelled'){
      $('#exportRow').hidden=false
      $('#export').onclick=()=>{
        const url='/api/tools/export?job_id='+jobId+'&token='+encodeURIComponent(jobToken)
        const a=document.createElement('a');a.href=url;a.download='tools-job-'+jobId+'.csv';a.click()
      }
      return
    }
  }catch(e){notify('进度查询失败：'+(e.message||''))}
  finally{isPolling=false}
  if(jobId&&st!=='done'&&st!=='failed'&&st!=='cancelled')setTimeout(poll,3000)
}
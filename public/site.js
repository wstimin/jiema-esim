import {$,icon,icons,api,esc,copy,labels,notify,time} from './common.js'
import {localPages} from './pager.js'
import {countryHtml,countrySearch} from './countries.js'
import {accountNotice,problemTitle,showRecords} from './manual-info.js'
import {applySite} from './site-frame.js'
icons()
let items=[],busy=false,selected=0,viewVersion=0
const pending=new Set()
async function loadSite(){
  try{applySite(await api('catalog'),'手动接码')}
  catch{notify('站点信息暂时不可用，请稍后刷新')}
}
loadSite()
$('#paste').onclick=async()=>{
  reset()
  const version=viewVersion
  try{
    const value=await navigator.clipboard.readText()
    if(version!==viewVersion)return
    $('#code').value=value.trim()
  }catch{
    if(version!==viewVersion)return
    notify('请在输入框中手动粘贴兑换码')
  }
  $('#code').focus()
}

const locked=r=>['waiting','buying'].includes(r.state)
const empty=$('#messages').innerHTML
const serviceOf=r=>r.services?.find(s=>s.code===r.service)
function reset(){
  viewVersion++
  for(const r of items){
    pending.delete(r)
    r.code=r.tail=r.phone=r.sms=r.project=r.region=''
    r.history=[]
  }
  items=[];selected=0;showRecords()
  $('#toast').hidden=true
  $('#toast').textContent=''
  $('#wallet').innerHTML=''
  $('#messages').innerHTML=empty
  $('#refresh').disabled=true
}
$('#code').oninput=reset
function clearView(){
  $('#code').value=''
  reset()
}
for(const button of document.querySelectorAll('[data-clear-view]')){
  button.onclick=()=>{
    clearView()
    notify('已清除本页信息。订单与账单未变动。')
  }
}
window.addEventListener('pagehide',clearView)
window.addEventListener('pageshow',event=>{if(event.persisted)clearView()})
function countdown(sec){
  return Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')
}
function clocks(){
  for(const node of document.querySelectorAll('[data-clock]')){
    const i=Number(node.dataset.clock),r=items[i]
    if(!r)continue
    const now=Date.now()+r.offset,sec=Math.ceil((r.expires-now)/1000)
    if(sec<=0){
      r.phone=r.sms=''
      if(r.state==='done'){
        r.state='expired'
        if(r===items[selected])showRecords(r)
      }
      renderMessages()
      return
    }
    node.textContent='号码有效期 '+countdown(sec)
    const switches=document.querySelectorAll('[data-switch="'+i+'"]')
    const cancels=document.querySelectorAll('[data-cancel="'+i+'"]')
    if(!switches.length&&!cancels.length)continue
    const busy=pending.has(r)
    // 拿到号就显示「取消并换号」；点后进入 10 秒缓冲（正在申请…），期间到码仍正常核销
    const left=r.switchAt?Math.max(0,Math.ceil((r.switchAt+10000-now)/1000)):0
    for(const sw of switches){
      if(r.switchAt){
        sw.hidden=false
        sw.textContent=left>0?'正在申请… '+left+'s':'正在申请…'
        sw.disabled=true
      }else{
        sw.hidden=false
        sw.textContent='取消并换号'
        sw.disabled=busy
      }
    }
    for(const cn of cancels){
      if(r.switchAt)cn.hidden=true
      else{cn.hidden=now<(r.cancelAt||0);cn.disabled=busy}
    }
  }
}
function renderMessages(){
  $('#refresh').disabled=!items.some(locked)
  $('#messages').innerHTML=items.map((r,i)=>{
    const status=r.problem?'状态未确认':r.pendingText||labels[r.state]||'验证中'
    const head=`<div class="row"><strong>${esc(r.project||r.name||'兑换码')}${r.tail?' · …'+esc(r.tail):''}</strong><small>${esc(status)}</small></div>`
    const line=(k,title)=>`<div class="row value"><span>${title}</span><b>${esc(r[k])}</b><button class="link" data-copy="${i}" data-k="${k}" aria-label="复制${title}">${icon('Copy')}</button></div>`
    const notice=accountNotice(r)
    let info=notice?.[1]||r.error||({fresh:'请确认项目后领取号码。',buying:'正在分配号码…',waiting:'正在核对最终状态，暂时冻结 1 次。',closed:'订单已取消。'})[r.state]||''
    if(!notice&&!r.error&&!r.locked&&!r.canUse&&r.name)info=r.used>=r.total?'次数已用完。':r.until&&r.until<=r.serverTime?'卡片已过期。':'当前通道暂停服务。'
    const switching=r.state==='waiting'&&r.switchAt
    const body=r.phone?`<p>${countryHtml(r.region)}</p>${switching?'<p class="await"><span></span>正在申请取消并换号…</p>':line('phone','手机号')}${r.sms?line('sms','验证码'):switching?'':'<p class="await"><span></span>等待短信 · 已冻结 1 次</p>'}
      <div class="row"><small data-clock="${i}"></small>${r.state==='waiting'?'<button class="link" data-switch="'+i+'">取消并换号</button><button class="link cancel" data-cancel="'+i+'" hidden>取消并退号</button>':''}</div>`:'<p>'+esc(info)+'</p>'
    return `<article class="${r.sms?'success':''}">${head}${body}${items.length>1?'<button class="link" data-select="'+i+'">查看此卡</button>':''}</article>`
  }).join('')||empty
  clocks()
}
function filter(list,term,extra=()=>''){
  return (list||[]).filter(x=>(x.name+' '+x.alias+' '+x.code+' '+extra(x.name)).toLowerCase().includes(term.toLowerCase().trim()))
}
function logo(name){
  const n=Array.from(name).reduce((a,c)=>a+c.codePointAt(0),0)
  return '<i class="monogram shade'+n%5+'">'+esc(Array.from(name)[0].toUpperCase())+'</i>'
}
function chooseProjects(r,reset=false){
  const box=$('#services')
  if(!box)return
  box.innerHTML=filter(r.services,$('#serviceSearch').value).map(s=>`<button type="button" data-project="${esc(s.code)}" aria-pressed="${s.code===r.service}">${s.icon?'<img class="monogram" alt="" src="'+esc(s.icon)+'">':logo(s.name)}<span>${esc(s.name)}<small>${s.category?esc(s.category)+' · ':''}库存 ${s.stock}</small></span>${s.code===r.service?icon('CircleCheck',16):''}</button>`).join('')||'<p>'+($('#serviceSearch').value?'暂无匹配项目':'当前没有符合此卡范围且有库存的上架项目')+'</p>'
  localPages(box,'[data-project]',{small:true,reset,remember:r.projectPage??={size:10,number:1}})
}
function chooseCountries(r,reset=false){
  if(!$('#countryList'))return
  $('#countryList').innerHTML=`<button data-region="" aria-pressed="${!r.country}">${icon('Globe2',16)} 自动分配</button>`+filter(r.countries,$('#regionSearch').value,countrySearch).map(c=>`<button data-region="${esc(c.code)}" aria-pressed="${r.country===c.code}">${countryHtml(c.name)} <small>库存 ${c.stock}</small></button>`).join('')
  localPages($('#countryList'),'[data-region]:not([data-region=""])',{small:true,reset,remember:r.countryPage??={size:10,number:1}})
}
const eligible=r=>r.canUse&&!pending.has(r)&&(!r.custom||serviceOf(r))&&!r.error
function wallet(){
  const r=items[selected]
  showRecords(r)
  if(!r)return
  const tabs=items.length>1?`<div class="cardTabs">${items.map((x,i)=>`<button data-select="${i}" aria-pressed="${i===selected}">…${esc(x.tail)} · ${x.problem?'待核对':x.locked?'冻结':(x.total-x.used)+' 次'}</button>`).join('')}</div>`:''
  const batch=items.filter(eligible)
  const batchButton=items.length>1?`<button class="outline wide" id="claimAll" ${batch.length?'':'disabled'}>批量领取已选项目（${batch.length} 张）</button>`:''
  if(!r.name){$('#wallet').innerHTML=tabs+(r.error?'':'<p>验证中…</p>')+batchButton;return}
  const left=r.total-r.used-Number(r.locked)
  const date=r.until?'到期 '+time(r.until):r.firstDays?'首次取号起 '+r.firstDays+' 天':'永久有效'
  const region=r.countries?.find(c=>c.code===r.country)?.name||'自动分配'
  $('#wallet').innerHTML=tabs+`<div class="pass">
    <div class="row"><strong>${esc(r.name)} · …${esc(r.tail)}</strong><button id="history" ${r.history?.length?'':'disabled'}>${icon('History',15)}记录</button></div>
    <div class="counters"><span>可用次数<b>${left}</b></span><span>已使用<b>${r.used}</b></span><span>冻结中<b>${Number(r.locked)}</b></span><span>总次数<b>${r.total}</b></span></div>
    <progress value="${left}" max="${r.total}"></progress><small>${date}</small></div>`+
    (r.canUse?(r.bound?`<div class="selection">已绑定上游：${esc(r.bound.project)} · ${countryHtml(r.bound.region)} · 成功后扣 1 次</div>`:r.custom?`<div class="row"><strong>选择项目</strong><button class="link" id="retryOptions">${icon('RefreshCw',14)}刷新项目</button></div>
      <input id="serviceSearch" type="search" placeholder="搜索项目名称或分类" aria-label="搜索项目"><div id="services"></div>
      ${r.manual&&r.service?' <strong>选择国家或地区</strong><input id="regionSearch" type="search" aria-label="搜索国家" placeholder="搜索国家或地区"><div id="countryList"></div>':''}
      <div class="selection">${esc(serviceOf(r)?.name||'待选项目')} · ${countryHtml(region)} · 成功后扣 1 次</div>`:
      `<p>固定项目 · ${countryHtml(r.region)}，成功后扣 1 次</p>`)+
      `<button id="take" class="primary wide" ${eligible(r)?'':'disabled'}>${icon('Smartphone')}${pending.has(r)?'正在处理…':'获取手机号码'}</button>`:
      '<p>'+(r.locked?(r.state==='buying'?'正在分配号码，请稍候…':'冻结期间无法重复领取，请在右侧「短信结果」查看手机号与验证码。'):r.used===r.total?'此卡已用完。':r.until&&r.until<=r.serverTime?'此卡已过期。':'通道已暂停。')+'</p>')+batchButton
  if(!r.canUse||!r.custom||r.bound)return
  $('#serviceSearch').value=r.filter||''
  $('#serviceSearch').oninput=ev=>{r.filter=ev.target.value;chooseProjects(r,true)}
  chooseProjects(r)
  if($('#regionSearch')){
    $('#regionSearch').value=r.regionFilter||''
    $('#regionSearch').oninput=ev=>{r.regionFilter=ev.target.value;chooseCountries(r,true)}
    chooseCountries(r)
  }
}
function select(i){
  selected=Number(i);wallet()
}
async function request(r,action){
  if(pending.has(r))return
  pending.add(r)
  const claim=action==='claim',cancel=action==='cancel',sw=action==='switch',inspect=['inspect','project'].includes(action)
  const before=r.state,previousProblem=r.problem,previousSwitch=r.switchAt
  if(claim||cancel||sw){r.pendingText=sw?'正在申请取消并换号':cancel?'确认退号中':'正在取号';renderMessages();wallet()}
  try{
    const data=await api('redeem',{code:r.code,inspect,claim,cancel,switch:sw,service:r.service,country:r.country,revision:r.revision})
    if(!items.includes(r))return
    if(inspect){r.services=[];r.countries=[];r.warning=''}
    Object.assign(r,data,{offset:data.serverTime-Date.now(),error:'',problem:'',project:data.project||''})
    if(inspect&&!serviceOf(r)){r.service='';r.country=''}
    if(r.country&&!r.countries?.some(c=>c.code===r.country))r.country=''
    if(cancel)notify(r.state==='done'?'短信已经到达，已核销 1 次':r.state==='refunded'?'退号成功，已恢复次数':'已提交，请等待确认')
    if(action==='poll'&&before==='waiting'&&r.state==='done')notify('已收到验证码，本次已使用 1 次')
    if(r.canUse&&(!inspect&&before!==r.state||cancel)){
      // 保留用户原来选的项目/国家，重新拉取库存；失效时才清空
      const opts=await api('redeem',{code:r.code,inspect:true,service:r.service||''})
      if(!items.includes(r))return
      Object.assign(r,opts,{offset:opts.serverTime-Date.now()})
      if(r.service&&!serviceOf(r)){r.service='';r.country=''}
      if(r.country&&!r.countries?.some(c=>c.code===r.country))r.country=''
    }
  }catch(err){
    if(!items.includes(r))return
    r.problem=problemTitle(err.status)
    if(!r.name)r.error=r.problem
    else{
      if(claim||cancel||sw){
        try{
          const latest=await api('redeem',{code:r.code,inspect:true,service:r.service})
          if(!items.includes(r))return
          Object.assign(r,latest,{offset:latest.serverTime-Date.now(),problem:'',project:latest.project||''})
          if(!serviceOf(r))r.service=''
          if(!r.countries?.some(c=>c.code===r.country))r.country=''
        }catch{
          if(claim){r.canUse=false;r.state='buying';r.locked=true}
        }
      }
    }
  }finally{
    pending.delete(r);r.pendingText=''
    if(items.includes(r)){
      renderMessages()
      if(action!=='poll'||before!==r.state)wallet()
      else if(r===items[selected]&&(previousProblem!==r.problem||previousSwitch!==r.switchAt))showRecords(r)
    }
  }
}
$('#wallet').onclick=ev=>{
  const b=ev.target.closest('button')
  if(!b)return
  const r=items[selected]
  if(b.dataset.select!=null)return select(b.dataset.select)
  if(b.dataset.copy!=null)return copy(items[+b.dataset.copy][b.dataset.k])
  if(b.dataset.switch!=null)return request(items[+b.dataset.switch],'switch')
  if(b.dataset.cancel!=null&&confirm('确定退掉这个号码？未收到短信且确认退款后自动恢复次数。'))return request(items[+b.dataset.cancel],'cancel')
  if(b.id==='history')return $('#records').focus()
  if(b.id==='claimAll'){
    const targets=items.filter(eligible)
    if(targets.length&&confirm('确定为已选项目的 '+targets.length+' 张卡各领取一个号码？'))targets.forEach(x=>request(x,'claim'))
    return
  }
  if(pending.has(r))return
  if(b.id==='take')return request(r,'claim')
  if(b.id==='retryOptions')return request(r,'inspect')
  if(b.dataset.project){
    r.service=b.dataset.project;r.country='';r.countries=[];r.countryPage=null;r.regionFilter=''
    wallet()
    if(r.manual)return request(r,'project')
  }
  if(b.dataset.region!=null){r.country=b.dataset.region;wallet()}
}
$('#messages').onclick=ev=>{
  const b=ev.target.closest('button')
  if(!b)return
  if(b.dataset.copy!=null)return copy(items[+b.dataset.copy][b.dataset.k])
  if(b.dataset.select!=null)return select(b.dataset.select)
  if(b.dataset.switch!=null)return request(items[+b.dataset.switch],'switch')
  if(b.dataset.cancel!=null&&confirm('确定退掉这个号码？未收到短信且确认退款后自动恢复次数。'))request(items[+b.dataset.cancel],'cancel')
}
async function query(validate){
  if(busy)return
  if(validate){
    const code=$('#code').value.trim().toUpperCase().replace(/[-\s]/g,'')
    if(!code)return notify('请输入兑换码')
    reset()
    items=[{code,tail:'',service:'',country:''}]
    $('#wallet').innerHTML='<p>正在验证兑换码…</p>'
  }
  busy=true;$('#go').disabled=true
  try{await Promise.all(items.filter(r=>validate||locked(r)).map(r=>request(r,validate?'inspect':'poll')))}
  finally{busy=false;$('#go').disabled=false;if(validate)wallet()}
}
$('#claim').onsubmit=e=>{e.preventDefault();query(true)}
$('#code').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('#claim').requestSubmit()}}
$('#refresh').onclick=()=>query(false)
$('#auto').onchange=()=>$('.bottom span').innerHTML=icon('Clock3',15)+($('#auto').checked?'每 3 秒自动查询':'已暂停页面刷新')
setInterval(()=>{if($('#auto').checked&&!$('#refresh').disabled)query(false)},3000)
setInterval(clocks,1000)

import {$,icon,icons,api,esc,copy,money,labels,notify,time} from './common.js'
import {localPages} from './pager.js'
import {countryHtml,countrySearch} from './countries.js'
icons()
let bulk=false,items=[],busy=false,site,selected=0
const pending=new Set()
async function load(){
  site=await api('catalog')
  $('#brand').textContent=site.brand
  const buy=$('#buy')
  if(buy){buy.hidden=!site.buyUrl;if(site.buyUrl)buy.href=site.buyUrl}
const toolsEntry=$('#toolsEntry')
if(toolsEntry&&site.tools?.enabled)toolsEntry.hidden=false
  const docNav=$('#apiDocNav')
  if(docNav)docNav.hidden=!site.apiDoc
  document.title=site.brand+' · 手动接码'
}
load().catch(()=>notify('暂时无法连接服务器'))
function mode(multi){
  bulk=multi
  for(const s of ['single','many'])$('#'+s).setAttribute('aria-pressed',multi===(s==='many'))
  const code=$('#code')
  code.rows=bulk?4:1;code.maxLength=bulk?810:80
  code.placeholder=bulk?'每行一个兑换码，最多 10 个':'请输入你的兑换码'
  if(!bulk)code.value=code.value.split('\n')[0]
  reset()
  $('#go span').textContent=bulk?'批量验证':'验证兑换码'
  code.focus()
}
$('#single').onclick=()=>mode(false)
$('#many').onclick=()=>mode(true)
$('#paste').onclick=async()=>{
  reset()
  try{$('#code').value=(await navigator.clipboard.readText()).trim()}
  catch{notify('请在输入框中手动粘贴兑换码')}
  $('#code').focus()
}

const locked=r=>['waiting','buying'].includes(r.state)
const empty=$('#messages').innerHTML
const serviceOf=r=>r.services?.find(s=>s.code===r.service)
function reset(){
  items=[];selected=0
  $('#wallet').innerHTML=''
  $('#messages').innerHTML=empty
  $('#refresh').disabled=true
}
$('#code').oninput=reset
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
      if(r.state==='done')r.state='expired'
      renderMessages()
      return
    }
    node.textContent='号码有效期 '+countdown(sec)
    const sw=$('[data-switch="'+i+'"]')
    if(!sw)continue
    const wt=$('[data-wait="'+i+'"]'),cn=$('[data-cancel="'+i+'"]'),busy=pending.has(r)
    // 每个新号到手后先倒计时 10 秒（不再显示上游可取消时间），倒计时结束才出现「取消并换号」
    const started=Number(r.history?.[0]?.started)||0
    const wait=started?Math.max(0,Math.ceil((started+10000-now)/1000)):0
    const left=r.switchAt?Math.max(0,Math.ceil((r.switchAt+10000-now)/1000)):0
    if(r.switchAt){
      if(wt)wt.hidden=true
      if(cn)cn.hidden=true
      sw.hidden=false
      sw.textContent=left>0?'正在申请… '+left+'s':'正在申请…'
      sw.disabled=true
    }else if(wait>0){
      if(wt){wt.hidden=false;wt.textContent=wait+'s 后可取消并换号'}
      sw.hidden=true
      if(cn)cn.hidden=true
    }else{
      if(wt)wt.hidden=true
      sw.hidden=false
      sw.textContent='取消并换号'
      sw.disabled=busy
      if(cn){cn.hidden=now<(r.cancelAt||0);cn.disabled=busy}
    }
  }
}
function renderMessages(){
  $('#refresh').disabled=!items.some(locked)
  $('#messages').innerHTML=items.map((r,i)=>{
    const status=r.error?'验证失败':r.pendingText||labels[r.state]||'验证中'
    const head=`<div class="row"><strong>${esc(r.project||r.name||'兑换码')} · ${esc(r.tail)}</strong><small>${esc(status)}</small></div>`
    const line=(k,title)=>`<div class="row value"><span>${title}</span><b>${esc(r[k])}</b><button class="link" data-copy="${i}" data-k="${k}" aria-label="复制${title}">${icon('Copy')}</button></div>`
    let info=r.error||({fresh:'请确认项目后领取号码。',review:'正在核对退款，冻结 1 次。请保留兑换码并联系商家。',expired:'号码有效期已结束。',buying:'正在分配号码…',refunded:'已确认退款，冻结次数已释放。',waiting:'正在核对最终状态，暂时冻结 1 次。',closed:'订单已取消。'})[r.state]||''
    if(!r.error&&!r.locked&&!r.canUse&&r.name)info=r.used>=r.total?'次数已用完。':r.until&&r.until<=r.serverTime?'卡片已过期。':'当前通道暂停服务。'
    const switching=r.state==='waiting'&&r.switchAt
    const body=r.phone?`<p>${countryHtml(r.region)}</p>${switching?'<p class="await"><span></span>正在申请取消并换号…</p>':line('phone','号码')}${r.sms?line('sms','短信'):switching?'':'<p class="await"><span></span>等待短信 · 已冻结 1 次</p>'}
      <div class="row"><small data-clock="${i}"></small>${r.state==='waiting'?'<small data-wait="'+i+'" hidden></small><button class="link" data-switch="'+i+'">取消并换号</button><button class="link cancel" data-cancel="'+i+'" hidden>取消并退号</button>':''}</div>`:'<p>'+esc(info)+'</p>'
    return `<article class="${r.sms?'success':''}">${head}${body}${items.length>1?'<button class="link" data-select="'+i+'">查看此卡</button>':''}</article>`
  }).join('')||empty
  clocks()
}
function history(r){
  modal('使用记录 · '+r.tail,'<p>最近 20 笔订单，历史记录不展示短信内容。</p>'+r.history.map(h=>`<article><div class="row"><strong>${esc(h.project)} · ${countryHtml(h.region)}</strong><small>${esc(labels[h.state])}</small></div><small>#${h.id} · ${time(h.started)}</small></article>`).join('')||'暂无记录')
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
  if(!r)return
  const tabs=items.length>1?`<div class="cardTabs">${items.map((x,i)=>`<button data-select="${i}" aria-pressed="${i===selected}">…${esc(x.tail)} · ${x.error?'无效':x.locked?'冻结':(x.total-x.used)+' 次'}</button>`).join('')}</div>`:''
  const batch=items.filter(eligible)
  const batchButton=items.length>1?`<button class="outline wide" id="claimAll" ${batch.length?'':'disabled'}>批量领取已选项目（${batch.length} 张）</button>`:''
  if(!r.name){$('#wallet').innerHTML=tabs+'<p>'+esc(r.error||'验证中…')+'</p>'+batchButton;return}
  const left=r.total-r.used-Number(r.locked)
  const date=r.until?'到期 '+time(r.until):r.firstDays?'首次取号起 '+r.firstDays+' 天':'永久有效'
  const region=r.countries?.find(c=>c.code===r.country)?.name||'自动分配'
  $('#wallet').innerHTML=tabs+`<div class="pass">
    <div class="row"><strong>${esc(r.name)} · ${esc(r.tail)}</strong><button id="history" ${r.history.length?'':'disabled'}>${icon('History',15)}记录</button></div>
    <div class="counters"><span>可用次数<b>${left}</b></span><span>已使用<b>${r.used}</b></span><span>冻结中<b>${Number(r.locked)}</b></span><span>总次数<b>${r.total}</b></span></div>
    <progress value="${left}" max="${r.total}"></progress><small>${date}</small></div>`+
    (r.canUse?(r.custom?`<div class="row"><strong>选择项目</strong><button class="link" id="retryOptions">${icon('RefreshCw',14)}刷新项目</button></div>
      <input id="serviceSearch" type="search" placeholder="搜索项目名称或分类" aria-label="搜索项目"><div id="services"></div>
      ${r.warning?'<p>'+esc(r.warning)+'</p>':''}
      ${r.manual&&r.service?' <strong>选择国家或地区</strong><input id="regionSearch" type="search" aria-label="搜索国家" placeholder="搜索国家或地区"><div id="countryList"></div>':''}
      <div class="selection">${esc(serviceOf(r)?.name||'待选项目')} · ${countryHtml(region)} · 成功后扣 1 次</div>`:
      `<p>固定项目 · ${countryHtml(r.region)}，成功后扣 1 次</p>`)+
      `<button id="take" class="primary wide" ${eligible(r)?'':'disabled'}>${icon('Smartphone')}${pending.has(r)?'正在处理…':'获取手机号码'}</button>`:
      '<p>'+(r.locked?(r.state==='buying'?'正在分配号码，请稍候…':'冻结期间无法重复领取，请查看短信接收区。'):r.used===r.total?'此卡已用完。':r.until&&r.until<=r.serverTime?'此卡已过期。':'通道已暂停。')+'</p>')+batchButton
  if(!r.canUse||!r.custom)return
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
  const before=r.state
  if(claim||cancel||sw){r.pendingText=sw?'正在申请取消并换号':cancel?'确认退号中':'正在取号';renderMessages();wallet()}
  try{
    const data=await api('redeem',{code:r.code,inspect,claim,cancel,switch:sw,service:r.service,country:r.country,revision:r.revision})
    if(!items.includes(r))return
    if(inspect){r.services=[];r.countries=[];r.warning=''}
    Object.assign(r,data,{offset:data.serverTime-Date.now(),error:''})
    if(inspect&&!serviceOf(r)){r.service='';r.country=''}
    if(r.country&&!r.countries?.some(c=>c.code===r.country))r.country=''
    if(cancel)notify(r.state==='done'?'短信已经到达，已核销 1 次':r.state==='refunded'?'退号成功，已恢复次数':'已提交，请等待确认')
    if(sw)notify('已申请取消并换号，10 秒内收到验证码仍会正常核销，旧号退款系统自动处理')
    if(action==='poll'&&before==='waiting'&&r.state==='done')notify('已收到验证码，本次已使用 1 次')
    if(r.canUse&&(!inspect&&before!==r.state||cancel)){
      r.service='';r.country='';r.filter=''
      const opts=await api('redeem',{code:r.code,inspect:true})
      Object.assign(r,opts,{offset:opts.serverTime-Date.now()})
    }
  }catch(err){
    if(!r.name)r.error=err.status?err.message:'网络异常，请用原码重新验证'
    else{
      notify(err.status?err.message:'连接中断，请用原码查询订单')
      if(claim||cancel||sw){
        try{
          const latest=await api('redeem',{code:r.code,inspect:true,service:r.service})
          Object.assign(r,latest,{offset:latest.serverTime-Date.now()})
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
    }
  }
}
$('#wallet').onclick=ev=>{
  const b=ev.target.closest('button')
  if(!b)return
  const r=items[selected]
  if(b.dataset.select!=null)return select(b.dataset.select)
  if(b.id==='history')return history(r)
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
    const codes=[...new Set($('#code').value.trim().split(/\r?\n/).map(s=>s.toUpperCase().replace(/[-\s]/g,'')).filter(Boolean))]
    if(!codes.length||codes.length>(bulk?10:1))return notify(bulk?'请输入 1 至 10 个兑换码':'请输入一个兑换码')
    selected=0;items=codes.map(code=>({code,tail:code.slice(-6),service:'',country:''}))
    $('#wallet').innerHTML='<p>正在验证兑换码…</p>'
  }
  busy=true;$('#go').disabled=true
  try{await Promise.all(items.filter(r=>validate||locked(r)).map(r=>request(r,validate?'inspect':'poll')))}
  finally{busy=false;$('#go').disabled=false;if(validate)wallet()}
}
$('#claim').onsubmit=e=>{e.preventDefault();query(true)}
$('#code').onkeydown=e=>{if(!bulk&&e.key==='Enter'&&!e.isComposing){e.preventDefault();$('#claim').requestSubmit()}}
$('#refresh').onclick=()=>query(false)
$('#auto').onchange=()=>$('.bottom span').innerHTML=icon('Clock3',15)+($('#auto').checked?'每 10 秒自动查询':'已暂停页面刷新')
setInterval(()=>{if($('#auto').checked&&!$('#refresh').disabled)query(false)},3000)
setInterval(clocks,1000)
function modal(title,html){
  $('#title').textContent=title
  $('#details').innerHTML='<div id="modalList">'+html+'</div>'
  localPages($('#modalList'),':scope > article',{small:true})
  $('dialog').showModal()
}
$('#close').onclick=()=>$('dialog').close()
const contact=()=>'<p>'+esc(site?.contact||'请联系提供兑换码的商家，咨询购买或售后事宜。')+'</p>'
$('#help').onclick=()=>modal('联系商家',contact())
$('#price').onclick=async()=>{
  try{await load()}catch{notify('价格更新失败')}
  modal('服务价格',(site?.products.map(g=>'<article><div class="row"><strong>'+esc(g.name)+' · '+countryHtml(g.region)+'</strong><b>'+money(g.price)+'</b></div><p>'+(g.synced?'参考库存 '+g.stock+' · '+time(g.synced):'库存以领取时为准')+'</p></article>').join('')||'<p>暂时没有上架的服务。</p>')+(site?.notice?'<p>'+esc(site.notice)+'</p>':'')+contact())
}

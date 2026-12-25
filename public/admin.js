import {$,api,esc as e,icon,icons,copy,notify,money,time,labels} from './common.js'
icons()
const pages={home:['LayoutDashboard','经营概览'],sources:['Cable','供应商'],goods:['Boxes','次数套餐'],finance:['ChartColumn','核销账本'],cards:['Ticket','发码与订单'],settings:['Settings2','站点设置'],updates:['RefreshCw','系统更新']}
let d,page,q='',editing,range={}
const post=(k,b={})=>api('admin/'+k,b)
const formData=f=>Object.fromEntries(new FormData(f))
const tag=(state,s)=>`<span class="tag ${state}">${s||labels[state]}</span>`
const status=v=>v?tag('done','已启用'):tag('closed','已停用')
const btn=(a,id,s)=>`<button type="button" class="link" data-action="${a}" data-id="${id}">${s}</button>`
const panel=(i,title,html)=>`<section class="panel"><h2><i>${icon(i,19)}</i>${title}</h2>${html}</section>`
const field=(name,label,placeholder='',value='',attr='')=>`<label>${label}<input required name="${name}" placeholder="${e(placeholder)}" value="${e(value)}" ${attr}></label>`
const select=(name,label,options)=>`<label>${label}<select required name="${name}">${options}</select></label>`
const option=(id,s)=>`<option value="${id}">${e(s)}</option>`
const table=(titles,rows)=>rows.length?`<div class="tablebox"><table><thead><tr>${titles.split('|').map(s=>'<th>'+s+'</th>').join('')}</tr></thead><tbody>${rows.map(row=>'<tr>'+row.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`:'<p>暂无记录</p>'
const submit=s=>`<button class="primary">${icon('Check',16)}${s}</button>`
const sourceName=id=>d.sources.find(s=>s.id===id)?.name
const usd=m=>'$'+m/1e6
const validity=p=>!p||p.validity==='forever'?'永久':(p.validity==='issue'?'发码':'首次取号')+'起 '+p.days+' 天'
function cardsTable(list){
  return table('卡号 / 尾号|套餐 / 通道|核销 / 总次|整卡售价|最近状态|生成时间 / 上游单号|操作与备注',list.map(r=>{
    const p=JSON.parse(r.plan)
    return ['#'+r.id+'<small>…'+e(r.tail)+'</small>',e(r.name)+'<small>'+e(r.provider)+'</small>',r.used+' / '+(p?.uses||1),money(r.price),tag(r.state),
      time(r.created)+'<small>'+e(r.ref)+'</small>',
      (r.state==='review'?btn('fresh',r.id,'已确认退款'):r.used<(p?.uses||1)&&!['waiting','buying','void'].includes(r.state)?btn('void',r.id,'作废'):'')+'<small>'+e(r.note)+'</small>']
  }))
}
function metrics(rows){
  const sum=k=>rows.reduce((s,r)=>s+r[k],0)
  return '<div class="stats">'+[['TicketCheck','成功核销',sum('count')+' 次'],['Wallet','核销收入',money(sum('sales'))],['BadgeDollarSign','采购成本',money(sum('spend'))],['ChartColumn','核销利润',money(sum('profit'))]].map(([i,k,v])=>`<div class="panel"><div class="row"><p>${k}</p>${icon(i,19)}</div><strong>${v}</strong></div>`).join('')+'</div>'
}
function daily(rows){
  return table('日期（北京时间）|成功次数|核销收入|采购成本|其他支出|核销利润',rows.map(x=>[x.day,x.count,money(x.sales),money(x.spend),money(x.expense),'<b>'+money(x.profit)+'</b>']))
}
function home(){
  return '<div class="row period"><strong>今日经营</strong><small>'+d.today+' · 北京时间</small></div>'+metrics(d.summary.slice(0,1))+
    panel('ChartColumn','近 7 天核销',daily(d.summary)+'<div class="tools"><a href="#finance" class="link">查看完整账本 '+icon('ArrowRight',15)+'</a></div>')+
    panel('Zap','快捷操作',`<div class="tasks">${['sources','goods','cards','settings'].map(k=>`<a href="#${k}">${icon(pages[k][0])}${pages[k][1]}${icon('ChevronRight',15)}</a>`).join('')}</div>`)+
    panel('History','最近发码',cardsTable(d.cards.slice(0,6)))
}
function finance(){
  return `<form id="range" class="tools period"><input aria-label="开始日期" type="date" required name="from" value="${d.from}">至<input aria-label="结束日期" type="date" required name="to" value="${d.to}"><button class="primary">查询</button>${btn('week',7,'近 7 天')}${btn('week',30,'近 30 天')}${btn('csv',0,'导出日报 CSV')}</form>`+
    metrics(d.summary)+panel('ChartColumn','每日利润',daily(d.summary)+'<p>收码成功才记账。利润 = 按次数分摊的整卡售价 − 实际采购成本 − 已录入支出。旧版历史按取号日估算。</p>')+
    panel('Layers3','项目与地区汇总',table('供应商|项目|地区|次数|收入|成本|毛利',d.breakdown.map(r=>[e(r.provider),e(r.project),e(r.region),r.count,money(r.sales),money(r.spend),money(r.sales-r.spend)])))+
    panel('Wallet','其他支出',`<form id="expense" class="tools period"><input type="date" required name="day" value="${d.today}" aria-label="日期"><input type="number" step=".01" min=".01" name="amount" required placeholder="支出金额（元）"><input required name="note" maxlength="80" placeholder="用途，如发卡手续费"><button class="outline">记录支出</button></form>`+
      table('日期|支出|用途',d.expenses.map(x=>[x.day,money(x.amount),e(x.note)])))
}
function saveText(filename,text){
  const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
  const a=document.createElement('a');a.href=url;a.download=filename;a.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
function sources(){
  const p=editing
  return panel('Server',p?'更新供应商密钥':'添加供应商',`<form id="source"><div class="fields">
    ${select('kind','接口类型',option('grizzly','GrizzlySMS · 灰熊')+option('compatible','SMS-Activate 兼容接口 · USD'))}
    ${field('name','通道名称','例如 灰熊主通道',p?.name||'GrizzlySMS','maxlength="40"')}
    ${field('url','接口地址','https://…/handler_api.php',p?.url||'https://api.grizzlysms.com/stubs/handler_api.php','type="url"')}
    ${field('secret','API 密钥','仅在服务端加密保存','','type="password" autocomplete="new-password" maxlength="512"')}
    </div><p>次数卡需支持美元计价、getServicesList、getCountries、getNumberV2、getBalance、getStatus、setStatus 和 getPrices。请先确认供应商允许转售。</p>
    <div class="tools">${submit(p?'更新密钥':'保存供应商')}${p?btn('reset',0,'取消编辑'):''}<a class="link" target="_blank" rel="noopener" href="https://grizzlysms.com/cn/docs">查看灰熊文档 ${icon('ArrowUpRight',15)}</a></div></form>`)+
    panel('Layers3','供应商列表',table('通道名称|接口类型|状态|操作',d.sources.map(s=>[e(s.name),{grizzly:'GrizzlySMS',compatible:'兼容接口'}[s.kind],status(s.enabled),btn('directory',s.id,'同步目录')+btn('balance',s.id,'测试余额')+(s.synced?'<small>'+time(s.synced)+'</small>':'')+(btn('edit',s.id,'换密钥')+btn('sources',s.id,s.enabled?'停用':'启用'))])))+
    '<p>停用供应商会暂停新领取，已有订单仍可查询。更换账号请新建通道。</p>'
}
function picker(kind,label){
  return `<div class="pick"><div class="row"><strong>${label}</strong><label class="tick"><input type="checkbox" name="${kind}" ${kind==='allCountries'?'checked':''}>全部${label}</label></div>
    <input type="search" id="${kind}Query" placeholder="搜索${label}名称或代码" autocomplete="off"><div id="${kind}List" class="pickList"></div>
    <div class="chips" id="${kind}Tags"></div></div>`
}
function goods(){
  const providers=d.sources.filter(s=>s.enabled).sort((a,b)=>b.id-a.id)
  if(!providers.length)return panel('Boxes','次数套餐','<p>请先添加并启用供应商，系统将自动同步可选项目和国家。</p><div class="tools"><a href="#sources" class="primary">配置供应商</a></div>')
  return panel('Boxes','已建套餐',table('套餐 / 渠道|次数|售价|单次上限|国家选择|有效期|操作',d.goods.map(g=>[
    e(g.name)+'<small>'+e(sourceName(g.pid))+'</small>',g.plan?.uses||1,money(g.price),
    (g.plan?.currency==='CNY'?'¥':'$')+(g.plan?.amount||g.cap)/1e6,
    g.plan?(g.plan.manual?'允许手选':'自动分配'):e(g.region),validity(g.plan),btn('goods',g.id,g.enabled?'下架':'上架')+
    (g.plan?btn('manual',g.id,g.plan.manual?'关闭手选':'开启手选'):btn('sync',g.id,'同步库存'))])))+
    panel('Plus','新建次数套餐',`<form id="plan">
    <div class="fields">${select('pid','供应商',providers.map(s=>option(s.id,s.name)).join(''))}${field('name','套餐名称','如 通用 10 次卡','','maxlength="40"')}</div>
    <div class="row catalogStatus"><small id="syncNote">正在同步…</small><button type="button" id="resync" class="link">${icon('RefreshCw',15)}刷新目录</button></div>
    <div class="fields">${picker('allServices','项目')}${picker('allCountries','国家')}</div>
    <div class="quoteBox"><div class="row"><strong id="quoteTitle">项目报价与库存</strong><button type="button" id="reprice" class="link">更新报价</button></div><div id="quotes">点击项目名称查看各地上游价格，勾选加入套餐。</div></div>
    <div class="fields">
    ${field('uses','每卡次数','',10,'type="number" min="1" max="10000"')}
    ${field('price','整卡售价（元）','例如 30','','type="number" min=".01" step=".01"')}
    ${select('currency','采购上限币种',option('USD','USD · 美元')+option('CNY','CNY · 人民币'))}
    ${field('cap','单次采购上限','例如 0.25','','type="number" min=".000001" step=".000001"')}
    ${select('validity','有效期',option('forever','永久有效')+option('issue','从发码时起')+option('first','从首次成功取号时起'))}
    ${field('days','有效天数','',30,'type="number" min="1" max="3650" disabled')}
    </div><label class="tick"><input type="checkbox" name="manual">允许客户手动选择国家（默认自动分配）</label>
    <p class="note" id="margin"></p>${submit('保存并上架')}</form>`)
}
function cards(){
  const list=d.goods.filter(g=>g.enabled&&d.sources.find(p=>p.id===g.pid).enabled)
  return (list.length?panel('Ticket','生成兑换码',`<form id="issue"><div class="fields">
    ${select('id','选择套餐',list.map(g=>option(g.id,g.name+' · '+g.region+' / '+sourceName(g.pid)+' / '+money(g.price))).join(''))}
    ${field('count','生成张数','',1,'type="number" min="1" max="100"')}
    ${field('sale','本批每张售价（元）','',list[0]?.price/100,'type="number" min=".01" step=".01"')}
    </div><p id="unit"></p><p>生成后请立即导出 TXT，导入发卡网。仅保留尾号用于对账。</p>${submit('生成兑换码')}</form>`):panel('Ticket','生成兑换码','<p>请先建立并上架次数套餐。</p><div class="tools"><a href="#goods" class="primary">设置套餐</a></div>'))+
    panel('ClipboardList','卡片管理',`<form id="search"><input name="q" placeholder="搜索兑换码尾号（后 6 位）" value="${e(q)}" maxlength="6"><button class="outline">搜索</button></form>`+cardsTable(d.cards))+
    panel('History','订单流水 · 最近 200 条',table('尾号 / 单号|项目 / 地区|通道|状态|核销收入|采购成本|时间',d.ledger.map(r=>[e(r.tail)+'<small>'+e(r.ref)+'</small>',e(r.project)+' · '+e(r.region),e(r.provider),tag(r.state),r.revenue==null?'—':money(r.revenue),r.cost==null?'—':usd(r.cost)+(r.spend!=null?' / '+money(r.spend):''),time(r.finished||r.started)])))
}
function settings(){
  return panel('Settings2','站点信息',`<form id="settings"><div class="fields">${field('brand','站点名称','',d.brand,'maxlength="16"')}${field('fx','美元折算汇率（人民币 / 美元）','',d.fx,'type="number" step="0.0001" min="0.0001"')}
    <label class="full">公开的联系与购买说明<textarea rows="4" name="contact" maxlength="160" placeholder="填写购买方式、客服联系方式和售后规则">${e(d.contact)}</textarea></label></div>
    <p>汇率用于次数卡后续新订单，不改变历史核销记录。管理密码通过服务器 .env 文件更改。</p>${submit('保存设置')}</form>`)
}
async function refresh(){
  page=location.hash.slice(1)
  if(!Object.hasOwn(pages,page))page='home'
  if(page!=='cards')q=''
  editing=null
  d=await post('overview',{q,...(page==='finance'?range:{})})
  $('#login').hidden=true;$('.shell').hidden=false
  $('#brand').textContent=d.brand
  $('#heading').textContent=pages[page][1]
  $('#nav').innerHTML=Object.entries(pages).map(([k,[i,s]])=>`<a class="${k===page?'sel':''}" href="#${k}">${icon(i)}${s}</a>`).join('')
  draw()
}
function draw(){
  $('#view').innerHTML=({home,sources,goods,finance,cards,settings,updates})[page]()
  if(page==='settings')drawEntrance()
  renderVersion()
  if(!inspected){inspected=true;inspectVersion(false)}
  const f=$('#source')
  if(f){
    const {kind,url}=f.elements
    kind.value=editing?.kind||'grizzly'
    kind.disabled=!!editing
    url.readOnly=!!editing||kind.value==='grizzly'
    kind.onchange=()=>{
      const fixed=kind.value==='grizzly'
      url.readOnly=fixed;url.value=fixed?'https://api.grizzlysms.com/stubs/handler_api.php':''
      f.elements.name.value=fixed?'GrizzlySMS':''
      f.elements.secret.value=''
    }
  }
  if($('#plan'))initPlan($('#plan'))
  if($('#issue')){
    const f=$('#issue'),sel=f.elements.namedItem('id'),sale=f.elements.sale
    const selected=()=>d.goods.find(g=>g.id===Number(sel.value))
    sale.oninput=()=>$('#unit').textContent='每次核销约 '+money(sale.value*100/(selected().plan?.uses||1))+' · 按实际发卡价填写'
    sel.onchange=()=>{sale.value=selected().price/100;sale.oninput()}
    sale.oninput()
  }
}
function safe(fn){
  return Promise.resolve().then(fn).catch(err=>{
    if(err.status===401){$('.shell').hidden=true;$('#login').hidden=false;$('#view').innerHTML='';d=null}
    if(err.message!=='请登录管理后台')notify(err.message)
  })
}
document.onsubmit=ev=>{
  ev.preventDefault()
  const f=ev.target,b=formData(f),button=ev.submitter||f.querySelector('button')
  if(button.disabled)return
  button.disabled=true
  safe(async()=>{
    if(f.getAttribute('id')==='auth'){await api('login',{...b,slug:location.pathname.slice(1)});f.reset()}
    else if(f.getAttribute('id')==='entrance'){
      const result=await post('entrance',b)
      if(result.slug===d.slug)return notify('入口地址未改变')
      location.replace('/'+result.slug+'#settings')
      return
    }
    else if(f.getAttribute('id')==='range')range=b
    else if(f.getAttribute('id')==='search')q=b.q
    else{
      if(f.getAttribute('id')==='source'&&editing)Object.assign(b,{id:editing.id,kind:editing.kind})
      if(f.id==='plan')Object.assign(b,f.selection())
      const res=await post(f.getAttribute('id'),b)
      if(f.id==='source')post('directory',{id:res.id}).catch(()=>notify('已保存，目录同步失败，请核查接口'))
      if(res.codes){$('#codes').value=res.codes.join('\n');$('dialog').showModal();q=''}
      else notify('保存成功')
    }
    await refresh()
  }).finally(()=>button.disabled=false)
}
$('#view').onclick=ev=>{
  const button=ev.target.closest('[data-action]')
  if(!button)return
  const {action,id}=button.dataset
  button.disabled=true
  safe(async()=>{
    if(action==='edit'||action==='reset'){editing=d.sources.find(p=>p.id===Number(id));draw();window.scrollTo(0,0);return}
    if(action==='directory'){const r=await post('directory',{id,force:true});notify('已同步 '+r.services.length+' 个项目、'+r.countries.length+' 个国家');return refresh()}
    if(action==='manual'){await post('manual',{id});return refresh()}
    if(action==='week'){range={from:new Date(Date.parse(d.today)-(Number(id)-1)*86400000).toISOString().slice(0,10),to:d.today};return refresh()}
    if(action==='csv')return saveText('核销日报-'+d.to+'.csv','\uFEFF日期,次数,收入,采购成本,支出,利润\r\n'+d.summary.map(x=>[x.day,x.count,...[x.sales,x.spend,x.expense,x.profit].map(v=>(v/100).toFixed(2))].join(',')).join('\r\n'))
    if(action==='balance'){const r=await post('balance',{id});notify('连接成功，余额 $'+r.balance);return}
    if(action==='sync'){const r=await post('sync',{id});notify('报价 '+usd(r.cost)+'，上游库存 '+r.stock)}
    else if(['goods','sources'].includes(action))await post('toggle',{type:action,id})
    else if(confirm(action==='fresh'?'已核实上游未扣费且无活动订单？恢复后可再次采购。':'确定作废此兑换码？此操作不能撤销。'))await post('resolve',{id,state:action,revision:d.cards.find(x=>x.id===+id)?.revision})
    else return
    await refresh()
  }).finally(()=>button.disabled=false)
}
$('#download').onclick=()=>saveText('CDK-'+Date.now()+'.txt',$('#codes').value.replaceAll('\n','\r\n'))
$('#copy').onclick=async()=>{try{await navigator.clipboard.writeText($('#codes').value);$('#copy').textContent='已复制'}catch{$('#codes').select();$('#copy').textContent='请手动复制'}}
$('#close').onclick=()=>$('dialog').close()
$('dialog').onclose=()=>{$('#codes').value='';$('#copy').textContent='复制全部'}
$('#out').onclick=()=>safe(async()=>{await api('logout',{});location.replace(location.pathname)})
window.onhashchange=$('#reload').onclick=()=>safe(refresh)
safe(refresh)
function drawEntrance(){
  $('#view').insertAdjacentHTML('beforeend',panel('LockKeyhole','管理登录入口',`
    <form id="entrance">
      <label>登录地址后缀<input name="slug" aria-label="登录地址后缀" required maxlength="48" pattern="[A-Za-z0-9_\\-]{3,48}" value="${e(d.slug)}"></label>
      <div class="note row"><strong id="newURL"></strong><button class="link" type="button" id="copyURL">${icon('Copy',16)}复制</button></div>
      <p>使用 3 至 48 位字母、数字、短横线或下划线。保存后自动跳转，旧入口失效。自定义地址不会显示在前台，请提前收藏。</p>
      ${submit('保存并跳转')}
    </form>`))
  const input=$('#entrance input')
  input.oninput=()=>{$('#newURL').textContent=location.origin+'/'+input.value}
  input.oninput()
  $('#copyURL').onclick=()=>copy($('#newURL').textContent)
}

let info={},inspected=false,checking=false,monitoring=false,checkError=''
function updates(){
  return panel('Download','版本管理',`
    <div class="versions">
      <div><p>当前版本</p><strong id="currentVersion">—</strong></div>
      <div><p>最新正式版</p><strong id="newVersion">—</strong></div>
    </div>
    <div class="note" role="status" id="releaseNote"></div>
    <div class="tools">
      <button class="outline" id="checkUpdate">${icon('RefreshCw',16)}检测新版本</button>
      <button class="primary" id="installUpdate" hidden>${icon('Download',16)}立即更新</button>
      <a class="link" href="https://github.com/wstimin/jiema-esim/releases" target="_blank" rel="noopener">版本记录 ${icon('ArrowUpRight',15)}</a>
    </div>`)+panel('ShieldCheck','更新说明',`
    <p>登录后台时自动检测正式版。点击「立即更新」后才会下载和安装。</p>
    <p>请等待所有接码订单结束。更新时将暂停新领取、备份数据库并重启应用，完成后本页自动刷新。</p>
    <p>版本来源为 GitHub 仓库 wstimin/jiema-esim。</p>`)
}
function renderVersion(){
  $('#nav a[href="#updates"]')?.classList.toggle('available',!!info.available)
  if(!$('#checkUpdate'))return
  $('#currentVersion').textContent=info.current?'v'+info.current:'—'
  $('#newVersion').textContent=info.latest?'v'+info.latest:'—'
  const note=info.available?'有新版本可用':'已是最新版本'
  const failure=info.job?.state==='failed'?'上次更新失败，'+info.job.message+'。':''
  $('#releaseNote').textContent=checking?'正在查询 GitHub Releases…':checkError||
    failure+(info.checked?note+'　·　检测时间 '+time(info.checked):'尚未检测')+
    (info.enabled===false?'。当前启动方式仅支持检测，请通过新版安装包启动。':'')
  $('#checkUpdate').disabled=checking
  $('#checkUpdate').onclick=()=>inspectVersion(true)
  $('#installUpdate').hidden=!info.available||!info.enabled||!!checkError
  $('#installUpdate').disabled=checking||monitoring
  $('#installUpdate').onclick=()=>watchUpdate(true)
}
async function inspectVersion(force){
  if(checking||monitoring)return
  checking=true
  checkError=''
  renderVersion()
  try{
    info=await post('version')
    if(info.job?.state==='running')return watchUpdate(false)
    info=await post('check',{force})
  }catch(err){checkError=err.message}
  finally{checking=false;renderVersion()}
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const dialog=$('#upgrade')
dialog.oncancel=ev=>{if(monitoring)ev.preventDefault()}
$('#dismiss').onclick=()=>dialog.close()
function progress(value,message){
  $('#upgrade progress').value=value
  $('#percent').textContent=value+'%'
  $('#phase').textContent=message
}
async function watchUpdate(start){
  if(monitoring)return
  monitoring=true
  $('#dismiss').hidden=true
  $('#hint').textContent='切换时服务会短暂重启，请保持本页打开。更新完成后自动刷新。'
  progress(0,'正在检查更新条件')
  dialog.showModal()
  try{
    const request={version:info.latest,sha:info.sha}
    const first=start?await post('update',request):info
    const expected=first.job.version
    let state=first,until=Date.now()+120000
    while(Date.now()<until){
      if(state?.job?.version===expected){
        const job=state.job
        if(job.state==='failed')throw Error(job.message)
        if(job.state==='done'&&state.current===expected){
          progress(100,'v'+expected+' 更新完成，正在刷新')
          await pause(900)
          location.reload()
          return
        }
        progress(job.percent,job.message)
      }
      await pause(650)
      try{state=await post('version')}
      catch(err){
        if(err.status===401){location.reload();return}
        state=null
        progress(Math.max(85,$('#upgrade progress').value),'等待服务重新连接')
      }
    }
    throw Error('暂时无法确认更新结果，请重新连接后台检查版本')
  }catch(err){
    monitoring=false
    $('#phase').textContent='更新未完成'
    $('#hint').textContent=err.message
    $('#dismiss').hidden=false
    renderVersion()
  }
}
function initPlan(f){
  const {pid,uses,price,cap,currency,validity,days,manual,allServices,allCountries}=f.elements
  let directory,preview,seq=0,priceSeq=0
  const chosen={services:new Set(),countries:new Set()}
  f.selection=()=>({
    services:[...chosen.services],countries:[...chosen.countries],
    manual:manual.checked,allServices:allServices.checked,allCountries:allCountries.checked
  })
  function estimate(){
    days.disabled=validity.value==='forever'
    const unit=Number(price.value)/Number(uses.value),cost=Number(cap.value)*(currency.value==='CNY'?1:d.fx)
    $('#margin').textContent=unit&&cost?'每次核销约 '+money(unit*100)+'　折算成本上限 '+money(cost*100)+'　预计最低毛利 '+money((unit-cost)*100):'按 1 美元 = '+d.fx+' 元折算，发卡时可另填整卡售价。'
  }
  f.oninput=estimate
  estimate()
  async function showPrices(service,force=false){
    if(!service)return
    const n=++priceSeq
    preview=service
    $('#quoteTitle').textContent=service.name+' · 采购价与库存'
    $('#quotes').textContent='正在查询上游…'
    try{
      const rows=await post('prices',{id:pid.value,service:service.code,force})
      if(!f.isConnected||n!==priceSeq)return
      const countries=new Map(directory.countries.map(x=>[x.code,x.name]))
      const list=rows.filter(x=>allCountries.checked||chosen.countries.has(x.country)).sort((a,b)=>a.cost-b.cost)
      $('#quotes').innerHTML=table('国家 / 地区|美元报价|折合人民币|余量',list.map(r=>[
        e(countries.get(r.country)||r.country),usd(r.cost),money(r.cost*d.fx/10000),r.stock
      ]))
    }catch(err){if(f.isConnected&&n===priceSeq)$('#quotes').textContent=err.message}
  }
  function pickerList(kind,box){
    const list=$('#'+box.name+'List'),query=$('#'+box.name+'Query'),tags=$('#'+box.name+'Tags')
    function draw(){
      const q=query.value.trim().toLowerCase(),set=chosen[kind]
      const matches=directory[kind].filter(x=>(x.name+' '+x.alias+' '+x.code).toLowerCase().includes(q))
      list.innerHTML=matches.map(x=>`<div class="row"><input type="checkbox" aria-label="选择${e(x.name)}" data-val="${e(x.code)}" ${set.has(x.code)?'checked':''}>
        <button type="button" data-val="${e(x.code)}">${e(x.name)} <small>${e(x.code)}</small></button></div>`).join('')||'<p>没有匹配项</p>'
      tags.innerHTML=box.checked?'<small>不限制范围</small>':directory[kind].filter(x=>set.has(x.code)).map(x=>`<button type="button" data-val="${e(x.code)}">${e(x.name)} ×</button>`).join('')||'<small>未选择</small>'
    }
    function update(code){
      const set=chosen[kind]
      box.checked=false
      if(set.has(code))set.delete(code)
      else set.add(code)
      draw()
      showPrices(kind==='services'?directory.services.find(x=>x.code===code):preview)
    }
    list.onclick=ev=>{
      const item=ev.target.closest('[data-val]')
      if(!item)return
      const code=item.dataset.val
      if(kind==='services'&&item.tagName==='BUTTON')showPrices(directory.services.find(x=>x.code===code))
      else update(code)
    }
    tags.onclick=ev=>{if(ev.target.dataset.val)update(ev.target.dataset.val)}
    box.onchange=()=>{if(box.checked)chosen[kind].clear();draw();showPrices(preview)}
    query.oninput=draw
    draw()
  }
  async function sync(force){
    const n=++seq
    priceSeq++;preview=null
    $('#quotes').textContent='勾选项目加入套餐，点击名称可单独查看报价。'
    $('#quoteTitle').textContent='项目报价与库存'
    $('#syncNote').textContent='正在同步项目与国家…'
    f.querySelector('.primary').disabled=true
    for(const node of f.querySelectorAll('.pickList,.chips'))node.innerHTML=''
    try{
      const data=await post('directory',{id:pid.value,force})
      if(!f.isConnected||n!==seq)return
      directory=data
      $('#syncNote').textContent=(data.stale?'同步失败，使用缓存 · ':'')+data.services.length+' 个项目 · '+data.countries.length+' 个国家 / 地区　'+time(data.synced)
      pickerList('services',allServices);pickerList('countries',allCountries)
      f.querySelector('.primary').disabled=false
    }catch(err){if(f.isConnected&&n===seq)$('#syncNote').textContent=err.message}
  }
  pid.onchange=()=>{
    chosen.services.clear();chosen.countries.clear()
    allServices.checked=false;allCountries.checked=true
    for(const x of f.querySelectorAll('input[type=search]'))x.value=''
    sync(false)
  }
  $('#resync').onclick=()=>sync(true)
  $('#reprice').onclick=()=>preview?showPrices(preview,true):notify('请先点击一个项目查看报价')
  sync(false)
}

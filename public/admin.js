import {$,api,esc as e,icon,icons,copy,notify,money,time,labels} from './common.js'
icons()
const pages={home:['LayoutDashboard','经营概览'],sources:['Cable','供应商'],goods:['Boxes','商品定价'],cards:['Ticket','发码与订单'],settings:['Settings2','站点设置'],updates:['RefreshCw','系统更新']}
let d,page,q='',editing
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
function orders(list){
  return table('编号 / 尾号|商品 / 通道|状态|售价|采购成本|预估毛利|生成时间 / 上游单号|操作 / 备注',list.map(r=>[
    '#'+r.id+'<small>…'+e(r.tail)+'</small>',e(r.name)+' · '+e(r.region)+'<small>'+e(r.provider)+'</small>',tag(r.state),money(r.price),r.cost==null?'—':usd(r.cost),
    r.state==='done'?money(r.price-Math.round(r.cost*r.fx/10000)):'—',
    time(r.created)+'<small>'+e(r.ref)+'</small>',
    (r.state==='fresh'?btn('void',r.id,'作废'):r.state==='review'?btn('fresh',r.id,'恢复兑换')+btn('void',r.id,'作废'):'')+'<small>'+e(r.note)+'</small>'
  ]))
}
function home(){
  const {sales,spend,count}=d.totals
  return '<div class="stats">'+[['TicketCheck','已接收订单',count+' 单'],['Wallet','订单标价合计',money(sales)],['ChartColumn','预估毛利',money(sales-spend)]].map(([i,k,v])=>`<div class="panel"><div class="row"><p>${k}</p>${icon(i,20)}</div><strong>${v}</strong></div>`).join('')+'</div>'+
    panel('Zap','开始营业',`<p class="note">先设置站点和汇率，再接入供应商、添加商品，收款后生成兑换码。可先用内置模拟通道试跑全流程。</p>
    <div class="tasks">${['settings','sources','goods','cards'].map(k=>`<a href="#${k}">${icon(pages[k][0])}${pages[k][1]}${icon('ChevronRight',15)}</a>`).join('')}</div>`)+
    panel('History','最近发码',orders(d.cards.slice(0,8)))+
    '<p>统计仅含正式通道已收码订单。毛利按商品汇率与上游返回成本计算，未扣除手续费、退款和税费。本站不核验实际收款。</p>'
}
function sources(){
  const p=editing
  return panel('Server',p?'更新供应商密钥':'添加供应商',`<form id="source"><div class="fields">
    ${select('kind','接口类型',option('grizzly','GrizzlySMS · 灰熊')+option('compatible','SMS-Activate 兼容接口 · USD'))}
    ${field('name','通道名称','例如 灰熊主通道',p?.name||'GrizzlySMS','maxlength="40"')}
    ${field('url','接口地址','https://…/handler_api.php',p?.url||'https://api.grizzlysms.com/stubs/handler_api.php','type="url"')}
    ${field('secret','API 密钥','仅在服务端加密保存','','type="password" autocomplete="new-password" maxlength="512"')}
    </div><p>兼容通道须支持美元计价、getNumberV2、getBalance、getStatus 和 getPrices。请先确认供应商允许转售。</p>
    <div class="tools">${submit(p?'更新密钥':'保存供应商')}${p?btn('reset',0,'取消编辑'):''}<a class="link" target="_blank" rel="noopener" href="https://grizzlysms.com/cn/docs">查看灰熊文档 ${icon('ArrowUpRight',15)}</a></div></form>`)+
    panel('Layers3','供应商列表',table('通道名称|接口类型|状态|操作',d.sources.map(s=>[e(s.name),{demo:'模拟',grizzly:'GrizzlySMS',compatible:'兼容接口'}[s.kind],status(s.enabled),btn('balance',s.id,'测试余额')+(s.id===1?'':btn('edit',s.id,'换密钥')+btn('sources',s.id,s.enabled?'停用':'启用'))])))+
    '<p>停用供应商会暂停新领取，已有订单仍可查询。更换账号请新建通道。</p>'
}
function goods(){
  const providers=d.sources.filter(s=>s.id!==1&&s.enabled)
  return panel('BadgeDollarSign','添加商品',providers.length?`<form id="goods"><div class="fields">
    ${select('pid','供应商',providers.map(s=>option(s.id,s.name)).join(''))}
    ${field('name','服务名称','前台显示的名称')}
    ${field('service','服务代码','以供应商文档为准')}
    ${field('country','国家代码','供应商数字代码，例如 12')}
    ${field('region','国家或地区名称','例如 美国')}
    ${field('cap','最高采购价（美元）','0.35','','type="number" min="0.000001" step="0.000001"')}
    ${field('markup','参考加价率（%）','',50,'type="number" min="0" step="0.1"')}
    ${field('price','实际售价（元）','可手动调整','','type="number" min="0.01" step="0.01"')}
    </div><div class="tools"><button class="outline" type="button" id="quote">查询上游报价</button><span id="quoteResult"></span></div>
    <p class="note" id="margin">当前汇率 1 USD = ${d.fx} 元。输入采购上限后自动建议售价。</p>${submit('保存并上架')}</form>`:'<p>请先添加并启用一个正式供应商。</p><div class="tools"><a class="outline" href="#sources">添加供应商</a></div>')+
    panel('Boxes','商品列表',table('商品 / 地区|供应商|服务 / 国家代码|成本上限|售价|参考库存|状态|操作',d.goods.map(g=>[e(g.name)+' · '+e(g.region),e(sourceName(g.pid)),e(g.service)+' / '+e(g.country),usd(g.cap),money(g.price),g.stock??'—',status(g.enabled),g.id===1?'仅测试':btn('sync',g.id,'同步库存')+btn('goods',g.id,g.enabled?'下架':'上架')])))+
    '<p>调价时请新增商品并下架旧商品，以保留历史售价、采购上限与汇率。下架后已发出的兑换码仍可领取。</p>'
}
function cards(){
  const list=d.goods.filter(g=>g.enabled&&d.sources.find(p=>p.id===g.pid).enabled)
  return panel('Ticket','生成兑换码',`<form id="issue"><div class="fields">
    ${select('id','选择商品',list.map(g=>option(g.id,(g.id===1?'【模拟】':'')+g.name+' · '+g.region+' / '+sourceName(g.pid)+' / '+money(g.price))).join(''))}
    ${field('count','生成数量','',1,'type="number" min="1" max="100"')}</div>
    <p>请在站外确认收款后发码。生成不采购，首次兑换时才会向上游取号。模拟码仅返回示例号码和短信。</p>${submit('生成兑换码')}</form>`)+
    panel('ClipboardList','发码与订单记录',`<form id="search"><input name="q" placeholder="搜索兑换码尾号（后 6 位）" value="${e(q)}" maxlength="6"><button class="outline">搜索</button></form>`+orders(d.cards))+
    '<p>显示最近 200 条匹配记录。待核对订单需先在供应商处核对扣费，切勿重复采购。</p>'
}
function settings(){
  return panel('Settings2','站点信息',`<form id="settings"><div class="fields">${field('brand','站点名称','',d.brand,'maxlength="16"')}${field('fx','美元折算汇率（人民币 / 美元）','',d.fx,'type="number" step="0.0001" min="0.0001"')}
    <label class="full">公开的联系与购买说明<textarea rows="4" name="contact" maxlength="160" placeholder="填写购买方式、客服联系方式和售后规则">${e(d.contact)}</textarea></label></div>
    <p>汇率由你维护，仅用于之后新建的商品。管理密码通过服务器 .env 文件更改。</p>${submit('保存设置')}</form>`)
}
async function refresh(){
  page=location.hash.slice(1)
  if(!Object.hasOwn(pages,page))page='home'
  if(page!=='cards')q=''
  editing=null
  d=await post('overview',{q})
  $('#login').hidden=true;$('.shell').hidden=false
  $('#brand').textContent=d.brand
  $('#heading').textContent=pages[page][1]
  $('#nav').innerHTML=Object.entries(pages).map(([k,[i,s]])=>`<a class="${k===page?'sel':''}" href="#${k}">${icon(i)}${s}</a>`).join('')
  draw()
}
function draw(){
  $('#view').innerHTML=({home,sources,goods,cards,settings,updates})[page]()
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
  const g=$('#goods')
  if(g){
    const {cap,markup,price}=g.elements
    g.oninput=ev=>{
      const cost=Number(cap.value)*d.fx
      if([cap,markup].includes(ev.target))price.value=cost?(Math.ceil(cost*(1+Number(markup.value)/100)*100)/100).toFixed(2):''
      $('#margin').textContent='成本上限 '+money(cost*100)+'　预计最低毛利 '+money((Number(price.value)-cost)*100)+'　汇率 '+d.fx
      $('#quoteResult').textContent=''
    }
    $('#quote').onclick=()=>safe(async()=>{
      const data=formData(g)
      const r=await post('quote',data)
      $('#quoteResult').textContent='当前报价 '+usd(r.cost)+'　库存 '+r.stock
    })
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
    else if(f.getAttribute('id')==='search')q=b.q
    else{
      if(f.getAttribute('id')==='source'&&editing)Object.assign(b,{id:editing.id,kind:editing.kind})
      const res=await post(f.getAttribute('id'),b)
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
    if(action==='balance'){const r=await post('balance',{id});notify('连接成功，余额 $'+r.balance);return}
    if(action==='sync'){const r=await post('sync',{id});notify('报价 '+usd(r.cost)+'，上游库存 '+r.stock)}
    else if(['goods','sources'].includes(action))await post('toggle',{type:action,id})
    else if(confirm(action==='fresh'?'已核实上游未扣费且无活动订单？恢复后可再次采购。':'确定作废此兑换码？此操作不能撤销。'))await post('resolve',{id,state:action})
    else return
    await refresh()
  }).finally(()=>button.disabled=false)
}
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

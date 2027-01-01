import {$,api,esc as e,icon,icons,copy,notify,money,time,labels,toolKindLabel,JOB_STATES,EXPORT_EXT} from './common.js'
import {pageBar,localPages} from './pager.js'
import {workbench} from './projects.js'
import {countryHtml,countryName,countrySearch} from './countries.js'
icons()
const pages={
 home:['LayoutDashboard','经营概览'],sources:['Cable','供应商管理'],projects:['Boxes','前台项目'],library:['Layers3','上游项目库'],countries:['Globe2','国家管理'],
 cards:['Ticket','CDK 管理'],goods:['Layers3','卡种管理'],orders:['ClipboardList','订单管理'],finance:['ChartColumn','财务统计'],auto:['Zap','自动接码任务'],tools:['ShieldCheck','账号工具'],
 api:['KeyRound','API 密钥'],phone:['Smartphone','手机验证记录'],settings:['Settings2','站点设置'],updates:['RefreshCw','系统更新']}
let d,page,range={},units=[],seq=0,workspace,phoneRows=[]
const selectedCards=new Set()
const selectedGoods=new Set()
const selectedOrders=new Set()
const selectedSources=new Set()
const pickSet=()=>page==='goods'?selectedGoods:page==='orders'?selectedOrders:page==='sources'?selectedSources:selectedCards
function syncPick(){
  const set=pickSet(),all=[...document.querySelectorAll('#view [data-pick]:not(:disabled)')]
  const n=document.querySelector('#pickCount');if(n)n.textContent='已选 '+set.size+' 项'
  const allBox=document.querySelector('#pickAll');if(allBox&&all.length)allBox.checked=all.length>0&&all.every(b=>b.checked);if(allBox)allBox.disabled=!all.length
}
const batchBar=(count,actions)=>'<div class="barline batch" id="batch"><label class="tick"><input type="checkbox" id="pickAll">全选本页</label><span id="pickCount">已选 '+count+' 项</span><div class="tools">'+actions+'</div></div>'
const pager={number:1,size:20,q:'',state:''}
const editorModal=$('#editorModal')
const post=(k,b={})=>api('admin/'+k,b)
const formData=f=>Object.fromEntries(new FormData(f))
const tag=(state,s)=>`<span class="tag ${state}">${s||labels[state]}</span>`
const status=v=>v?tag('done','已启用'):tag('closed','已停用')
const btn=(a,id,s)=>`<button type="button" class="link" data-action="${a}" data-id="${id}">${s}</button>`
const panel=(i,title,html)=>`<section class="panel"><h2><i>${icon(i,19)}</i>${title}</h2>${html}</section>`
const field=(name,label,placeholder='',value='',attr='')=>`<label>${label}<input required name="${name}" placeholder="${e(placeholder)}" value="${e(value)}" ${attr}></label>`
const select=(name,label,options)=>`<label>${label}<select required name="${name}">${options}</select></label>`
const option=(id,s)=>`<option value="${e(id)}">${e(s)}</option>`
const submit=s=>`<button class="primary">${icon('Check',16)}${s}</button>`
const sourceName=id=>d.sources.find(s=>s.id===id)?.name
const usd=m=>'$'+m/1e6
const validity=p=>!p||p.validity==='forever'?'永久':(p.validity==='issue'?'发码':'首次取号')+'起 '+p.days+' 天'
function table(titles,rows,empty='暂无记录'){
  const heads=titles.split('|')
  return rows.length?`<div class="tablebox"><table><thead><tr>${heads.map(s=>'<th>'+s+'</th>').join('')}</tr></thead>
    <tbody>${rows.map(row=>'<tr>'+row.map((v,i)=>'<td data-label="'+heads[i]+'"><div>'+v+'</div></td>').join('')+'</tr>').join('')}</tbody></table></div>`:
    `<div class="empty">${icon('Inbox',28)}<p>${empty}</p></div>`
}
const mainButton=(action,s)=>`<button class="primary" type="button" data-action="${action}">${icon('Plus',17)}${s}</button>`
const filters={on:'已启用',off:'已停用'}
const CARD_STATES={fresh:labels.fresh,buying:labels.buying,waiting:labels.waiting,done:labels.done,usedup:'已用完',expired:labels.expired,review:labels.review,void:labels.void,refunded:labels.refunded}
const cardTag=c=>{const k=c.view===undefined?c.state:c.view;return '<span class="tag '+k+'">'+(CARD_STATES[k]||labels[k]||k)+'</span>'}
const cardTotal=c=>c.total||JSON.parse(c.plan||'null')?.uses||1
function toolbar(hint,actions='',states=filters){
  return `<div class="barline"><form id="search"><label class="searchbox">${icon('Search',17)}<input type="search" name="q" aria-label="搜索" value="${e(pager.q)}" placeholder="${hint}" maxlength="80"></label>
    <select aria-label="筛选状态" name="state">${option('','全部状态')}${Object.entries(states).map(x=>option(...x)).join('')}</select><button class="outline">搜索</button></form>
    <div class="tools">${actions}</div></div>`
}
const start=()=>(pager.number-1)*pager.size
function pagination(total){
  return '<div class="row pager mainPager" data-total="'+total+'"></div>'
}
function directoryList(list,fields,headers,toRow,empty){
  const data=list.filter(r=>(!pager.state||!!r.enabled===(pager.state==='on'))&&fields(r).toLowerCase().includes(pager.q.toLowerCase()))
  pager.number=Math.min(pager.number,Math.max(1,Math.ceil(data.length/pager.size)))
  return table(headers,data.slice(start(),start()+pager.size).map(toRow),list.length?'没有匹配结果':empty)+pagination(data.length)
}
function block(body){return '<section class="panel list">'+body+'</section>'}
function cardsTable(list){
  const pick=page==='cards'
  return table((pick?'|':'')+'尾号|卡种|模式|已用 / 总次|售价|状态|操作',list.map(r=>{
    const cells=['<strong>…'+e(r.tail)+'</strong>',e(r.name)+(r.note?'<small>'+e(r.note)+'</small>':''),r.mode==='auto'?'自动':'手动',
      r.used+' / '+cardTotal(r),money(r.price),cardTag(r),btn('card',r.id,'详情')]
    if(pick)cells.unshift('<input type="checkbox" data-pick="'+r.id+'" aria-label="选择 CDK …'+e(r.tail)+'"'+(['buying','waiting','review'].includes(r.view)?' disabled':'')+'>')
    return cells
  }),'暂无卡密，可直接生成通用卡或指定项目卡')
}
function metrics(rows){
  const sum=k=>rows.reduce((s,r)=>s+r[k],0)
  return '<div class="stats">'+[['TicketCheck','核销次数',sum('count')+' 次'],['Wallet','核销收入',money(sum('sales'))],['BadgeDollarSign','采购成本',money(sum('spend'))],['ChartColumn','核销利润',money(sum('profit'))]].map(([i,k,v])=>`<div class="panel"><div class="row"><p>${k}</p>${icon(i,19)}</div><strong>${v}</strong></div>`).join('')+'</div>'
}
function daily(rows){
  return table('日期（北京时间）|核销次数|核销收入|采购成本|其他支出|核销利润',rows.map(x=>[x.day,x.count,money(x.sales),money(x.spend),money(x.expense),'<b>'+money(x.profit)+'</b>']))
}
function home(){
  return '<div class="row period"><strong>今日经营</strong><small>'+d.today+' · 北京时间</small></div>'+metrics(d.summary.slice(0,1))+
    panel('ChartColumn','近 7 天核销',daily(d.summary)+'<div class="tools"><a href="#finance" class="link">查看完整账本 '+icon('ArrowRight',15)+'</a></div>')+
    panel('Zap','快捷操作',`<div class="tasks">${['sources','projects','cards','orders'].map(k=>`<a href="#${k}">${icon(pages[k][0])}${pages[k][1]}${icon('ChevronRight',15)}</a>`).join('')}</div>`)+
    panel('History','最近发码',cardsTable(d.cards.slice(0,5)))
}
function finance(){
  return `<form id="range" class="tools period"><input aria-label="开始日期" type="date" required name="from" value="${d.from}">至<input aria-label="结束日期" type="date" required name="to" value="${d.to}"><button class="primary">查询</button>${btn('week',7,'近 7 天')}${btn('week',30,'近 30 天')}${btn('csv',0,'导出日报 CSV')}</form>`+
    metrics(d.summary)+panel('ChartColumn','每日利润',daily(d.summary)+'<p>手动取码成功、自动接码成功或已扣次的尝试都计入收入；自动接码失败但已产生的号码成本计入采购成本，退款确认后自动冲回。利润 = 按次数分摊的整卡售价 − 采购成本 − 已录入支出。旧版历史按取号日估算。</p>')+
    panel('Layers3','项目与地区汇总',table('供应商|项目|地区|次数|收入|成本|毛利',d.breakdown.map(r=>[e(r.provider),e(r.project),countryHtml(r.region),r.count,money(r.sales),money(r.spend),money(r.sales-r.spend)])))+
    panel('Wallet','其他支出',`<form id="expense" class="tools period"><input type="date" required name="day" value="${d.today}" aria-label="日期"><input type="number" step=".01" min=".01" name="amount" required placeholder="支出金额（元）"><input required name="note" maxlength="80" placeholder="用途，如发卡手续费"><button class="outline">记录支出</button></form>`+
      table('日期|支出|用途',d.expenses.map(x=>[x.day,money(x.amount),e(x.note)])))
}
function saveText(filename,text){
  const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
  const a=document.createElement('a');a.href=url;a.download=filename;a.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
function passwordSheet(){
  const passwordField=(key,title)=>`<div><label for="secret-${key}">${title}</label><div class="secretBox"><input id="secret-${key}" name="${key}" type="password" required ${key==='current'?'autocomplete="current-password"':'autocomplete="new-password" minlength="8" maxlength="128"'}>
    <button type="button" class="square" aria-label="显示${title}" aria-pressed="false" data-reveal="${title}">${icon('Eye',17)}</button></div></div>`
  openSheet('修改管理密码',`<form id="password">
    ${passwordField('current','当前密码')}
    ${passwordField('next','新密码')}
    ${passwordField('confirm','确认新密码')}
    <p class="note">使用 8 至 128 位新密码，首尾不能有空格。保存后所有设备都会退出，请用新密码重新登录。</p>
    ${submit('保存并重新登录')}</form>`)
  const form=$('#password')
  form.oninput=()=>{$('#error').hidden=true}
  for(const button of form.querySelectorAll('[data-reveal]'))button.onclick=()=>{
    const input=button.previousElementSibling,visible=input.type==='password'
    input.type=visible?'text':'password'
    button.setAttribute('aria-pressed',String(visible))
    button.setAttribute('aria-label',(visible?'隐藏':'显示')+button.dataset.reveal)
    button.innerHTML=icon(visible?'EyeOff':'Eye',17)
  }
  form.elements.current.focus()
}
function phones(){
  const label={waiting:'等待验证码',done:'验证成功',to_refund:'待退款',refunded:'已退款',review:'待核对',no_refund:'不可退'}
  const rows=phoneRows||[]
  return panel('Smartphone','手机号验证记录',(rows.length?table('号码|国家|供应商|状态|成本|可取消时间|原因|创建时间',rows.map(r=>[
    '<strong>'+e(r.phone||'')+'</strong>',e(r.country||''),e(r.provider||''),'<span class="tag">'+e(label[r.state]||r.state||'')+'</span>',
    r.cost==null?'—':usd(r.cost),r.cancel_at?time(r.cancel_at):'—',e(r.note||''),time(r.created)
  ])):'<div class="empty">暂无手机号验证记录</div>')+'<div class="tools">'+btn('phoneRetry',0,'重试待退款')+'</div>')
}
function proxyStatusHtml(nodes){
  return nodes.length?nodes.map(x=>'<div class="row"><small>'+e(x.url)+'</small><span class="tag '+(x.ok===true?'done':x.ok===false?'closed':'')+'">'+(x.ok===true?'可用'+(x.lastAt?' · '+time(x.lastAt):''):x.ok===false?'失败'+(x.fails?' ×'+x.fails:'')+(x.error?'：'+e(x.error):''):'未检测')+'</span></div>').join(''):''
}
function settings(){
  return `<section class="panel accessLine"><i>${icon('KeyRound',20)}</i><div><strong>管理密码</strong><p>修改后所有设备需要重新登录。</p></div>
    <button class="outline" data-action="passwordSheet">修改密码</button></section>`+panel('Settings2','站点信息',`<form id="settings-basic"><input type="hidden" name="section" value="basic"><div class="fields">${field('brand','站点名称','',d.brand,'maxlength="16"')}${field('fx','美元折算汇率（人民币 / 美元）','',d.fx,'type="number" step="0.0001" min="0.0001"')}
    <label>购买 CDK 链接（留空则前台不显示购买按钮）<input name="buy_url" maxlength="500" placeholder="https://example.com/buy" value="${e(d.buy_url||'')}"></label>
    <label class="full">联系商家（联系方式）<textarea rows="3" name="contact" maxlength="300" placeholder="前台点「联系商家」时显示，例如 微信：xxx / QQ：xxx / Telegram：@xxx / 邮箱：xxx">${e(d.contact||'')}</textarea></label>
    <label class="full">购买说明（服务价格弹窗显示，可留空）<textarea rows="3" name="notice" maxlength="300" placeholder="填写购买方式、发货和售后规则">${e(d.notice||'')}</textarea></label>
    <label class="tick full"><input type="checkbox" name="api_doc" ${d.api_doc?'checked':''}>启用「API 对接文档」页面（关闭后前台隐藏入口，访问 /api-doc 显示未开放）</label></div>
    <p>汇率用于次数卡后续新订单，不改变历史核销记录。</p>${submit('保存站点信息')}</form>`)
    +panel('Globe','自助接码代理 IP',`<form id="settings-proxy"><input type="hidden" name="section" value="proxy"><div class="fields">
    <label class="tick"><input type="checkbox" name="auto_proxy_enabled" ${d.auto_proxy_enabled?'checked':''}>开启代理（关闭则直连）</label>
    ${select('auto_proxy_type','IP 类型',`<option value="dynamic"${d.auto_proxy_type!=='static'?' selected':''}>动态 IP</option><option value="static"${d.auto_proxy_type==='static'?' selected':''}>静态 IP</option>`)}
    <label class="full">代理地址（每行一个节点，支持 http:// 或 socks5://；按账号固定分配，失败自动换下一个）<textarea rows="4" name="auto_proxy" placeholder="http://user:pass@ip:port&#10;socks5://user:pass@ip:port">${e(d.auto_proxy||'')}</textarea></label>
    </div>
    <p>仅用于自动接码/账号工具访问 OpenAI 时走代理，不影响供应商取号通道。多个节点时每个账号固定用一个（一号一 IP），节点连接或 TLS 握手失败会自动换下一个节点重试；连续失败 3 次的节点冷却 5 分钟。建议使用非香港的独享住宅或自建节点。</p>${submit('保存代理设置')}</form>`+
    '<div class="tools"><button type="button" class="outline" data-action="proxyCheck">检测代理节点</button></div><div id="proxyStatus">'+proxyStatusHtml(d.proxyNodes||[])+'</div>')
    +panel('Smartphone','GPT 手机号验证',`<form id="settings-phone"><input type="hidden" name="section" value="phone"><div class="fields">
    <label class="tick"><input type="checkbox" name="phone_verify" ${d.phone_verify?'checked':''}>开启手机号验证自动接码</label>
    ${select('phone_channel','手机验证通道',`<option value="code"${(d.phone_channel||'code')==='code'?' selected':''}>灰熊 / 兼容接口（按服务代码）</option><option value="haha_us"${d.phone_channel==='haha_us'?' selected':''}>haha · 美国实卡</option><option value="haha_intl"${d.phone_channel==='haha_intl'?' selected':''}>haha · 国际随机</option><option value="both"${d.phone_channel==='both'?' selected':''}>两者都用（按价格自动选）</option>`)}
    <label>服务代码（仅灰熊 / 兼容接口使用）<input name="phone_service" maxlength="24" placeholder="例如 dr（灰熊 OpenAI 项目代码）" value="${e(d.phone_service||'')}"></label>
    ${field('phone_wait','单号等待秒数','60',d.phone_wait??60,'type="number" min="10" max="600"')}
    ${field('phone_max','最多购买号码数','5',d.phone_max||5,'type="number" min="1" max="200"')}
    </div>
    <p>仅用于 GPT 自动接码的手机号验证；选 haha 渠道时无需服务代码，直接按 haha 各渠道报价取号（成本用 haha 通道的每次成本/分渠道成本）。采购价按各上游供应商自己的「自动接码」价格区间筛选（供应商管理里设置，留空不限）。同一国家内接不到码会按价格从低到高升档（不超过该上游的自动最高价），升到顶仍失败则换下一个国家从最便宜开始；被换下的号码会进入待退款记录自动退款。</p>${submit('保存手机验证设置')}</form>`)
    +panel('Zap','资源与并发',`<form id="settings-concurrency"><input type="hidden" name="section" value="concurrency"><div class="fields">
    ${field('auto_concurrency','自动接码并发数（资源数）','默认 3',d.auto_concurrency??3,'type="number" min="1" max="20"')}
    ${field('tools_concurrency','账号工具并发数（资源数）','默认 3',d.tools_concurrency??3,'type="number" min="1" max="20"')}
    </div>
    <p>资源数就是并发数：进行中 = 正在占名额处理的账号，空闲 = 资源数 − 进行中，排队 = 等待名额的账号。修改后下一次轮询生效，调小不打断正在跑的账号。开启代理池时，自动接码实际并发不超过节点数 × 2（每个账号固定一个节点）。</p>${submit('保存并发设置')}</form>`)
}


const unitKind=()=>['projects','library'].includes(page)?'services':'countries'
const getUnit=id=>units.find(x=>x.id===+id&&x.kind===unitKind())
function sources(){
  const active=d.sources.filter(x=>x.enabled).length
  return `<div class="route row"><i>${icon('Radio',21)}</i><div><strong>新订单分配</strong><p>${active} 个通道已启用 · 库存与全局价格区间始终生效</p></div>
  <div class="choice">${[['cost','最低价优先'],['priority','按优先级']].map(([k,v])=>`<button data-action="strategy" data-id="${k}" aria-pressed="${d.strategy===k}">${v}</button>`).join('')}</div></div>`+
  batchBar(selectedSources.size,
    '<button type="button" class="outline" data-action="batchSourcesUp">批量启用</button>'+
    '<button type="button" class="outline danger" data-action="batchSourcesDown">批量停用</button>')+
  block(toolbar('名称或域名',btn('syncAll',0,'同步全部目录')+mainButton('add','添加供应商'))+
    directoryList(d.sources,r=>r.name+' '+r.url,'|供应商|余额（美元）|优先级|目录同步|状态|操作',r=>[
      '<input type="checkbox" data-pick="'+r.id+'" aria-label="选择供应商 '+e(r.name)+'">',
      '<strong>'+e(r.name)+'</strong><small>'+(r.kind==='grizzly'?'GrizzlySMS':r.kind==='haha'?'haha 接码':'兼容接口')+'</small>',
      (r.balance==null?'—':'$'+r.balance)+btn('balance',r.id,'查询'),r.priority,r.synced?time(r.synced):'尚未同步',status(r.enabled),btn('edit',r.id,'管理')],'添加供应商后，系统将自动同步项目和国家'))
}
function directoryPage(){
  const kind=unitKind(),list=units.filter(u=>u.kind===kind)
  return block(toolbar('国家名称或代码',btn('syncAll',0,'同步全部目录'))+
    directoryList(list,r=>[r.name,countrySearch(r.name),r.alias,r.code,...r.links.map(x=>sourceName(x.pid))].join(' '),
      '国家 / 地区'+'|关联供应商|在用通道|状态|操作',r=>{
        const ids=[...new Set(r.links.map(x=>x.pid))]
        return ['<strong>'+countryHtml(r.name)+'</strong><small>'+e(r.code)+'</small>',e(ids.slice(0,2).map(sourceName).join('、')||'未关联')+(ids.length>2?' 等 '+ids.length+' 家':''),
          ids.filter(id=>d.sources.find(s=>s.id===id)?.enabled).length,status(r.enabled),
          btn('unit',r.id,'管理')]
      },'请先在供应商管理中添加通道并同步目录'))
}
const scopeLabel=g=>!g.plan?'旧版单次':g.plan.services.length?'指定项目':'通用'
// 采购价区间按上游（供应商）各自设置；这里汇总显示已启用上游的范围
const ceiling=g=>{
  const k=g.mode==='auto'?'price_auto':'price_manual'
  const on=(d.sources||[]).filter(s=>s.enabled)
  const lo=on.map(s=>Number(s[k+'_min'])||0).filter(x=>x>0)
  const hi=on.map(s=>Number(s[k+'_max'])||0).filter(x=>x>0)
  return (lo.length?'$'+Math.min(...lo):'$0')+' ~ '+(hi.length?'$'+Math.max(...hi):'不限')+'（各上游）'
}
function goods(){
  return batchBar(selectedGoods.size,
    '<button type="button" class="outline" data-action="batchGoodsUp">批量上架</button>'+
    '<button type="button" class="outline danger" data-action="batchGoodsDown">批量下架</button>'+
    '<button type="button" class="outline danger" data-action="batchDeleteGoods">批量删除卡种</button>')+
    block(toolbar('搜索卡种名称',mainButton('newPlan','新增卡种'))+
    directoryList(d.goods,r=>r.name,'|卡种|次数|售价|价格区间（按上游）|上架状态|操作',g=>[
    '<input type="checkbox" data-pick="'+g.id+'" aria-label="选择卡种 '+e(g.name)+'">',
    '<strong>'+e(g.name)+'</strong><small>'+scopeLabel(g)+'</small>',g.plan?.uses||1,money(g.price),ceiling(g),
    g.enabled?tag('done','已上架'):tag('closed','已下架'),btn('product',g.id,'详情')+(g.enabled?btn('issue',g.id,'发卡'):'')],'生成 CDK 时可直接创建卡种，之后可在这里重复发卡'))
}
function cards(){
  return batchBar(selectedCards.size,
    '<button type="button" class="outline" data-action="exportCards">导出当前筛选 CSV</button>'+
    '<button type="button" class="outline" data-action="exportCodes">导出明文 TXT</button>'+
    '<button type="button" class="outline" data-action="batchExtend">批量延期</button>'+
    '<button type="button" class="outline danger" data-action="batchDelete">批量删除</button>'+
    '<button type="button" class="outline danger" data-action="batchVoid">批量作废</button>')+
    block(toolbar('尾号、卡种或备注',btn('templates',0,'按卡种发卡')+mainButton('create','生成 CDK'),CARD_STATES)+cardsTable(d.cards)+pagination(d.cardCount))
}
function toolsAdmin(){
  const cards=d.toolsCards||[],jobs=d.toolsJobs||[]
  const stateTag=c=>c.state==='active'?'<span class="tag done">有效</span>':'<span class="tag closed">已作废</span>'
  const price=((d.tools_price||0)/100).toFixed(2)
  return panel('ShieldCheck','账号工具板块',`<form id="toolsSettings"><div class="fields">
    <label class="tick"><input type="checkbox" name="enabled" ${d.tools_enabled?'checked':''}>启用前台「账号工具」入口</label>
    <label class="tick"><input type="checkbox" name="cdk" ${d.tools_cdk?'checked':''}>启用 CDK 收费（关闭后免费用）</label>
    ${field('price','默认售价（元 / 张）','例如 9.9',price,'type="number" step="0.01" min="0"')}
    </div>
    <p>关闭入口后前台导航隐藏，直接访问 /tools 也会提示未开放。开启 CDK 收费后，用户必须输入本板块专用 CDK 才能提交，每成功处理 1 个账号扣 1 次，失败不扣次。</p>
    ${submit('保存账号工具设置')}</form>`)
    +panel('Ticket','生成账号工具 CDK',`<form id="toolsIssue"><div class="fields">
    ${field('name','卡种名称','账号工具卡','账号工具卡','maxlength="40"')}
    ${field('uses','每张次数','10',10,'type="number" min="1" max="10000"')}
    ${field('price','整卡售价（元）','',price,'type="number" step="0.01" min="0"')}
    ${field('count','生成数量','1',1,'type="number" min="1" max="100"')}
    </div>
    <p>生成的 CDK 以 TK- 开头，一行一张，仅显示一次，请及时导出并妥善保管。</p>
    ${submit('生成 CDK')}</form>`)
    +panel('ClipboardList','账号工具 CDK 记录',table('尾号|名称|已用 / 总次数|售价（元）|状态|创建时间|操作',cards.map(c=>[
      '…'+e(c.tail),e(c.name||''),c.used+' / '+c.total,money(c.price||0),stateTag(c),time(c.created),
      c.state==='active'?btn('toolsVoid',c.id,'作废'):'—'
    ]),'暂无账号工具 CDK'))
    +panel('ListOrdered','账号工具任务',table('任务|操作|CDK 尾号|状态|总数 / 成功 / 失败|创建时间|完成时间',jobs.map(j=>[
      '#'+j.id,toolKindLabel(j.kind),e(j.cdk_tail||'—'),
      tag(j.status==='done'?'done':j.status==='running'||j.status==='pending'?'waiting':'closed',JOB_STATES[j.status]||j.status),
      j.total+' / '+j.success+' / '+j.fail,time(j.created),j.finished?time(j.finished):'—'
    ]),'暂无账号工具任务'))
}
let autoExportFmt='txt'
const AUTO_EXPORT_EXT=EXPORT_EXT
const AUTO_EXPORT_OPTS=[['txt','TXT 文本'],['sub2api','sub2api 数据包'],['cpa','CLIProxyAPI 压缩包'],['cpa-text','CLIProxyAPI 文本'],['cockpit','cockpit-tools']]
function autoJobsPage(){
  const jobs=d.autoJobs||[]
  const fmtSelect='<select id="autoExportFmt" aria-label="导出格式">'+AUTO_EXPORT_OPTS.map(([k,v])=>'<option value="'+k+'"'+(k===autoExportFmt?' selected':'')+'>'+v+'</option>').join('')+'</select>'
  return block(toolbar('账号、CDK 尾号',fmtSelect,{})+table('任务|CDK 尾号|状态|总数 / 成功 / 失败|创建时间|完成时间|导出',jobs.map(j=>[
    '#'+j.id,e(j.cdk_tail||j.tail||'—'),tag(j.status==='done'?'done':j.status==='running'?'waiting':j.status==='cancelled'?'closed':'closed',JOB_STATES[j.status]||j.status),
    j.total+' / '+j.success+' / '+j.fail,time(j.created),j.finished?time(j.finished):'—',
    btn('autoExport',j.id,'下载')+btn('autoCopy',j.id,'复制')]),'暂无自动接码任务'))
}
function apiKeysPage(){
  const keys=d.apiKeys||[]
  const goodsOpts='<option value="">不绑定</option>'+d.goods.map(g=>option(g.id,g.name+(g.enabled?'':'（已下架）'))).join('')
  return panel('KeyRound','对外 API 密钥',`<form id="apiKey"><div class="fields">
    ${field('name','备注名称','例如 合作方 A，或 发卡网 X')}
    ${select('kind','类型',option('client','客户端 · 调用前台功能（请求带 CDK）')+option('reseller','发卡网 · 取卡（按卡种发卡）'))}
    <label>绑定卡种（仅发卡网密钥用）<select name="gid">${goodsOpts||'<option value="">暂无卡种</option>'}</select></label>
    <label>IP 白名单（可选，逗号分隔）<input name="ip_whitelist" maxlength="400" autocomplete="off" placeholder="留空不限制"></label>
    <label>有效天数（可选）<input name="expires_days" type="number" min="1" max="3650" placeholder="留空永久"></label>
    </div>
    <p>客户端密钥只当通行证：调用接口时在请求里带 CDK 的 code（任意自动接码 / 手动接码 / 账号工具 CDK 都行），照常扣这张 CDK 的次数。发卡网密钥绑定卡种，调用 /api/v1/reseller/cards 时按订单号发一张卡密（幂等）。密钥只显示一次。</p>
    ${submit('生成 API 密钥')}</form>`)
  +panel('List','已生成的密钥',table('名称|前缀|类型|绑定|状态|调用次数|最近调用|操作',keys.map(k=>[
    e(k.name),'<code>'+e(k.prefix)+'…</code>',k.kind==='reseller'?'发卡网':'客户端',
    k.kind==='reseller'?(e(k.gname||'')+' #'+(k.gid||'')):'按请求 CDK',
    k.status?tag('done','启用'):tag('closed','已停用'),
    k.calls||0,k.last_used?time(k.last_used):'—',
    btn('apiKeyToggle',k.id,k.status?'停用':'启用')+btn('apiKeyDelete',k.id,'删除')
  ]),'暂无 API 密钥'))
  +panel('BookOpen','前台 API 对接文档',`<form id="settings-apiDoc"><input type="hidden" name="section" value="apiDoc"><div class="fields"><label class="tick full"><input type="checkbox" name="api_doc" ${d.api_doc?'checked':''}>启用前台「API 对接文档」页面（/api-doc）</label></div>
    <p>关闭后前台导航隐藏「API 对接文档」入口，直接访问 /api-doc 会显示「API 对接文档未开放」。只含客户端公开接口，发卡网文档在下方仅后台可见。</p>${submit('保存文档开关')}</form>`)
  +panel('Cable','发卡网 API（商家自用，不在前台展示）',`<div class="apidoc">
    <p>发卡网在它的「自动发货 / API 对接」里填下面这个接口，按订单号来取卡。同一个订单号重复调用返回同一张卡（幂等）；优先发该卡种下未用的现卡，没有就按卡种即时生成一张。</p>
    <pre>POST /api/v1/reseller/cards
Authorization: Bearer myk_…
Content-Type: application/json

{"order_no":"发卡网订单号"}

→ {"ok":true,"data":{"code":"MY-…","tail":"…","order_no":"…","repeated":false}}</pre>
    <pre>GET /api/v1/reseller/stock
Authorization: Bearer myk_…

→ {"ok":true,"data":{"gid":1,"available":5}}</pre>
  </div>`)
}
function orders(){
  return batchBar(selectedOrders.size,
    '<button type="button" class="outline" data-action="exportOrdersSel">导出选中 CSV</button>'+
    '<button type="button" class="outline" data-action="exportOrdersAll">导出当前筛选 CSV</button>')+
    block(toolbar('尾号、上游单号、项目或供应商','',labels)+
    table('|订单 / 尾号|项目 / 地区|实际供应商|状态|时间|操作',d.ledger.map(r=>[
      '<input type="checkbox" data-pick="'+r.id+'" aria-label="选择订单 #'+r.id+'">',
      '#'+r.id+'<small>…'+e(r.tail)+'</small>',e(r.project)+'<small>'+countryHtml(r.region)+'</small>',e(r.provider),tag(r.state),time(r.finished||r.started),btn('order',r.id,'详情')]))+pagination(d.orderCount))
}
function openSheet(title,body){
  $('#sheetTitle').textContent=title
  const sheet=$('#sheet')
  sheet.innerHTML=body
  // Keep the action row in the native form while the fields scroll independently.
  const form=sheet.querySelector('form')
  if(form){
    const save=form.querySelector('button.primary')
    const footer=save.closest('.sheetActions')||document.createElement('div')
    footer.className='sheetActions'
    footer.remove()
    save.remove()
    const cancel=document.createElement('button')
    cancel.type='button'
    cancel.className='outline'
    cancel.textContent='取消'
    cancel.onclick=()=>$('#x').click()
    footer.append(cancel,save)
    const content=document.createElement('div')
    content.className='modalBody'
    form.replaceWith(...form.childNodes)
    content.append(...sheet.childNodes)
    form.append(content,footer)
    sheet.append(form)
  }
  for(const box of $('#sheet').querySelectorAll('.tablebox'))localPages(box,'tbody tr',{small:true})
  $('#error').hidden=true
  if(!editorModal.open)editorModal.showModal()
  sheet.scrollTop=0
  $('#x').focus()
}
const details=rows=>'<dl>'+rows.map(([k,v,format=e])=>'<div><dt>'+k+'</dt><dd>'+format(v??'—')+'</dd></div>').join('')+'</dl>'
function supplier(id){
  const p=d.sources.find(x=>x.id===+id),h=p?.haha||{}
  const costsText=Object.entries(h.costs||{}).map(([k,v])=>k+'='+v).join('\n')
  const cdksText=(h.cdks||[]).join('\n')
  openSheet(p?'管理供应商':'添加供应商',`<form id="source" data-id="${p?.id||''}">
    <div class="fields">${field('name','供应商名称','例如 灰熊主通道',p?.name||'GrizzlySMS','maxlength="40"')}
    ${field('priority','优先级（数字小的优先）','',p?.priority??100,'type="number" min="1" max="9999"')}
    ${select('kind','接口类型',option('grizzly','GrizzlySMS · 灰熊')+option('compatible','兼容接口 · USD')+option('haha','haha 接码 · 多渠道路由'))}
    <label>API 密钥<input type="password" name="secret" maxlength="512" autocomplete="new-password" placeholder="${p?'留空保留原密钥':'加密保存'}" ${p?'':'required'}></label>
    <label class="full">接口地址<input type="url" required name="url" value="${e(p?.url||'https://api.grizzlysms.com/stubs/handler_api.php')}"></label>
    <label>手动接码最低价（美元，留空不限）<input name="price_manual_min" inputmode="decimal" placeholder="留空不限" value="${e(p?.price_manual_min||'')}"></label>
    <label>手动接码最高价（美元，留空不限）<input name="price_manual_max" inputmode="decimal" placeholder="留空不限" value="${e(p?.price_manual_max||'')}"></label>
    <label>自动接码最低价（美元，留空不限）<input name="price_auto_min" inputmode="decimal" placeholder="留空不限" value="${e(p?.price_auto_min||'')}"></label>
    <label>自动接码最高价（美元，留空不限）<input name="price_auto_max" inputmode="decimal" placeholder="留空不限" value="${e(p?.price_auto_max||'')}"></label>
    <label class="hahaOnly" hidden>每次成本（美元）<input name="hahaCost" inputmode="decimal" placeholder="例如 0.10" value="${e(h.cost||'')}"></label>
    <label class="hahaOnly" hidden>低余额自动充值阈值（次数）<input type="number" name="hahaThreshold" min="0" max="100000" value="${e(String(h.threshold??20))}"></label>
    <label class="full hahaOnly" hidden>分渠道成本（可选，每行 渠道=美元）<textarea name="hahaCosts" rows="2" placeholder="us=0.35&#10;vip=0.5">${e(costsText)}</textarea></label>
    <label class="full hahaOnly" hidden>囤货 CDK（每行一张，haha 的 CDK，自动充值用）<textarea name="hahaCdks" rows="3" placeholder="粘贴 haha 的 CDK，每行一张">${e(cdksText)}</textarea></label></div>
    <p>同优先级下优先选择低价。价格区间只作用于这条上游：低于最低价或高于最高价的档位不采购，留空不限（haha 的成本按「每次成本/分渠道成本」比较）。更换平台或账号请添加新通道，已有订单始终由原通道处理。</p>
    ${submit(p?'保存更改':'保存并同步')}</form>`+
    (p?details([['上次目录同步',time(p.synced)],['上次查询余额',time(p.checked)],['余额',p.balance==null?'未查询':'$'+p.balance],
      ...(p.kind==='haha'?[['囤货 CDK',(h.cdks?.length||0)+' 张 · 阈值 '+(h.threshold??20)+' 次']]:[])])+
    '<div class="tools">'+btn('directory',id,'同步目录')+btn('balance',id,'查询余额')+btn('sources',id,p.enabled?'停用通道':'启用通道')+'</div>':''))
  const {kind,url}= $('#source').elements
  kind.value=p?.kind||'grizzly';kind.disabled=!!p
  const sync=()=>{for(const el of $('#source').querySelectorAll('.hahaOnly'))el.hidden=kind.value!=='haha'}
  url.readOnly=!!p||kind.value==='grizzly'
  sync()
  kind.onchange=()=>{
    url.readOnly=kind.value==='grizzly'
    url.value=url.readOnly?'https://api.grizzlysms.com/stubs/handler_api.php':kind.value==='haha'?'https://haha66.space/api/v1':''
    $('#source').elements.secret.value=''
    $('#source').elements.name.value=url.readOnly?'GrizzlySMS':kind.value==='haha'?'haha 接码':''
    sync()
  }
}
function unitDetails(id){
  const u=getUnit(id)
  openSheet('国家或地区',`<form id="rename" data-id="${id}">${field('name','前台显示名称','',countryName(u.name),'maxlength="100"')}
    <div class="tools">${submit('保存名称')}${btn('unitToggle',id,u.enabled?'停用':'启用')}</div></form>
    <h3>上游关联</h3><p>名称相同的条目自动合并。不同名称可手动改绑，修改会影响后续新订单。</p>
    ${table('供应商|上游名称 / 代码|操作',u.links.map((x,i)=>[e(sourceName(x.pid)),countryHtml(x.name)+'<small>'+e(x.local)+'</small>',btn('move',id+'-'+i,'改绑')]))}`)
}
function moveLink(id){
  const [unit,pos]=id.split('-'),u=getUnit(unit),x=u.links[pos]
  openSheet('改绑上游条目',details([['供应商',sourceName(x.pid)],['上游代码',x.local],['原关联',u.name,countryHtml]])+
    `<form id="move" data-id="${id}"><label>搜索目标名称<input type="search" id="findTarget"></label>
    ${select('target','目标条目','')}<p>仅将该供应商的这个代码移至目标条目。请确认两个条目的含义一致，原条目的专用卡不会自动增加新项目。</p>${submit('确认改绑')}</form>`)
  const search=$('#findTarget')
  search.oninput=()=>$('#move select').innerHTML='<option value="">请选择目标</option>'+units.filter(v=>v.kind===u.kind&&v.id!==u.id&&matches(v,search.value)).map(v=>option(v.id,countryName(v.name)+' · '+v.code)).join('')
  search.oninput()
}
async function quotes(id,raw=false){
  const u=raw?workspace.rawItem(id):getUnit(id)
  openSheet(u.name+' · 报价与库存','<div class="tools"><input id="priceQuery" type="search" placeholder="搜索国家或供应商">'+btn(raw?'rawQuote':'quotes',id,'刷新报价')+'</div><div id="quotes">正在获取报价…</div>')
  const target=$('#quotes'),query=$('#priceQuery')
  let rows
  if(raw){
    const names=new Map()
    for(const region of units.filter(x=>x.kind==='countries')){
      for(const x of region.links)if(x.pid===u.pid)names.set(x.local,region.name)
    }
    const provider=sourceName(u.pid)
    rows=(await post('prices',{id:u.pid,service:u.local,force:true}))
      .map(x=>({...x,country:names.get(x.country)||x.country,provider})).sort((a,b)=>a.cost-b.cost)
  }else rows=await post('quotes',{service:u.code,force:true})
  if(!target.isConnected)return
  query.oninput=()=>{
    target.innerHTML=table('国家 / 地区|供应商|采购价|库存',rows.filter(x=>(x.country+' '+countrySearch(x.country)+' '+x.provider).toLowerCase().includes(query.value.trim().toLowerCase())).map(x=>[countryHtml(x.country),e(x.provider),usd(x.cost)+'<small>'+money(x.cost*d.fx/10000)+'</small>',x.stock]))
    localPages(target,'tbody tr',{small:true,reset:true})
  }
  query.oninput()
}


const matches=(x,q)=>(x.name+' '+x.alias+' '+x.code+(x.kind==='countries'?' '+countrySearch(x.name):'')).toLowerCase().includes(q.trim().toLowerCase())
function picker(kind,label){
  return `<div class="pick" data-kind="${kind}">
    <label>${label}<input type="search" autocomplete="off" placeholder="搜索并勾选${label}" id="${kind}Query"></label>
    <div class="chips"></div><div class="options" hidden></div></div>`
}
function initPicker(node,initial=[]){
  const label=node.dataset.kind==='countries'?countryHtml:e
  const items=units.filter(x=>(x.enabled||initial.includes(x.code))&&x.kind===node.dataset.kind)
  const input=node.querySelector('input'),options=node.querySelector('.options'),chips=node.querySelector('.chips')
  const picked=new Set(initial)
  function render(reset=false){
    chips.innerHTML=items.filter(x=>picked.has(x.code)).map(x=>`<button type="button" data-remove="${e(x.code)}">${label(x.name)} ×</button>`).join('')
    options.innerHTML=items.filter(x=>matches(x,input.value)).map(x=>`<label><input type="checkbox" data-val="${e(x.code)}" ${picked.has(x.code)?'checked':''}>${label(x.name)} <small>${e(x.code)}</small></label>`).join('')||'<p>没有匹配条目，请先同步目录</p>'
    localPages(options,':scope > label',{small:true,reset})
  }
  input.onfocus=()=>{options.hidden=false;render()}
  input.oninput=()=>{options.hidden=false;render(true)}
  node.onfocusout=()=>{
    setTimeout(()=>{if(!node.contains(document.activeElement))options.hidden=true},200)
  }
  node.onkeydown=ev=>{
    if(ev.key==='Escape'&&!options.hidden){
      ev.preventDefault();input.focus();options.hidden=true
    }
  }
  node.onpointerdown=ev=>{if(ev.target===input&&options.hidden){options.hidden=false;render()}}
  options.onchange=ev=>{
    const x=ev.target
    if(x.checked)picked.add(x.dataset.val)
    else picked.delete(x.dataset.val)
    input.focus();render();node.dispatchEvent(new Event('selection'))
  }
  chips.onclick=ev=>{picked.delete(ev.target.dataset.remove);input.focus();render();node.dispatchEvent(new Event('selection'))}
  if(initial.length)render()
  return picked
}
document.addEventListener('click',ev=>{
  for(const pick of document.querySelectorAll('.pick'))if(!ev.composedPath().includes(pick))pick.querySelector('.options').hidden=true
})
// 卡种绑定上游选项：不绑定 / 各启用供应商（haha 可再选到具体渠道，如 美国实卡、国际随机）
function bindOptions(){
  const out=['<option value="">不绑定（通用：所有上游）</option>']
  for(const s of (d.sources||[]).filter(x=>x.enabled)){
    if(s.kind==='haha'){
      for(const u of (d.units||[]).filter(u=>u.kind==='countries')){
        const l=(u.links||[]).find(x=>x.pid===s.id&&String(x.local).startsWith('haha:'))
        if(l)out.push('<option value="'+s.id+':'+e(String(l.local).slice(5))+'">'+e(s.name)+' · '+e(u.name)+'</option>')
      }
      out.push('<option value="'+s.id+'">'+e(s.name)+'（全部渠道）</option>')
    }else out.push('<option value="'+s.id+'">'+e(s.name)+'</option>')
  }
  return out.join('')
}
function planForm(create){
  openSheet(create?'生成 CDK':'新增卡种',`<form id="${create?'createCards':'plan'}">
    <div class="fields">
      <label class="full">卡种名称<input name="name" required maxlength="40" placeholder="例如 通用 10 次卡"></label>
      ${field('uses','每卡次数','',10,'type="number" min="1" max="10000"')}
      ${field('price','整卡售价（元）','例如 30','','type="number" min=".01" step=".01"')}
      ${select('scope','适用范围',option('all','通用卡 · 全部上架项目')+option('some','专用卡 · 指定项目'))}
      ${select('mode','CDK 模式',option('manual','手动模式 · 用户自己取号查短信')+option('auto','自动模式 · 自动接码自动读码'))}
      <label>绑定上游（可选）<select name="bind">${bindOptions()}</select></label>
      ${create?field('count','生成张数','',1,'type="number" min="1" max="100"'):''}
    </div>
    <div id="specific" hidden>${picker('services','项目')}</div>
    <details><summary>有效期与国家设置</summary>
      <div class="fields">${select('validity','有效期',option('forever','永久有效')+option('issue','从发码起')+option('first','从首次成功取号起'))}
      ${field('days','有效天数','',30,'type="number" min="1" max="3650" disabled')}</div>
      <label class="tick"><input type="checkbox" name="manual">允许用户手动选择国家</label>
      ${picker('countries','国家或地区')}<p>未指定国家时允许全部已启用地区。</p>
    </details>
    <div class="note" id="margin"></div>
    <p>${create?'本次配置会保存为卡种，后续可直接追加发卡。':''}采购价按各上游供应商自己的价格区间筛选（供应商管理里设置：手动模式用手动区间，自动模式用自动区间，留空不限），只从有库存且未超限的通道取号。</p>
        ${submit(create?'生成 CDK':'保存并上架')}</form>`)
  const f=$('#sheet form'),{scope,days,validity,manual,uses,price,mode,bind}=f.elements
  const [projects,regions]=Array.from(f.querySelectorAll('.pick'),node=>initPicker(node))
  f.selection=()=>({manual:manual.checked,mode:mode.value,bind:bind?bind.value:'',services:[...projects],countries:[...regions],allServices:scope.value==='all',allCountries:!regions.size})
  f.oninput=()=>{
    $('#specific').hidden=scope.value==='all'
    days.disabled=validity.value==='forever'
    days.parentElement.hidden=days.disabled
    const revenue=Number(price.value)/Number(uses.value)||0
    const key=mode.value==='auto'?'price_auto':'price_manual'
    const vals=(d.sources||[]).filter(x=>x.enabled).map(x=>Number(x[key+'_max'])||0).filter(x=>x>0)
    const max=vals.length?Math.max(...vals):0
    const cost=max*d.fx
    $('#margin').textContent=revenue&&cost?'单次收入 '+money(revenue*100)+' · 各上游最高采购价 '+money(cost*100)+' · 预计最低毛利 '+money((revenue-cost)*100):'当前汇率 1 美元 ≈ '+d.fx+' 元'
  }
  f.oninput()
}
function issue(id){
  const list=d.goods.filter(g=>g.enabled&&(g.plan||d.sources.some(p=>p.enabled&&p.id===g.pid)))
  if(!list.length)return openSheet('按卡种发卡','<p>暂无可发卡的卡种，请先生成 CDK。</p>'+mainButton('create','生成 CDK'))
  openSheet('按卡种发卡',`<form id="issue">
    ${select('id','卡种',list.map(g=>option(g.id,g.name+' · '+countryName(g.region)+' / '+money(g.price))).join(''))}
    <div class="fields">${field('count','生成张数','',1,'type="number" min="1" max="100"')}
    ${field('sale','本批每张售价（元）','','','type="number" min=".01" step=".01"')}</div>
    <p id="unit"></p>${submit('生成 CDK')}</form>`)
  const f=$('#issue'),sel=f.elements.namedItem('id'),sale=f.elements.sale
  if(id)sel.value=id
  const selected=()=>list.find(g=>g.id===+sel.value)
  sale.oninput=()=>$('#unit').textContent='每次核销约 '+money(sale.value*100/(selected().plan?.uses||1))+' · 按实际发卡价填写'
  sel.onchange=()=>{sale.value=selected().price/100;sale.oninput()}
  sel.onchange()
}
function product(id){
  const g=d.goods.find(x=>x.id===+id),p=g.plan
  const names=k=>p[k].map(code=>units.find(u=>u.kind===k&&(g.pid?u.links.some(x=>x.pid===g.pid&&x.local===code):u.code===code))?.name||code).join('、')||'全部'
  openSheet(g.name,details([['类型',scopeLabel(g)],['每卡次数',p?.uses||1],['每张售价',money(g.price)],['价格区间（按上游）',ceiling(g)],
    ['有效期',validity(p)],['项目',p?names('services'):g.service],['国家',p?names('countries'):g.region,v=>v.split('、').map(countryHtml).join('、')],['手选国家',p?.manual?'允许':'关闭']])+
    '<p>下架后不可继续发卡，已发的卡仍可使用；已下架且名下没有 CDK 的卡种可以删除。</p><div class="tools">'+btn('goods',id,g.enabled?'下架':'上架')+
    (p?btn('manual',id,p.manual?'关闭手选':'开启手选'):btn('sync',id,'同步库存'))+(g.enabled?btn('issue',id,'继续发卡'):'')+
    (!g.enabled?btn('deleteGoods',id,'删除卡种'):'')+'</div>')
}
function cardDetail(id){
  const r=d.cards.find(x=>x.id===+id),p=JSON.parse(r.plan),total=cardTotal(r)
  const extendable=p&&p.validity!=='forever'&&!['void','buying','waiting','review'].includes(r.view)
  openSheet('CDK · …'+r.tail,details([['卡种',r.name],['模式',r.mode==='auto'?'自动接码':'手动接码'],['状态',cardTag(r)],['核销次数',r.used+' / '+total],
    ['整卡售价',money(r.price)],['生成时间',time(r.created)],['有效期',validity(p)+(r.extraDays?'（已延期 '+r.extraDays+' 天）':'')],
    ['到期时间',r.until?time(r.until):'永久'],['首次取号',time(r.firstAt)],['上游单号',r.ref],['记录状态',labels[r.state]||r.state],['备注',r.note]])+
    '<div class="tools">'+btn('cardCode',r.id,'查看 CDK')+btn('history',r.id,'查看订单')+(extendable?btn('extendCard',r.id,'延期'):'')+(r.state==='review'?btn('fresh',r.id,'已确认退款')+
    btn('void',r.id,'作废此卡'):r.used<total&&!['waiting','buying','void'].includes(r.state)?btn('void',r.id,'作废此卡'):'')+
    ((r.used===0||r.state==='void')&&r.state!=='buying'&&r.state!=='waiting'&&r.state!=='review'?btn('deleteCard',r.id,'删除此卡'):'')+'</div>')
}
function extendCard(id){
  const r=d.cards.find(x=>x.id===+id)
  openSheet('延期 · …'+r.tail,`<form id="extend"><input type="hidden" name="id" value="${r.id}">
    <p>当前到期时间：${r.until?time(r.until):'永久有效'}</p>
    <div class="fields">${field('days','延长天数','',7,'type="number" min="1" max="3650"')}</div>
    <p>延期只增加该卡的到期时间，不改变已用次数与售价。</p>${submit('确认延期')}</form>`)
}
function batchExtendSheet(){
  const ids=[...selectedCards]
  openSheet('批量延期（'+ids.length+' 张）',`<form id="extend"><input type="hidden" name="ids" value="${ids.join(',')}">
    <p>仅对设置了有效期的卡生效，永久有效或已作废的卡会被跳过。</p>
    <div class="fields">${field('days','每张延长天数','',7,'type="number" min="1" max="3650"')}</div>
    <p>延期只增加到期时间，不改变已用次数与售价。</p>${submit('确认延期')}</form>`)
}
function orderDetail(id){
  const r=d.ledger.find(x=>x.id===+id)
  openSheet('订单 #'+id,details([['CDK 尾号',r.tail],['状态',labels[r.state]],['项目',r.project],['地区',r.region,countryHtml],['供应商',r.provider],
    ['号码',r.phone],['上游单号',r.ref],['开始时间',time(r.started)],['结束时间',time(r.finished)],['上游报价',r.cost==null?null:usd(r.cost)],['汇率',r.fx],
    ['核销收入',r.revenue==null?null:money(r.revenue)],['采购成本',r.spend==null?null:money(r.spend)],['备注',r.note]])+
    btn('lookup',id,'查看关联卡片'))
}


const narrow=matchMedia('(max-width: 820px)')
function nav(expand){
  $('.shell').classList.toggle('compact',!expand)
  $('#menu').setAttribute('aria-expanded',String(expand))
  $('#shade').hidden=!narrow.matches||!expand
  $('#sidebar').inert=narrow.matches&&!expand
}
$('#menu').onclick=()=>nav($('.shell').classList.contains('compact'))
$('#shade').onclick=()=>nav(false)
narrow.onchange=()=>nav(!narrow.matches)
nav(!narrow.matches)
$('#nav').onclick=()=>{if(narrow.matches)nav(false)}
document.onkeydown=ev=>{if(ev.key==='Escape'&&narrow.matches)nav(false)}
function discard(){
  const f=$('#project')
  return !f?.dirty?.()||confirm('有尚未保存的项目修改，确定关闭吗？')
}
$('#x').onclick=()=>{if(discard())editorModal.close()}
editorModal.oncancel=ev=>{if(!discard())ev.preventDefault()}
editorModal.onclose=()=>{if(!editorModal.open){$('#sheet').innerHTML=''}}
let jump
async function refresh(){
  const n=++seq,hash=location.hash.slice(1)
  const next=Object.hasOwn(pages,hash)?hash:'home'
  if(page!==next){
    if(editorModal.open&&!discard()){history.replaceState(null,'','#'+page);return}
    Object.assign(pager,{q:jump||'',state:'',number:1,pid:''})
    jump=null
    editorModal.close()
    window.scrollTo(0,0)
  }
  const filters=['cards','orders'].includes(next)?{...pager,page:pager.number}:next==='finance'?range:next==='auto'?{q:pager.q}:{}
  const [data,list,library,phoneList,autoJobs]=await Promise.all([post('overview',{...filters,view:next}),
    ['projects','library','countries','goods','cards'].includes(next)?post('units'):[],
    next==='library'?post('library',{...pager,page:pager.number}):null,
    next==='phone'?post('phones'):null,
    next==='auto'?post('autoJobs',{q:pager.q}):null])
  if(n!==seq)return
  page=next;d=data;units=list;phoneRows=phoneList||[];d.autoJobs=autoJobs?.jobs||[]
  workspace=workbench({sources:d.sources,units,library,pager,option,post,btn,mainButton,toolbar,block,table,directoryList,pagination,openSheet,picker,initPicker})
  $('#login').hidden=true;$('.shell').hidden=false
  $('#brand').textContent=d.brand
  $('#heading').textContent=pages[page][1]
  $('#nav').innerHTML=Object.entries(pages).map(([k,[i,s]])=>`<a title="${s}" aria-label="${s}" ${k===page?'aria-current="page"':''} href="#${k}">${icon(i)}<span>${s}</span></a>`).join('')
  $('#view').dataset.page=page
  $('#view').innerHTML=({home,sources,projects:workspace.storefront,library:workspace.upstream,countries:directoryPage,goods,finance,cards,orders,auto:autoJobsPage,tools:toolsAdmin,api:apiKeysPage,phone:phones,settings,updates})[page]()
  const main=$('.mainPager')
  if(main){
    const total=Number(main.dataset.total),last=Math.max(1,Math.ceil(total/pager.size))
    if(pager.number>last){pager.number=last;return refresh()}
    pageBar(main,total,pager,()=>{window.scrollTo(0,0);safe(refresh)},{main:true})
  }
  if(page==='finance')for(const box of document.querySelectorAll('#view .panel .tablebox'))localPages(box,'tbody tr',{always:true})
  if(['cards','goods','orders','sources'].includes(page)){const set=pickSet();for(const b of document.querySelectorAll('#view [data-pick]:not(:disabled)'))b.checked=set.has(Number(b.dataset.pick));syncPick()}
  if($('#search'))$('#search select[name=state]').value=pager.state
  if($('#search [name=pid]'))$('#search [name=pid]').value=pager.pid
  if(page==='settings')drawEntrance()
  renderVersion()
  if(!inspected){inspected=true;inspectVersion(false)}
}
function safe(fn){
  return Promise.resolve().then(fn).catch(err=>{
    if(err.status===401){editorModal.close();$('#export').close();$('.shell').hidden=true;$('#login').hidden=false;$('#view').innerHTML='';d=null}
    else if($('.shell').hidden&&$('#login').hidden){
      // 首屏加载失败（如 503 启动中 / 网关 502 / 断网）：显示提示与重试按钮，不留白屏
      $('#login').hidden=false
      const auth=$('#auth')
      let tip=$('#bootError')
      if(!tip){tip=document.createElement('p');tip.id='bootError';auth.appendChild(tip)}
      tip.textContent='加载失败：'+(err.message||'网络异常')+'，请稍后刷新重试'
    }
    if(editorModal.open){$('#error').textContent=err.message;$('#error').hidden=false;$('#error').scrollIntoView({block:'nearest'})}
    else if(err.message!=='请登录管理后台')notify(err.message)
  })
}
async function syncAll(){
  const active=d.sources.filter(p=>p.enabled)
  if(!active.length)return notify('请先添加并启用供应商')
  let count=0
  for(let i=0;i<active.length;i+=4){
    const results=await Promise.allSettled(active.slice(i,i+4).map(p=>post('directory',{id:p.id,force:true})))
    count+=results.filter(x=>x.status==='fulfilled').length
  }
  notify('已同步 '+count+' / '+active.length+' 个通道')
  await refresh()
}
document.onchange=ev=>{
  if(ev.target.id==='autoExportFmt')autoExportFmt=ev.target.value
  if(ev.target.matches('#search select'))ev.target.form.requestSubmit()
  if(ev.target.matches('[data-pick]')){
    const set=pickSet(),cid=Number(ev.target.dataset.pick)
    if(ev.target.checked)set.add(cid);else set.delete(cid)
    syncPick()
  }
  if(ev.target.id==='pickAll'){
    const set=pickSet()
    for(const b of document.querySelectorAll('#view [data-pick]:not(:disabled)')){
      b.checked=ev.target.checked
      if(b.checked)set.add(Number(b.dataset.pick));else set.delete(Number(b.dataset.pick))
    }
    syncPick()
  }
}
document.onsubmit=ev=>{
  ev.preventDefault()
  const f=ev.target,b=formData(f),button=ev.submitter||f.querySelector('button.primary')
  const id=f.getAttribute('id')
  if(button?.disabled)return
  if(button)button.disabled=true
  $('#error').hidden=true
  if(id==='extend')return safe(async()=>{
    const days=Number(b.days)
    const ids=b.ids?String(b.ids).split(',').map(Number).filter(Boolean):[Number(b.id)]
    let done=0
    for(const cid of ids){try{await post('extend',{id:cid,days});done++}catch(e){}}
    notify('已为 '+done+' / '+ids.length+' 张 CDK 延期 '+days+' 天')
    if(b.ids)selectedCards.clear()
    editorModal.close()
    await refresh()
  }).finally(()=>{if(button)button.disabled=false})
  safe(async()=>{
    if(id==='auth'){await api('login',{...b,slug:location.pathname.slice(1)});f.reset()}
    else if(id==='password'){
      if(b.next!==b.confirm)throw Error('两次输入的新密码不一致')
      if(b.next===b.current)throw Error('新密码不能与当前密码相同')
      await post('password',b)
      f.reset()
      editorModal.close()
      try{sessionStorage.setItem('passwordChanged','yes')}catch{}
      location.reload()
      return
    }
    else if(id==='entrance'){
      const result=await post('entrance',b)
      if(result.slug===d.slug)return notify('入口地址未改变')
      location.replace('/'+result.slug+'#settings')
      return
    }else if(id==='range')range=b
    else if(id==='apiKey'){
      const res=await post('apiKey',b)
      openSheet('API 密钥已生成',`<p>密钥只显示这一次，请立即复制保存。调用时放到请求头：<code>Authorization: Bearer &lt;key&gt;</code></p><div class="codeBig">${e(res.key)}</div><div class="tools"><button class="outline" type="button" id="copyKey">${icon('Copy',16)}复制</button></div>`)
      $('#copyKey').onclick=()=>copy(res.key)
      await refresh()
      return
    }
    else if(id==='search')Object.assign(pager,{q:b.q.trim(),state:b.state,number:1,pid:b.pid||''})
    else{
      let action=id
      if(id.startsWith('settings-'))action='settings'
      if(id==='source'&&f.dataset.id)Object.assign(b,{id:f.dataset.id,kind:f.elements.kind.value})
      if(id==='source'&&b.kind==='haha'){
        const costs={}
        for(const line of String(b.hahaCosts||'').split(/\r?\n/)){
          const m=/^\s*([^=\s]+)\s*=\s*(\S+)\s*$/.exec(line)
          if(m)costs[m[1]]=m[2]
        }
        b.secret=JSON.stringify({key:b.secret||'',cost:String(b.hahaCost||'').trim(),costs,threshold:Number(b.hahaThreshold)||0,
          cdks:String(b.hahaCdks||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)})
      }
      if(id==='plan'||id==='createCards')Object.assign(b,f.selection())
      if(id==='rename'||id==='move'){
        action='unit'
        const [key,pos]=f.dataset.id.split('-')
        Object.assign(b,{id:key,action:id})
        if(id==='move'){
          const x=getUnit(key).links[pos]
          Object.assign(b,{pid:x.pid,local:x.local})
        }
      }
      const res=await post(action,id==='project'?f.payload():b)
      if(id==='project'){
        Object.assign(pager,{number:1,state:'',q:'',pid:''})
        notify(f.elements.enabled.checked?'前台项目已保存并上架':'已保存到未上架项目')
        editorModal.close()
        if(page==='library'){location.hash='projects';return}
        return refresh()
      }
      if(editorModal.contains(f))editorModal.close()
      if(id==='source'&&(!b.id||b.secret)){
        notify('已保存，正在同步目录')
        try{await post('directory',{id:res.id,force:true});notify('目录同步成功')}
        catch{notify('已保存，目录同步失败，请检查供应商配置')}
      }else if(res.codes){
        $('#codes').value=res.codes.join('\n')
        $('#export').showModal()
        Object.assign(pager,{number:1,q:'',state:''})
      }else notify('保存成功')
    }
    await refresh()
  }).finally(()=>{if(button)button.disabled=false})
}
document.addEventListener('click',ev=>{
  const button=ev.target.closest('[data-action]')
  if(!button)return
  const {action,id}=button.dataset
  button.disabled=true
  safe(async()=>{
    if(action==='publish'){if(await workspace.publish(id))await refresh();return}
    const {newProject,editProject,attach}=workspace
    const show={passwordSheet,newProject,editProject,attach,edit:supplier,add:supplier,create:()=>planForm(true),newPlan:()=>planForm(false),unit:unitDetails,extendCard,
      move:moveLink,quotes,rawQuote:id=>quotes(id,true),templates:issue,issue,product,card:cardDetail,order:orderDetail,syncAll}
    if(Object.hasOwn(show,action))return show[action](id)
    if(action==='history'||action==='lookup'){
      jump=(action==='history'?d.cards:d.ledger).find(x=>x.id===+id).tail
      location.hash=action==='history'?'orders':'cards'
      return
    }
    if(action==='exportCards'){
      const r=await post('exportCards',{...pager,q:pager.q,state:pager.state})
      saveText('CDK-'+new Date().toISOString().slice(0,10)+'.csv',r.csv)
      return notify('已导出 '+r.count+' 张 CDK')
    }
    if(action==='exportCodes'){
      const r=await post('exportCodes',{...pager,q:pager.q,state:pager.state})
      if(!r.count)return notify(r.skipped?'所选卡均为旧卡，无法还原明文':'没有可导出的卡')
      saveText('CDK明文-'+new Date().toISOString().slice(0,10)+'.txt',r.txt)
      return notify('已导出 '+r.count+' 张完整 CDK'+(r.skipped?'，跳过 '+r.skipped+' 张旧卡':'')+(r.truncated?'（共 '+r.total+' 张，仅导出前 5000 张，请按筛选分批导出）':''))
    }
    if(action==='cardCode'){
      const r=await post('cardCode',{id:+id})
      openSheet('完整 CDK',`<div class="codeBig">${e(r.code)}</div><div class="tools"><button class="outline" type="button" id="copyCode">${icon('Copy',16)}复制</button></div>`)
      $('#copyCode').onclick=()=>copy(r.code)
      return
    }
    if(action==='autoExport'||action==='autoCopy'){
      const fmt=autoExportFmt,use=action==='autoCopy'&&fmt==='cpa'?'cpa-text':fmt
      const url='/api/admin/autoExport?job_id='+encodeURIComponent(id)+'&format='+encodeURIComponent(use)
      if(action==='autoExport'){
        const a=document.createElement('a');a.href=url;a.download='auto-job-'+id+(AUTO_EXPORT_EXT[fmt]||'.json');a.click()
        return
      }
      const res=await fetch(url)
      if(!res.ok){let m='导出失败';try{m=(await res.json()).error||m}catch{}return notify(m)}
      await copy(await res.text())
      return
    }
    if(action==='batchSourcesUp'||action==='batchSourcesDown'){
      if(!selectedSources.size)return notify('请先勾选供应商')
      const on=action==='batchSourcesUp'
      if(!on&&!confirm('确定停用选中的 '+selectedSources.size+' 个供应商？停用后不再分配新订单，已有订单仍可查询。'))return
      const r=await post('toggleMany',{type:'sources',ids:[...selectedSources],enabled:on})
      notify((on?'已启用 ':'已停用 ')+r.done+' 个供应商')
      selectedSources.clear()
      return refresh()
    }
    if(action==='apiKeyToggle'){
      await post('apiKeyToggle',{id:+id});notify('已更新');return refresh()
    }
    if(action==='apiKeyDelete'){
      if(!confirm('确定删除这个 API 密钥？删除后使用它的第三方会立即失效。'))return
      await post('apiKeyDelete',{id:+id});notify('已删除');return refresh()
    }
    if(action==='deleteGoods'||action==='batchDeleteGoods'){
      const ids=action==='batchDeleteGoods'?[...selectedGoods]:[+id]
      if(action==='batchDeleteGoods'&&!ids.length)return notify('请先勾选要删除的卡种')
      if(!confirm('确定永久删除选中的 '+ids.length+' 个卡种？仅已下架且名下没有 CDK 的卡种可删除，删除后不可恢复。'))return
      const r=await post('deleteGoods',{ids})
      if(r.deleted)notify('已删除 '+r.deleted+' 个卡种'+(r.blocked.length?'，'+r.blocked.length+' 个未删除：'+r.blocked[0].reason:''))
      else notify(r.blocked.length?'未删除：'+r.blocked[0].reason:'没有可删除的卡种')
      selectedGoods.clear()
      return refresh()
    }
    if(action==='batchGoodsUp'||action==='batchGoodsDown'){
      if(!selectedGoods.size)return notify('请先勾选卡种')
      const on=action==='batchGoodsUp'
      if(!on&&!confirm('确定下架选中的 '+selectedGoods.size+' 个卡种？已发出的 CDK 仍可使用，但不能再发新卡。'))return
      const r=await post('toggleMany',{type:'goods',ids:[...selectedGoods],enabled:on})
      notify((on?'已上架 ':'已下架 ')+r.done+' 个卡种')
      selectedGoods.clear()
      return refresh()
    }
    if(action==='exportOrdersSel'||action==='exportOrdersAll'){
      const ids=action==='exportOrdersSel'?[...selectedOrders]:[]
      if(action==='exportOrdersSel'&&!ids.length)return notify('请先勾选订单')
      const r=await post('exportOrders',ids.length?{ids}:{q:pager.q,state:pager.state})
      saveText('订单-'+new Date().toISOString().slice(0,10)+'.csv',r.csv)
      return notify('已导出 '+r.count+' 条订单'+(r.truncated?'（共 '+r.total+' 条，仅导出前 5000 条，请按筛选分批导出）':''))
    }
    if(action==='batchDelete'){
      if(!selectedCards.size)return notify('请先勾选要删除的 CDK')
      if(confirm('确定永久删除选中的 '+selectedCards.size+' 张 CDK？未核销过的卡和已作废的卡可删除（作废卡删除后财务记录保留），其余只能作废。删除后不可恢复。')){
        const r=await post('deleteCards',{ids:[...selectedCards]})
        notify('已删除 '+r.deleted+' 张'+(r.blocked.length?'，'+r.blocked.length+' 张未删除：'+r.blocked[0].reason:''))
        selectedCards.clear()
        return refresh()
      }
      return
    }
    if(action==='deleteCard'){
      if(!confirm('确定永久删除这张 CDK？未核销过的卡和已作废的卡可删除（作废卡删除后财务记录保留），删除后不可恢复。'))return
      const r=await post('deleteCards',{ids:[+id]})
      if(r.blocked.length)return notify('未删除：'+r.blocked[0].reason)
      notify('已删除 1 张 CDK');selectedCards.delete(+id)
      editorModal.close()
      return refresh()
    }
    if(action==='batchVoid'){
      if(!selectedCards.size)return notify('请先勾选要作废的 CDK')
      if(confirm('确定作废选中的 '+selectedCards.size+' 张 CDK？正在使用中的卡片会被跳过，此操作不能撤销。')){
        const r=await post('voidCards',{ids:[...selectedCards]})
        notify('已作废 '+r.done+' 张'+(r.skipped?'，跳过 '+r.skipped+' 张（使用中或已作废）':''))
        selectedCards.clear()
        return refresh()
      }
      return
    }
    if(action==='batchExtend'){
      if(!selectedCards.size)return notify('请先勾选要延期的 CDK')
      return batchExtendSheet()
    }
    if(action==='toolsVoid'){
      if(!confirm('确定作废这张账号工具 CDK？作废后不可再使用。'))return
      const r=await post('toolsVoid',{ids:[+id]})
      notify('已作废 '+r.done+' 张')
      return refresh()
    }
    if(action==='strategy'){await post('strategy',{strategy:id});notify('已应用于后续订单');return refresh()}
    if(action==='unitToggle')await post('unit',{action:'toggle',id})
    else if(action==='directory'){const r=await post('directory',{id,force:true});notify('已同步 '+r.services.length+' 个项目、'+r.countries.length+' 个国家')}
    else if(action==='manual')await post('manual',{id})
    else if(action==='balance'){const r=await post('balance',{id});notify('当前余额 $'+r.balance+(r.wallets?.length?'（'+r.wallets.map(w=>w.label+' '+w.available+' 次').join('，')+'）':''))}
    else if(action==='proxyCheck'){const r=await post('proxyCheck',{});const box=$('#proxyStatus');if(box)box.innerHTML=proxyStatusHtml(r.map(x=>({url:x.url,ok:x.ok,error:x.error||'',lastAt:Date.now(),fails:x.ok?0:1})));notify(r.length?'检测完成：'+r.filter(x=>x.ok).length+' / '+r.length+' 个节点可用':'未配置代理节点')}
    else if(action==='week'){range={from:new Date(Date.parse(d.today)-(Number(id)-1)*86400000).toISOString().slice(0,10),to:d.today};return refresh()}
    else if(action==='csv')return saveText('核销日报-'+d.to+'.csv','\uFEFF日期,次数,收入,采购成本,支出,利润\r\n'+d.summary.map(x=>[x.day,x.count,...[x.sales,x.spend,x.expense,x.profit].map(v=>(v/100).toFixed(2))].join(',')).join('\r\n'))
    else if(action==='sync'){const r=await post('sync',{id});notify('报价 '+usd(r.cost)+'，上游库存 '+r.stock)}
    else if(action==='phoneRetry'){await post('phoneRetry',{});notify('已触发退款重试')}
    else if(['goods','sources'].includes(action))await post('toggle',{type:action,id})
    else if(['fresh','void'].includes(action)&&confirm(action==='fresh'?'已核实上游未扣费且无活动订单？恢复后可再次采购。':'确定作废此兑换码？此操作不能撤销。'))await post('resolve',{id,state:action,revision:d.cards.find(x=>x.id===+id)?.revision})
    else return
    editorModal.close()
    await refresh()
  }).finally(()=>button.disabled=false)
})
$('#download').onclick=()=>saveText('CDK-'+Date.now()+'.txt',$('#codes').value.replaceAll('\n','\r\n'))
$('#copy').onclick=async()=>{try{await navigator.clipboard.writeText($('#codes').value);$('#copy').textContent='已复制'}catch{$('#codes').select();$('#copy').textContent='请手动复制'}}
$('#close').onclick=()=>$('#export').close()
$('#export').onclose=()=>{$('#codes').value='';$('#copy').textContent='复制全部'}
$('#out').onclick=()=>safe(async()=>{await api('logout',{});location.replace(location.pathname)})
window.onhashchange=$('#reload').onclick=()=>safe(refresh)
safe(refresh)
try{
  if(sessionStorage.getItem('passwordChanged')){
    sessionStorage.removeItem('passwordChanged')
    $('#auth p').textContent='密码已修改，请用新密码重新登录'
  }
}catch{}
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

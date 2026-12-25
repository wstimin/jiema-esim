import {$,icon,icons,api,esc,copy,money,labels,notify,time} from './common.js'
icons()
let bulk=false,items=[],busy=false,site
async function load(){
  site=await api('catalog')
  $('#brand').textContent=site.brand
  $('footer a').hidden=!site.defaultLogin
  document.title=site.brand+' · 自助接码'
}
load().catch(()=>notify('暂时无法连接服务器'))
function mode(multi){
  bulk=multi
  for(const s of ['single','many'])$('#'+s).setAttribute('aria-pressed',multi===(s==='many'))
  const code=$('#code')
  code.rows=bulk?4:1;code.maxLength=bulk?810:80
  code.placeholder=bulk?'每行一个兑换码，最多 10 个':'请输入你的兑换码'
  if(!bulk)code.value=code.value.split('\n')[0]
  $('#go span').textContent=bulk?'批量领取 / 查询':'领取 / 查询号码'
  code.focus()
}
$('#single').onclick=()=>mode(false)
$('#many').onclick=()=>mode(true)
$('#paste').onclick=async()=>{
  try{$('#code').value=(await navigator.clipboard.readText()).trim()}
  catch{notify('请在输入框中手动粘贴兑换码')}
  $('#code').focus()
}
function clocks(){
  for(const e of document.querySelectorAll('[data-until]')){
    const sec=Math.max(0,Math.ceil((Number(e.dataset.until)-Date.now()-items[Number(e.dataset.index)].offset)/1000))
    if(!sec){const row=items[Number(e.dataset.index)];row.state='expired';row.sms='';row.phone='';render();return}
    e.textContent='剩余 '+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')
  }
}
function render(){
  $('#messages').innerHTML=items.map((r,i)=>{
    const head='<div class="row"><strong>'+esc(r.name||'兑换码')+' '+esc(r.region)+' · '+esc(r.tail)+'</strong><small>'+esc(r.demo?'模拟 · ':'')+esc(labels[r.state]||'失败')+'</small></div>'
    const line=(k,title)=>'<div class="row value"><span>'+title+'</span><b>'+esc(r[k])+'</b><button class="link" data-copy="'+i+'" data-k="'+k+'" aria-label="复制'+title+'">'+icon('Copy')+'</button></div>'
    return '<article>'+head+(r.phone?line('phone','号码')+(r.sms?line('sms','短信'):'<p>正在等待短信…</p>')+
      '<small data-index="'+i+'" data-until="'+r.expires+'"></small>':'<p>'+esc(r.error||({closed:'上游已取消，请联系商家处理。',review:'订单待商家核对，请保留兑换码并联系商家。',expired:'接收时限已结束，号码和短信已隐藏。',buying:'正在分配号码…'})[r.state])+'</p>')+'</article>'
  }).join('')
  clocks()
}
$('#messages').onclick=e=>{
  const b=e.target.closest('[data-copy]')
  if(b)copy(items[Number(b.dataset.copy)][b.dataset.k])
}
async function query(claim){
  if(busy)return
  if(claim){
    const codes=[...new Set($('#code').value.trim().split(/\r?\n/).map(s=>s.trim().toUpperCase()).filter(Boolean))]
    if(!codes.length||codes.length>(bulk?10:1))return notify(bulk?'请输入 1 至 10 个兑换码':'请输入一个兑换码')
    items=codes.map(code=>({code,tail:code.slice(-6),state:'buying'}))
  }
  busy=true
  $('#go').disabled=$('#refresh').disabled=true
  if(claim)render()
  await Promise.all(items.map(async r=>{
    if(!claim && !['waiting','buying'].includes(r.state))return
    try{
      const data=await api('redeem',{code:r.code,claim})
      Object.assign(r,data,{error:'',offset:data.serverTime-Date.now()})
    }
    catch(e){
      if(claim||e.status===400){r.state='error';r.error=e.status?e.message:'网络异常，请用原码重新查询';r.phone='';r.sms=''}
      else notify('查询失败，请稍后重试')
    }
    render()
  }))
  busy=false
  $('#go').disabled=false
  $('#refresh').disabled=!items.some(r=>['waiting','buying'].includes(r.state))
}
$('#claim').onsubmit=e=>{e.preventDefault();query(true)}
$('#code').onkeydown=e=>{if(!bulk&&e.key==='Enter'&&!e.isComposing){e.preventDefault();$('#claim').requestSubmit()}}
$('#refresh').onclick=()=>query(false)
$('#auto').onchange=()=>$('.bottom span').innerHTML=icon('Clock3',15)+($('#auto').checked?'每 10 秒自动查询':'已暂停页面刷新')
setInterval(()=>{if($('#auto').checked&&!$('#refresh').disabled)query(false)},10000)
setInterval(clocks,1000)
function modal(title,html){$('#title').textContent=title;$('#details').innerHTML=html;$('dialog').showModal()}
$('#close').onclick=()=>$('dialog').close()
const contact=()=>'<p>'+esc(site?.contact||'请联系提供兑换码的商家，咨询购买或售后事宜。')+'</p>'
$('#help').onclick=()=>modal('联系商家',contact())
$('#price').onclick=async()=>{
  try{await load()}catch{notify('价格更新失败')}
  modal('服务价格',(site?.products.map(g=>'<article><div class="row"><strong>'+esc(g.name)+' · '+esc(g.region)+'</strong><b>'+money(g.price)+'</b></div><p>'+(g.synced?'参考库存 '+g.stock+' · '+time(g.synced):'库存以领取时为准')+'</p></article>').join('')||'<p>暂时没有上架的服务。</p>')+contact())
}
$('#faq').onclick=()=>modal('常见问题','<h3>兑换码可以重复使用吗？</h3><p>一张码对应一笔订单。在有效期内，再次输入原码即可查看同一号码和短信。</p><h3>号码能用多久？</h3><p>这是临时号码，请以接收区的倒计时为准。到期后不能继续查收。</p><h3>一直收不到怎么办？</h3><p>先核对服务和地区，确认已发送短信。若订单已超时，请联系商家核对处理。</p>'+contact())

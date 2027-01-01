import {$,api,esc,icon,money,time} from './common.js'
import {countryName} from './countries.js'
import {applySite} from './site-frame.js'

const positive=(n,max)=>Number.isSafeInteger(n)&&n>0&&n<=max
const amount=n=>Number.isSafeInteger(n)&&n>=0

export function cardTerms(g){
  const price=amount(g.price)?money(g.price):'待核对'
  const count=positive(g.uses,10000)
  const terms=[g.mode==='auto'?'自动':g.mode==='manual'?'手动':'类型待核对']
  if(g.legacy===1&&g.region)terms.push(countryName(g.region))
  terms.push(count?g.uses+' 次 / 张':'次数待核对')
  const first=g.mode==='manual'?'首次取号起':g.mode==='auto'?'首次扣次起':''
  const start=g.validity==='first'?first:g.validity==='issue'?'发卡起':''
  terms.push(g.validity==='forever'?'长期有效':start&&positive(g.days,3650)?start+' '+g.days+' 天':'有效期待核对')
  let average=''
  if(count&&g.uses>1&&amount(g.price)){
    const cents=Math.round(g.price/g.uses)
    average=g.price>0&&!cents?'均价低于 ¥0.01 / 次':(g.price%g.uses?'约 ':'均价 ')+money(cents)+' / 次'
  }
  return {price,terms:terms.join(' · '),average}
}

export function priceRow(g){
  const {price,terms,average}=cardTerms(g)
  const stock=positive(g.synced,8640000000000000)&&amount(g.stock)
    ?'<span>参考库存 '+g.stock+' · '+time(g.synced)+'</span>':''
  return `<li><div><strong>${esc(g.name)||'名称待核对'}</strong>
    <span>${esc(terms)}</span>${stock}</div>
    <div class="feeAmount"><strong>${price}</strong><span>${average}</span></div></li>`
}

export function toolTerms(tools){
  if(tools?.enabled===false)return '当前未开放。历史费用请按原记录核对。'
  if(tools?.enabled===true&&tools.cdk===false)return '目前免费，不扣卡片次数。'
  if(tools?.enabled===true&&tools.cdk===true)return '按专用卡结算。每成功处理一个账号扣 1 次，失败不扣。整卡价格和次数以发卡记录为准。'
  return '当前收费状态待核对，请联系商家。'
}

function layout(){
  return `<nav class="feeJumps" aria-label="费用导航">
    <a href="#details"><span>01</span>整卡价格</a>
    <a href="#billing"><span>02</span>扣次规则</a>
    <a href="#support"><span>03</span>账单核对</a>
  </nav>
  <div class="feeColumns">
    <section class="panel" id="details" tabindex="-1" aria-labelledby="pricesTitle">
      <div class="row"><h2 id="pricesTitle">整卡价格</h2>
        <button id="reloadPrices" type="button" class="link">${icon('RefreshCw',16)}刷新价格</button></div>
      <p id="priceInfo" role="status"></p>
      <p id="buyNotice" hidden></p>
      <ul id="priceList" aria-label="整卡标价，人民币"></ul>
      <p class="feeNote">整卡标价以人民币计。参考均价为标价除以总次数，四舍五入到分。实付金额请查原订单。</p>
      <div class="feeTools"><h3>账号工具</h3><p id="toolTerms">正在读取收费状态…</p></div>
    </section>
    <div class="feeSide">
      <section class="panel" id="billing" tabindex="-1" aria-labelledby="rulesTitle">
        <h2 id="rulesTitle">扣次规则</h2>
        <p>冻结会暂时减少可用次数。解除冻结后，次数恢复可用。</p>
        <h3>手动服务</h3>
        <p>取号时冻结 1 次，明确取号失败不扣。有效期内收到验证码扣 1 次，申请换号的缓冲期也适用。</p>
        <p>号码到期后才收到验证码，或退款结果不明时，订单会继续核对，期间可能保持冻结。确认退款后释放次数，现金退款需单独核实。</p>
        <h3>自动任务</h3>
        <dl>
          <div><dt>成功，或收到手机验证码后验证被拒</dt><dd>每次扣 1 次</dd></div>
          <div><dt>普通失败、等待输入</dt><dd>不新增</dd></div>
          <div><dt>待确认且已扣，单条取消或重试</dt><dd>不重复扣</dd></div>
          <div><dt>旧版待确认且未扣，单条取消或继续</dt><dd class="feeExtra">补扣 1 次</dd></div>
          <div><dt>整单取消，仅结束未完成项</dt><dd>不补扣</dd></div>
        </dl>
        <p>整单取消保留成功记录和已扣次数。重试后的新尝试单独计费。</p>
      </section>
      <section class="panel" id="support" tabindex="-1" aria-labelledby="contactTitle">
        <h2 id="contactTitle">${icon('Headphones',20)}联系商家核对账单</h2>
        <p id="supportText">正在读取联系方式…</p>
        <p>请提供订单编号、发生时间和有疑问的扣次。历史明细不完整时，请勿按失败条数推算费用。</p>
        <p>请勿发送完整兑换码、密码或验证码。</p>
      </section>
    </div>
  </div>`
}

export function mountFees(title,{standalone=false}={}){
  const host=$('#fees')
  host.innerHTML=layout()
  const button=$('#reloadPrices'),info=$('#priceInfo'),list=$('#priceList')
  let last=''
  async function load(){
    if(button.disabled)return
    button.disabled=true
    info.textContent=last?'正在更新价格…':'正在读取价格…'
    const initial=!last,hash=location.hash,scroll=window.scrollY
    try{
      const site=await api('catalog',null,AbortSignal.timeout(10000))
      if(!Array.isArray(site.products))throw Error()
      const rows=site.products.map(priceRow).join('')
      applySite(site,title,{summary:!standalone})
      $('#supportText').textContent=site.contact||'暂无公开联系方式，请通过原订单渠道联系商家。'
      $('#buyNotice').textContent=site.notice||''
      $('#buyNotice').hidden=!site.notice
      $('#toolTerms').textContent=toolTerms(site.tools)
      list.innerHTML=rows
      last=time(Date.now())
      info.textContent=(rows?'共 '+site.products.length+' 种卡片':'暂无公开标价')+' · 读取于 '+last
      host.classList.remove('feeStale')
    }catch{
      host.classList.add('feeStale')
      info.textContent=last?'更新失败，价格、收费状态与联系方式仅供参考。上次读取于 '+last:'暂时无法读取价格，请点「刷新价格」重试。'
      if(!last){
        $('#supportText').textContent='联系方式暂时无法读取，请通过原订单渠道联系商家。'
        $('#toolTerms').textContent=toolTerms()
      }
    }finally{
      button.disabled=false
      if(initial&&scroll===window.scrollY&&hash===location.hash&&['#fees','#details','#billing','#support'].includes(hash))$(hash).scrollIntoView()
    }
  }
  button.onclick=load
  load()
}

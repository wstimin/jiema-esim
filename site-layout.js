// Static markup only. Apply operator-provided text in site-frame.js, never in this template.
const pages=new Map([
  ['index.html',['手动接码','仅限本人或经授权的短信验证，请勿用于违规用途。']],
  ['auto.html',['自动接码','仅限本人或经授权的账号验证，请勿用于违规用途。']],
  ['tools.html',['账号工具','仅限本人或经授权的账号操作，请勿用于违规用途。']],
  ['apidoc.html',['API 文档','仅限本人或经授权的短信验证，请勿用于违规用途。']],
  ['fees.html',['价格与计费','请妥善保管卡密和个人信息。']]
])

export function publicLayout(file,bytes){
  if(!pages.has(file))return bytes
  const [label,notice]=pages.get(file)
  const home=file==='index.html',fees=file==='fees.html',local=home||fees
  const path=local?'':'/fees.html'
  const homeLinks=`<a href="/auto">自动接码</a>
    <a href="/tools" id="toolsEntry" hidden>账号工具</a>`
  const header=`<a class="skipLink" href="#desk">跳至正文</a>
<header class="publicHeader">
  <div class="wrap bar">
    <a class="brand" href="/"><img src="/logo.svg" width="34" height="34" alt=""><span id="brand">码屿</span></a>
    <nav aria-label="主导航">
      ${home?'':'<a href="/">首页</a>'}
      ${fees?'':'<a href="#desk" aria-current="page">'+label+'</a>'}
      ${home?homeLinks:''}
      <a id="price" href="${local?'#fees':path}"${fees?' aria-current="page"':''}>价格与计费</a>
      ${home?'<a href="/api-doc" id="apiDocNav" hidden>API 文档</a>':''}
    </nav>
    <div class="barActions">
      ${fees?'':'<a id="buy" target="_blank" rel="noopener noreferrer" hidden>购买 CDK</a>'}
      <a id="help" href="${path}#support">联系商家</a>
    </div>
  </div>
</header>`
  const footer=`<footer class="publicFooter">
  <div class="wrap">
    <div><p>${notice}</p><p class="footerNote" hidden></p></div>
    <nav aria-label="页脚">
      <a href="${home?'/fees.html':path+'#billing'}">${home?'价格与计费':'扣次规则'}</a>
      <a href="${path}#support">账单核对</a>
      <a href="#top">返回顶部 <span aria-hidden="true">↑</span></a>
    </nav>
  </div>
</footer>`
  const html=bytes.toString('utf8')
  if(!html.includes('<!-- public-header -->')||!html.includes('<!-- public-footer -->'))throw Error('Missing public layout in '+file)
  return Buffer.from(html.replace('<!-- public-header -->',header).replace('<!-- public-footer -->',footer))
}

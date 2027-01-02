// Static markup only. Apply operator-provided text in site-frame.js, never in this template.
const pages=new Map([
  ['index.html',['手动接码','仅限本人或经授权的短信验证，请勿用于违规用途。']],
  ['auto.html',['自动接码','仅限本人或经授权的账号验证，请勿用于违规用途。']],
  ['tools.html',['账号工具','仅限本人或经授权的账号操作，请勿用于违规用途。']],
  ['apidoc.html',['API 文档','仅限本人或经授权的短信验证，请勿用于违规用途。']],
  ['fees.html',['价格与计费','请妥善保管卡密和个人信息。']]
])

const glyph=name=>`<svg class="ic" aria-hidden="true" width="18" height="18"><use href="/i.svg#${name}"/></svg>`
// Fine dotted contours are static. Only the foreground ribbon needs an animation clock.
const contours=Array.from({length:19},(_,i)=>{
  const v=i/18
  const curve=`M-5 ${105+36*v} C156 ${-24+v*132} 210 ${189-62*v} 367 ${104+65*v} S569 ${61+v*122} 759 ${106-16*v}`
  return `<path d="${curve}" stroke="${i<11?'currentColor':'#349ac4'}" stroke-width="${1+v}" opacity="${.2+.2*v}"/>`
}).join('')
const artwork=`<svg class="contours" aria-hidden="true" viewBox="0 0 744 158" preserveAspectRatio="none" fill="none" stroke-linecap="round" stroke-dasharray=".3 6">${contours}</svg>
<svg class="paperPlane" viewBox="-262 -60 354 126" aria-hidden="true" focusable="false">
  <defs><linearGradient id="fold" x2="1" y2=".5"><stop stop-color="#12a68e"/><stop offset="1" stop-color="#90e9d6"/></linearGradient></defs>
  <g transform="rotate(-8)">
    <path d="M-248 4 C-204 -50 -123 60 -151 57 S-130 6 -48 6" fill="none" stroke="#449e91" stroke-dasharray="3 5"/>
    <g class="wings">
      <path fill="white" d="M-67 -5 73 -32 -31 11Z"/>
      <path fill="url(#fold)" d="M-31 11 73 -32 -33 40Z"/>
      <path fill="#087966" d="M-33 40 -18 16 73 -32Z"/>
      <path fill="#f7fffd" d="M-18 16 73 -32 13 43Z"/>
      <path fill="url(#fold)" d="M13 43 32 23 73 -32Z"/>
    </g>
  </g>
</svg>
<div class="skyModes" role="group" aria-label="粒子效果" hidden>
  <button type="button" data-motion="on" aria-pressed="true">${glyph('Radio')}动态</button>
  <button type="button" data-motion="off" aria-pressed="false">静止</button>
</div>`

export function publicLayout(file,bytes){
  if(!pages.has(file))return bytes
  const [,notice]=pages.get(file)
  const home=file==='index.html',fees=file==='fees.html'
  const feePage=fees?'#fees':'/fees.html'
  const billing=fees?'#billing':'/fees.html#billing'
  const support=fees?'#support':'/fees.html#support'
  const records=['index.html','auto.html','tools.html'].includes(file)?'#records':'/#records'
  const steps=home?'#steps':'/#steps'
  const item=(target,href,icon,text,attrs='')=>target===file
    ? `<a href="#desk" aria-current="page"${attrs}>${glyph(icon)}${text}</a>`
    : `<a href="${href}"${attrs}>${glyph(icon)}${text}</a>`
  const header=`<a class="skipLink" href="#desk">跳至正文</a>
<header class="publicHeader">
  <div class="bar">
    <a class="brand" href="/"><img src="/logo.svg" width="34" height="34" alt=""><span id="brand">码屿</span><small class="wordmark" aria-hidden="true">MAYU</small></a>
    <nav aria-label="主导航">
      ${home?'':`<a href="/">${glyph('LayoutGrid')}首页</a>`}
      ${item('index.html','/','Smartphone','手动接码')}
      ${item('auto.html','/auto','Zap','自动接码')}
      ${item('tools.html','/tools','KeyRound','账号工具',file==='tools.html'?'':' id="toolsEntry" hidden')}
      <a href="${records}" class="navSection">${glyph('History')}使用记录</a>
      <a href="${steps}">${glyph('BookOpen')}使用说明</a>
      ${item('fees.html',feePage,'Ticket','价格与计费',' id="price"')}
      ${item('apidoc.html','/api-doc','BookOpen','API 文档',file==='apidoc.html'?'':' id="apiDocNav" hidden')}
    </nav>
    <div class="barActions">
      ${fees?'':'<a id="buy" target="_blank" rel="noopener noreferrer" hidden>'+glyph("ShoppingBag")+'购买 CDK</a>'}
      <a id="help" href="${support}">${glyph("Headphones")}联系商家</a>
    </div>
  </div>
</header>`
  const footer=`<footer class="publicFooter">
  <div class="wrap">
    <div><p>${notice}</p><p class="footerNote" hidden></p></div>
    <nav aria-label="页脚">
      <a href="${billing}">${fees?'扣次规则':'价格与计费'}</a>
      <a href="${support}">账单核对</a>
      <a href="#top">返回顶部 <span aria-hidden="true">↑</span></a>
    </nav>
  </div>
</footer>`
  const html=bytes.toString('utf8')
  if(!html.includes('<!-- public-header -->')||!html.includes('<!-- public-footer -->'))throw Error('Missing public layout in '+file)
  const page=html.replace('<section class="hero">','<section class="hero">'+artwork)
  return Buffer.from(page.replace('<!-- public-header -->',header).replace('<!-- public-footer -->',footer))
}

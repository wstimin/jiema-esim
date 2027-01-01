import {$,esc,icon} from './common.js'

// The menu, hash routing and the page heading use the same role-filtered list.
export const sections=[
  ['经营与财务',[
    ['home','LayoutDashboard','经营概览'],['finance','ChartColumn','财务统计'],
    ['orders','ClipboardList','订单管理'],['exceptions','CircleAlert','异常核对'],['support','Headphones','客服概览']]],
  ['商品与上游',[
    ['goods','Layers3','卡种管理'],['cards','Ticket','CDK 管理'],['projects','Boxes','前台项目'],
    ['sources','Cable','供应商管理'],['library','Layers3','上游项目库'],['countries','Globe2','国家管理']]],
  ['业务记录',[
    ['auto','Zap','自动接码任务'],['tools','ShieldCheck','账号工具'],['phone','Smartphone','手机验证记录']]],
  ['管理设置',[
    ['settings','Settings2','站点设置'],['business','Wallet','业务设置'],['members','ShieldCheck','成员权限'],
    ['api','KeyRound','API 密钥']]],
  ['系统维护',[
    ['audit','History','配置日志'],['maintenance','History','备份与恢复'],['updates','RefreshCw','系统更新']]],
  ['个人设置',[['profile','LockKeyhole','我的账号']]]
]
export const pages=Object.fromEntries(sections.flatMap(([,items])=>items.map(([key,...info])=>[key,info])))
export function navigation(identity,hash){
  const allowed=identity.role==='owner'?null:new Set(identity.allowed||[])
  const groups=sections.map(([name,items])=>[name,items.filter(([key])=>
    allowed?allowed.has(key):key!=='profile'&&key!=='support')]).filter(([,items])=>items.length)
  const visible=groups.flatMap(([group,items])=>items.map(([key])=>({group,key})))
  const current=visible.find(x=>x.key===hash)||visible[0]
  if(!current)throw Error('当前账号没有可访问页面')
  return {...current,groups}
}

export function mountNavigation(reload){
  const sidebar=$('#sidebar'),nav=$('#nav'),menu=$('#menu'),shell=$('.shell')
  const search=$('#navFind'),mobile=matchMedia('(max-width: 820px)')
  const view=$('#view'),status=$('#pageStatus'),message=$('#pageMessage'),retry=$('#pageRetry')
  let compact=false,signature='',timer
  try{compact=sessionStorage.getItem('adminCompact')==='1'}catch{}
  function filter(){
    const text=search.value.trim().toLowerCase()
    let count=0
    for(const group of nav.children){
      let found=0
      for(const a of group.querySelectorAll('a')){
        a.hidden=!(group.dataset.name+' '+a.textContent).toLowerCase().includes(text)
        if(!a.hidden)found++
      }
      group.hidden=!found
      count+=found
    }
    $('#navEmpty').hidden=count>0
    nav.scrollTop=0
  }
  function resetSearch(){
    const filtered=!!search.value
    search.value=''
    if(filtered)filter()
  }
  function reveal(){
    const a=nav.querySelector('[aria-current]')
    if(!a||!nav.clientHeight||search.value)return
    const box=nav.getBoundingClientRect(),item=a.getBoundingClientRect()
    if(item.top<box.top||item.bottom>box.bottom)nav.scrollTop+=item.top-box.top-box.height/2
  }
  function expand(open,focus=false){
    const overlay=mobile.matches&&open
    shell.classList.toggle('compact',!open)
    menu.setAttribute('aria-expanded',String(open))
    $('#shade').hidden=!overlay
    sidebar.inert=mobile.matches&&!open
    $('.content').inert=overlay
    if(overlay){
      sidebar.setAttribute('role','dialog')
      sidebar.setAttribute('aria-modal','true')
    }else{
      sidebar.removeAttribute('role')
      sidebar.removeAttribute('aria-modal')
    }
    if(!open)resetSearch()
    if(focus)(overlay?$('#closeNav'):menu).focus({preventScroll:true})
    reveal()
  }
  const restore=()=>expand(!mobile.matches&&!compact)
  menu.onclick=()=>{
    const open=shell.classList.contains('compact')
    if(!mobile.matches){
      compact=!open
      try{sessionStorage.setItem('adminCompact',compact?'1':'0')}catch{}
    }
    expand(open,true)
  }
  $('#closeNav').onclick=$('#shade').onclick=()=>expand(false,true)
  mobile.onchange=restore
  search.oninput=filter
  search.onkeydown=ev=>{
    if(ev.isComposing)return
    if(ev.key==='Enter'){
      ev.preventDefault()
      nav.querySelector('a:not([hidden])')?.click()
    }
    if(ev.key==='Escape'&&search.value){
      ev.preventDefault()
      ev.stopPropagation()
      resetSearch()
      reveal()
    }
  }
  nav.onclick=ev=>{
    const a=ev.target.closest('a')
    if(!a||ev.ctrlKey||ev.metaKey||ev.shiftKey)return
    resetSearch()
    if(mobile.matches)expand(false,true)
    if(a.hash===location.hash){
      ev.preventDefault()
      if(!status.hidden&&!retry.hidden)reload()
      else{$('#heading').focus();reveal()}
    }
  }
  document.addEventListener('keydown',ev=>{
    if(shell.hidden||document.querySelector('dialog[open]'))return
    if(ev.key==='Escape'&&!$('#shade').hidden){ev.preventDefault();expand(false,true)}
    if(ev.key==='Tab'&&!$('#shade').hidden){
      const options=Array.from(sidebar.querySelectorAll('a,input,button')).filter(x=>x.getClientRects().length)
      const first=options[0],last=options.at(-1)
      if(ev.shiftKey&&document.activeElement===first){ev.preventDefault();last.focus()}
      else if(!ev.shiftKey&&document.activeElement===last){ev.preventDefault();first.focus()}
    }
  })
  restore()
  function render(route,account,brand,moved){
    const key=JSON.stringify(route.groups)
    if(key!==signature){
      signature=key
      nav.innerHTML=route.groups.map(([name,items])=>
        '<section data-name="'+esc(name)+'" aria-label="'+esc(name)+'"><span class="navGroup">'+esc(name)+'</span>'+
        items.map(([id,i,s])=>'<a href="#'+id+'" title="'+esc(s)+'" aria-label="'+esc(s)+'">'+icon(i)+'<span>'+esc(s)+'</span></a>').join('')+'</section>').join('')
      resetSearch()
    }
    for(const link of nav.querySelectorAll('a')){
      if(link.hash==='#'+route.key)link.setAttribute('aria-current','page')
      else link.removeAttribute('aria-current')
    }
    const title=pages[route.key][1]
    $('#heading').textContent=title
    $('#navSection').textContent=route.group
    $('#sessionLabel').textContent=account
    $('#brand').textContent=brand
    document.title=title+' · '+brand+'管理后台'
    if(moved){
      resetSearch()
      if(!$('#shade').hidden)expand(false)
      $('#heading').focus({preventScroll:true})
    }
    reveal()
  }
  function finish(){
    clearTimeout(timer)
    status.hidden=true
    view.removeAttribute('aria-busy')
    view.inert=false
    $('#reload').disabled=false
  }
  function begin(){
    finish()
    $('#reload').disabled=true
    view.inert=true
    view.setAttribute('aria-busy','true')
    timer=setTimeout(()=>{
      status.hidden=false
      message.textContent='正在读取页面数据…'
      retry.hidden=true
    },180)
  }
  function failed(){
    finish()
    if(shell.hidden)return
    status.hidden=false
    retry.hidden=false
    view.inert=true
    message.textContent='页面未能更新。下方仍是上次加载的内容，操作已暂停。'
    retry.focus({preventScroll:true})
    status.scrollIntoView({block:'nearest'})
  }
  retry.onclick=reload
  function clear(){
    finish()
    restore()
    signature=''
    $('#navEmpty').hidden=true
    search.value=''
    nav.replaceChildren()
    for(const id of ['sessionLabel','heading','navSection','brand'])$('#'+id).textContent=''
    document.title='管理后台'
  }
  return {render,begin,finish,failed,clear}
}

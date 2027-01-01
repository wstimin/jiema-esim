import {$,icon} from './common.js'
import {resourceState} from './resource-state.js'
import {mountSky} from './sky.js'

let skyKey='',stopSky,stopSummary

function externalUrl(value){
  try{
    const url=new URL(value)
    if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password)return url.href
  }catch{}
  return ''
}

export function applySite(site,page,{summary=true}={}){
  const theme=site.theme||'mint',brand=site.brand||'码屿'
  document.documentElement.dataset.tone=theme
  document.title=(site.title||brand)+' · '+page
  $('#brand').textContent=brand
  $('#brand').title=brand
  const mark=$('.wordmark')
  if(mark)mark.hidden=brand!=='码屿'
  const buy=$('#buy')
  if(buy){
    const href=externalUrl(site.buyUrl)
    buy.hidden=!href
    if(href)buy.href=href
    else buy.removeAttribute('href')
  }
  if($('#toolsEntry'))$('#toolsEntry').hidden=site.tools?.enabled!==true
  if($('#apiDocNav'))$('#apiDocNav').hidden=site.apiDoc!==true
  const note=$('.footerNote')
  note.textContent=site.footer||''
  note.hidden=!note.textContent

  const hero=$('.hero')
  let announcement=$('.announcement')
  if(site.announcement){
    if(!announcement){
      announcement=document.createElement('div')
      announcement.className='announcement'
      if(hero)hero.after(announcement)
      else $('#desk .wrap').prepend(announcement)
    }
    announcement.textContent=site.announcement
  }else announcement?.remove()

  if(summary&&hero&&site.loadPanel===true&&page!=='API 对接文档'){
    if(!$('.loadCard'))stopSummary=mountSummary($('.announcement')||hero)
  }else{
    stopSummary?.()
    stopSummary=null
  }
  const key=[theme,site.particles,site.mobileParticles].join('/')
  if(key!==skyKey){
    stopSky?.()
    stopSky=mountSky(hero,site)
    skyKey=key
  }
}

function mountSummary(anchor){
  const box=document.createElement('section')
  box.className='loadCard'
  const metrics={capacity:'总容量',used:'使用中',free:'空闲',queued:'排队',waiting:'待输入',confirm:'待确认'}
  box.innerHTML=`<div class="row"><h2>全局资源</h2><small role="status">正在更新…</small>
    <button type="button" class="link" aria-label="刷新资源数据">${icon('RefreshCw',16)}刷新</button></div>
    <dl>${Object.entries(metrics).map(([k,v])=>'<div><dt>'+v+'</dt><dd data-metric="'+k+'">—</dd></div>').join('')}</dl>
    <div class="loadGauge"><progress aria-label="使用率" max="100"></progress><span>—</span></div>
    <small>各资源池合计 · 容量按槽位统计，排队和等待按任务明细统计。</small>`
  anchor.after(box)
  const status=box.querySelector('[role=status]'),button=box.querySelector('button'),progress=box.querySelector('progress')
  let last='',timer,stopped=false
  async function refresh(){
    if(stopped||button.disabled||document.hidden)return
    clearTimeout(timer)
    button.disabled=true
    try{
      const response=await fetch('/api/site-load',{cache:'no-store',signal:AbortSignal.timeout(8000)})
      if(!response.ok)throw Error()
      const d=await response.json()
      if(stopped)return
      if(d.enabled===false){
        stop();return
      }
      const state=resourceState(d)
      if(state==='数据异常')throw Error()
      const title=response.headers.get('X-Mayu-Maintenance')==='1'?resourceState(d,true):state
      for(const key in metrics)box.querySelector('[data-metric="'+key+'"]').textContent=d[key]
      const percent=d.capacity?Math.round(100*d.used/d.capacity):null
      progress.value=Math.min(100,percent??0)
      progress.nextElementSibling.textContent=percent===null?'暂无容量':'使用率 '+percent+'%'
      last=new Date(d.at).toLocaleTimeString('zh-CN',{hour12:false})
      status.textContent=title+' · 更新于 '+last;box.classList.remove('isStale')
    }catch{
      status.textContent=last?'更新失败 · 保留 '+last+' 数据':'暂时无法获取数据'
      box.classList.add('isStale')
    }finally{
      button.disabled=false
      if(!stopped&&!document.hidden)timer=setTimeout(refresh,30000)
    }
  }
  function sync(){clearTimeout(timer);if(!document.hidden)refresh()}
  function stop(){
    stopped=true
    clearTimeout(timer)
    document.removeEventListener('visibilitychange',sync)
    box.remove()
  }
  button.onclick=refresh
  document.addEventListener('visibilitychange',sync)
  refresh()
  return stop
}

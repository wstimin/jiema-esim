import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {publicLayout} from '../site-layout.js'
import {mountSky,skyBudget} from '../public/sky.js'
import {allowed} from '../updates.js'

const files=['index.html','auto.html','tools.html','apidoc.html','fees.html']
const source=file=>readFileSync(new URL('../public/'+file,import.meta.url))

test('one public shell with keyboard skip, correct local anchors and no admin navigation',()=>{
  for(const file of files){
    const html=publicLayout(file,source(file)).toString()
    for(const token of ['<header ','<footer ','<main ','aria-current="page"','href="#top"','id="brand"','/site-frame.css']){
      assert.equal(html.split(token).length,2,file+' '+token)
    }
    for(const token of ['class="paperPlane"','class="contours"','class="skyModes"','data-motion="on"','data-motion="off"']){
      assert.equal(html.split(token).length,2,file+' '+token)
    }
    assert.match(html,/class="skyModes"[^>]* hidden>/)
    assert.match(html,/class="skipLink" href="#desk"/)
    assert.match(html,/<main id="desk" tabindex="-1">/)
    assert.ok(html.indexOf('<footer ')>html.indexOf('</main>'))
    assert.doesNotMatch(html,/<!-- public-|href="\/admin"/)
    if(file==='tools.html')assert.doesNotMatch(html,/id="toolsEntry"/)
    else assert.match(html,/id="toolsEntry" hidden/)
    if(file==='apidoc.html')assert.doesNotMatch(html,/id="apiDocNav"/)
    else assert.match(html,/id="apiDocNav" hidden/)
    // Every public page shows the same navigation so any page can jump to the others.
    for(const text of ['手动接码','自动接码','账号工具','使用记录','使用说明','价格与计费','API 文档']){
      assert.ok(html.includes(text),file+' '+text)
    }
    const routes={'index.html':'/','auto.html':'/auto','tools.html':'/tools','fees.html':'/fees.html','apidoc.html':'/api-doc'}
    for(const [page,href] of Object.entries(routes)){
      if(page!==file)assert.ok(html.includes('href="'+href+'"'),file+' link '+page)
    }
    assert.ok(html.includes('id="help" href="'+(file==='fees.html'?'':'/fees.html')+'#support"'))
    if(file==='fees.html')assert.doesNotMatch(html,/id="buy"/)
    else assert.match(html,/id="buy" target="_blank" rel="noopener noreferrer" hidden/)
  }
  const admin=source('admin.html')
  assert.equal(publicLayout('admin.html',admin),admin)
  assert.throws(()=>publicLayout('fees.html',Buffer.from('<main></main>')),/layout/)
})

test('server preloads assembled public markup before gzip and caching',async t=>{
  const db=openStore(':memory:',randomBytes(32)),server=createApp(db,randomBytes(16).toString('hex'),false)
  t.after(()=>{server.close();db.close()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  for(const [i,path] of ['/','/auto','/tools','/api-doc','/fees.html'].entries()){
    const res=await fetch(base+path,{headers:{'accept-encoding':'gzip'}})
    assert.equal(res.status,200)
    assert.equal(res.headers.get('cache-control'),'no-store')
    assert.equal(await res.text(),publicLayout(files[i],source(files[i])).toString())
  }
  assert.equal((await fetch(base+'/site-frame.css')).status,200)
  for(const name of ['site-layout.js','public/site-frame.css','public/sky.js'])assert.ok(allowed(name))
})

test('particle grid caps point count and canvas allocation on high-density displays',()=>{
  for(const [w,h,compact] of [[1920,380,false],[650,152,false],[328,140,true],[160,94,true]]){
    const grid=skyBudget(w,h,4,compact)
    assert.ok(grid.width*grid.height<=(compact?100000:480000))
    assert.ok((grid.columns+1)*grid.rows<=(compact?198:803))
    assert.equal(grid.fps,compact?15:24)
  }
  assert.equal(skyBudget(200,100,3).fps,15)
})

test('sky uses a single clock, pauses when hidden or offscreen, and releases all observers',t=>{
  const env=(key,value)=>{
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key]})
  }
  const media=new Map(),frames=new Map(),timers=new Map()
  let serial=0,removed=0,points=0,unsubscribed=0,intersect
  const schedule=queue=>fn=>{queue.set(++serial,fn);return serial}
  const step=queue=>{
    assert.equal(queue.size,1)
    const [id,fn]=queue.entries().next().value
    queue.delete(id);fn(42)
  }
  const ctx={setTransform(){},clearRect(){},beginPath(){},moveTo(){},arc(){points++},fill(){}}
  const canvas={setAttribute(){},clientWidth:260,clientHeight:100,getContext:()=>ctx,remove(){removed++}}
  const doc=Object.assign(new EventTarget(),{createElement:()=>canvas,hidden:false})
  const win=new EventTarget()
  win.matchMedia=query=>{
    const m=Object.assign(new EventTarget(),{matches:false})
    media.set(query,m)
    return m
  }
  win.ResizeObserver=class{observe(){}disconnect(){unsubscribed++}}
  win.IntersectionObserver=class extends win.ResizeObserver{constructor(fn){super();intersect=isIntersecting=>fn([{isIntersecting}])}}
  env('window',win);env('document',doc);env('navigator',{hardwareConcurrency:4})
  for(const key of ['matchMedia','ResizeObserver','IntersectionObserver'])env(key,win[key])
  env('requestAnimationFrame',schedule(frames));env('cancelAnimationFrame',id=>frames.delete(id))
  env('setTimeout',schedule(timers));env('clearTimeout',id=>timers.delete(id))
  const buttons=['off','on'].map(motion=>({
    dataset:{motion},setAttribute(key,value){this[key]=value}
  }))
  const modes=Object.assign(new EventTarget(),{querySelectorAll:()=>buttons,closest:()=>buttons[0]})
  let saved
  env('localStorage',{getItem:()=>saved,setItem:(_,value)=>{saved=value}})
  const stop=mountSky({append(){},querySelector:()=>modes},{particles:true,mobileParticles:false})
  const idle=()=>assert.equal(frames.size+timers.size,0)
  idle()
  intersect(true);intersect(true);step(frames)
  assert.ok(points>0&&points<=198)
  step(timers);step(frames)
  modes.dispatchEvent(new Event('click'))
  idle()
  assert.equal(saved,'off')
  assert.equal(buttons[0]['aria-pressed'],'true')
  modes.closest=()=>buttons[1]
  modes.dispatchEvent(new Event('click'))
  assert.equal(saved,'on')
  assert.equal(buttons[1]['aria-pressed'],'true')
  step(frames)
  intersect(false);idle()
  intersect(true)
  doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));idle()
  doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'))
  for(const m of media.values()){
    m.matches=true;m.dispatchEvent(new Event('change'));idle()
    m.matches=false;m.dispatchEvent(new Event('change'));step(frames)
  }
  stop();stop()
  assert.equal(modes.hidden,true)
  modes.closest=()=>buttons[0]
  modes.dispatchEvent(new Event('click'))
  assert.equal(saved,'on')
  doc.dispatchEvent(new Event('visibilitychange'));idle()
  assert.equal(removed,1)
  assert.equal(unsubscribed,2)
})

test('billing terms live on the standalone fees page and public pages link to it',()=>{
  for(const file of ['index.html','auto.html']){
    const html=source(file).toString()
    assert.doesNotMatch(html,/id="fees"/,file)
    assert.doesNotMatch(html,/\/fees\.css/,file)
    assert.doesNotMatch(html,/class="manualTerms"/,file)
    assert.ok(publicLayout(file,source(file)).toString().includes('href="/fees.html#billing"'),file)
  }
  const tools=source('tools.html').toString()
  assert.doesNotMatch(tools,/id="fees"/)
  assert.doesNotMatch(tools,/\/fees\.css/)
  assert.match(tools,/href="\/fees\.html#billing"/)
  const fees=source('fees.html').toString()
  assert.match(fees,/id="fees"/)
  assert.match(fees,/\/fees\.css/)
})

test('manual page uses one CDK input without bulk paste',()=>{
  const html=source('index.html').toString()
  assert.doesNotMatch(html,/id="(single|many)"/)
  assert.match(html,/<textarea id="code"[^>]*rows="1"[^>]*maxlength="80"/)
})

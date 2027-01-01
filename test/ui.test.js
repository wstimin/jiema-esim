import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {allowed} from '../updates.js'

const dir=new URL('../public/',import.meta.url)
const read=file=>readFileSync(new URL(file,dir),'utf8')
const files=readdirSync(dir)
const ui=read('ui.css')

test('each page loads shared UI once before page styles, with local assets only',()=>{
  const pages=files.filter(f=>f.endsWith('.html'))
  assert.ok(pages.includes('admin.html')&&pages.includes('index.html'))
  for(const page of pages){
    const html=read(page)
    const sheets=[...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map(m=>m[1])
    assert.equal(sheets[0],'/ui.css',page)
    assert.equal(new Set(sheets).size,sheets.length,page)
    for(const sheet of sheets)assert.ok(sheet.startsWith('/')&&files.includes(sheet.slice(1)),sheet)
    assert.match(html,/width=device-width/,page)
    assert.doesNotMatch(html,/user-scalable=no|maximum-scale=1\b/,page)
  }
})

test('all design variables resolve and shared controls keep a single source',()=>{
  const styles=files.filter(f=>f.endsWith('.css')).map(read).join('\n')
  const defined=new Set([...styles.matchAll(/(--[\w-]+)\s*:/g)].map(m=>m[1]))
  for(const [,key] of styles.matchAll(/var\(\s*(--[\w-]+)\s*\)/g))assert.ok(defined.has(key),key)
  for(const token of ['font-ui','panel-pad','panel-radius','control-radius','section-gap','field-gap','page-gutter']){
    assert.ok(ui.includes('--'+token+':'),token)
  }
  assert.ok(Number(ui.match(/--control-size:(\d+)px/)[1])>=44)
  assert.match(ui,/:focus-visible/)
  assert.match(ui,/prefers-reduced-motion:reduce/)
  assert.match(ui,/forced-colors:active/)
  assert.match(ui,/--field-text:1rem/)
  for(const file of ['style.css','fees.css','admin.css']){
    assert.doesNotMatch(read(file),/^[ \t]*\.primary\s*\{|^[ \t]*:root\s*\{/m,file)
  }
})

function whiteContrast(rgb){
  const [r,g,b]=rgb.match(/../g).map(s=>Number.parseInt(s,16)/255)
    .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
  return 1.05/(.2126*r+.7152*g+.0722*b+.05)
}

test('three palettes keep white primary labels readable and form boundaries visible',()=>{
  for(const tone of ['mint','pine','ocean']){
    const block=ui.split('[data-tone='+tone+']{')[1].split('}')[0]
    const colors=block.match(/--grad-main:([^;]+)/)[1].match(/#[a-f0-9]{6}/gi)
    assert.equal(colors.length,2)
    colors.push(block.match(/--mint-dark:(#[a-f0-9]{6})/i)[1])
    for(const color of colors)assert.ok(whiteContrast(color.slice(1))>=4.5,tone+' '+color)
  }
  assert.ok(whiteContrast(ui.match(/--field-border:#([a-f0-9]{6})/i)[1])>=3)
})

test('shared CSS is available over HTTP and included in the update allowlist',async t=>{
  assert.ok(allowed('public/ui.css'))
  const db=openStore(':memory:',randomBytes(32))
  const server=createApp(db,randomBytes(16).toString('hex'),false)
  t.after(()=>{server.close();db.close()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port+'/ui.css'
  const r=await fetch(url)
  assert.equal(r.status,200)
  assert.match(r.headers.get('content-type'),/^text\/css/)
  assert.equal(await r.text(),ui)
  const etag=r.headers.get('etag')
  assert.ok(etag)
  assert.equal((await fetch(url,{headers:{'if-none-match':etag}})).status,304)
})

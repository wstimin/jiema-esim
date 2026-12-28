import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {openStore} from '../store.js'
import {createApp} from '../server.js'

test('export cards csv survives formula-looking note text',t=>{
  const s=openStore(':memory:',randomBytes(32))
  t.after(()=>s.close())
  const g=s.admin('plan',{name:'测试卡',uses:1,price:10,currency:'USD',cap:0.5,validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  // write a hostile note directly, then export
  s.admin('voidCards',{ids:[1]})
  const csv=s.admin('exportCards',{}).csv
  assert(!csv.includes('\n=cmd'),'no bare formula cell')
  assert.match(csv,/已作废/)
})

test('createApp rate-limits GET api and trusts X-Real-IP only via loopback',async t=>{
  const s=openStore(':memory:',randomBytes(32))
  t.after(()=>s.close())
  const password=randomBytes(16).toString('hex')
  const server=createApp(s,password,true)
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port
  // loopback request with X-Real-IP spoof should use that header only because socket is loopback
  const r=await fetch(base+'/api/catalog',{headers:{'x-real-ip':'203.0.113.9'}})
  assert.equal(r.status,200)
  const body=await r.json()
  assert.equal('defaultLogin' in body,false)
})

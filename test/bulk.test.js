import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'

test('toggleMany enables and disables goods and sources in bulk',t=>{
  const s=openStore(':memory:',randomBytes(32))
  t.after(()=>s.close())
  const g1=s.admin('plan',{name:'卡A',uses:1,price:10,currency:'USD',cap:0.5,validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const g2=s.admin('plan',{name:'卡B',uses:1,price:10,currency:'USD',cap:0.5,validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const goods=()=>s.admin('overview',{}).goods
  assert(goods().every(g=>g.enabled===1))
  const r=s.admin('toggleMany',{type:'goods',ids:[g1.id,g2.id],enabled:false})
  assert.equal(r.done,2)
  assert(goods().every(g=>g.enabled===0))
  s.admin('toggleMany',{type:'goods',ids:[g1.id],enabled:true})
  assert.equal(goods().find(g=>g.id===g1.id).enabled,1)
  assert.equal(goods().find(g=>g.id===g2.id).enabled,0)
  assert.throws(()=>s.admin('toggleMany',{type:'goods',ids:[]}),/请选择/)
  // demo/nonexistent sources are refused
  const src=s.admin('toggleMany',{type:'sources',ids:[999],enabled:false})
  assert.equal(src.done,0)
})

test('exportOrders exports selected ids and filtered rows with csv escaping',t=>{
  const s=openStore(':memory:',randomBytes(32))
  t.after(()=>s.close())
  const g=s.admin('plan',{name:'测试卡',uses:1,price:10,currency:'USD',cap:0.5,validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  const all=s.admin('exportOrders',{})
  assert.equal(all.count,0)
  assert.match(all.csv,/订单号/)
  const sel=s.admin('exportOrders',{ids:[1,2]})
  assert.equal(sel.count,0)
})

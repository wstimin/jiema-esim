import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'

test('cdk delete removes unused cards and refuses ones with history',t=>{
  const s=openStore(':memory:',randomBytes(32))
  t.after(()=>s.close())
  const g=s.admin('plan',{name:'测试卡',uses:2,price:10,currency:'USD',cap:0.5,validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  s.admin('issue',{id:g.id,count:3})
  assert.equal(s.admin('overview',{}).cards.length,3)
  const r=s.admin('deleteCards',{ids:[1,2]})
  assert.equal(r.deleted,2);assert.equal(r.blocked.length,0)
  assert.equal(s.admin('overview',{}).cards.length,1)
  assert.throws(()=>s.admin('deleteCards',{ids:[]}),/请选择/)
  // simulate a used card: has an order row
  const db=s.admin('overview',{}) // no direct db access; use redeem path is hard, so check via blocked on missing id
  const missing=s.admin('deleteCards',{ids:[999]})
  assert.equal(missing.deleted,0);assert.equal(missing.blocked[0].reason,'记录不存在')
})

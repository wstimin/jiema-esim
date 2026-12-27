import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'
import {adapter,grizzly} from '../providers.js'
import {fakeVendor} from './vendor.mjs'
import {limitUSD} from '../market.js'

test('new installations have no preconfigured channels, cards or sales',t=>{
  const s=openStore(':memory:',randomBytes(32))
  t.after(()=>s.close())
  const {sources,goods,cards,totals,ledger}=s.admin('overview',{})
  for(const rows of [sources,goods,cards,ledger,s.catalog().products])assert.deepEqual(rows,[])
  assert.equal(totals.count,0)
  assert.throws(()=>s.admin('source',{kind:'demo',name:'fixture',secret:'fixture'}))
})

async function setup(t,opts={}){
  let now=Date.parse('2026-01-01T15:59:45Z'),buys=[],cancels=0
  t.mock.method(Date,'now',()=>now)
  const vendor=fakeVendor()
  const s=openStore(':memory:',randomBytes(32),()=>({
    ...vendor,...opts.vendor,
    buy:async params=>{buys.push(params);return (opts.vendor?.buy||vendor.buy)(params)},
    cancel:async ref=>{cancels++;return opts.cancel?opts.cancel():vendor.cancel(ref)}
  }))
  t.after(()=>s.close())
  s.admin('source',{name:'测试通道',kind:'grizzly',secret:'fixture'})
  await s.admin('directory',{id:1})
  for(const local of ['chat','mail','video'])s.admin('project',{name:local,enabled:true,regions:[],links:[{pid:1,local,active:true}]})
  s.admin('plan',{pid:1,uses:3,validity:'forever',services:['chat','mail'],allCountries:true,currency:'USD',price:10,cap:'0.26',name:'测试次数卡',...opts.plan})
  const [code]=s.admin('issue',{id:1,count:1,sale:10}).codes
  return {s,code,buys,cancels:()=>cancels,advance:ms=>now+=ms,
    view:()=>s.redeem({code,inspect:true,service:'chat'}),
    claim:(revision=0,country='')=>s.redeem({code,claim:true,service:'chat',country,revision}),
    cancel:(revision=1)=>s.redeem({code,cancel:true,revision})}
}
test('directory and price parsing, upstream cancellation time and cancel request',async()=>{
  const actions=[]
  const a=adapter({kind:'grizzly',url:grizzly,secret:'fixture'},async url=>{
    const q=url.searchParams,act=q.get('action')
    actions.push(act)
    if(act==='getServicesList')return '{"status":"success","services":[{"code":"test","name":"测试"}]}'
    if(act==='getCountries')return '{"0":{"id":0,"eng":"Test","chn":"国家"}}'
    if(act==='getPrices')return '{"0":{"test":{"cost":"0.2","count":5}}}'
    if(act==='getNumberV2')return JSON.stringify({activationId:11,phoneNumber:12025550100,activationTime:'2026-01-01 12:00:00',activationCancel:'2026-01-01 12:05:00',activationCost:.2,currency:840})
    if(act==='setStatus'){assert.equal(q.get('status'),'8');assert.equal(q.get('id'),'11');return 'ACCESS_CANCEL'}
  })
  const dir=await a.directory()
  assert.equal(dir.countries[0].code,'0')
  assert.equal(dir.services[0].code,'test')
  assert.equal((await a.prices('test'))[0].stock,5)
  const order=await a.buy({service:'test',country:'0',cap:200000})
  assert.equal(order.cancelDelay,300000)
  assert.equal((await a.cancel(order.ref)).state,'refunded')
  assert.equal(actions.length,5)
})
test('concurrent claims reserve a single use, client cannot bypass restrictions',async t=>{
  const a=await setup(t)
  const view=await a.view()
  assert.equal(view.total,3)
  assert.deepEqual(view.countries,[])
  assert(!JSON.stringify(view).includes('cost'))
  await assert.rejects(a.claim(0,'12'),/自动分配/)
  await assert.rejects(a.s.redeem({code:a.code,claim:true,revision:0,service:'video'}))
  const concurrent=Promise.all(Array.from({length:10},()=>a.claim()))
  assert(a.s.active())
  await concurrent
  assert.equal(a.buys.length,1)
  assert.equal(a.buys[0].country,'12')
  assert((await a.view()).locked)
  await assert.rejects(a.cancel(),/可取消/)
  assert.equal(a.cancels(),0)
  a.advance(3500)
  const released=await a.cancel()
  assert(!released.locked)
  assert.equal(released.used,0)
  assert.equal(a.cancels(),1)
  await assert.rejects(a.claim(0),/变化/)
  await a.claim(1)
  await assert.rejects(a.cancel(1),/变化/)
})
test('CNY cap and manual country selection are enforced server side',async t=>{
  assert.equal(limitUSD(1800000,'CNY',7.2),250000)
  const a=await setup(t,{plan:{manual:true,currency:'CNY',cap:'1.80'}})
  assert.deepEqual((await a.view()).countries.map(c=>c.code),['12','16'])
  await assert.rejects(a.claim(0,'36'))
  await a.claim(0,'16')
  assert.equal(a.buys[0].cap,250000)
  assert.equal(a.buys[0].country,'16')
})
test('late cancellation sees SMS first, and revenue reconciles to card price over two days',async t=>{
  const a=await setup(t)
  await a.claim()
  a.advance(10000)
  const done=await a.cancel()
  assert.equal(done.used,1)
  assert.equal(a.cancels(),0)
  for(let i=1;i<3;i++){
    await a.claim(i)
    a.advance(11000)
    await Promise.all([a.view(),a.view(),a.s.tick()])
  }
  assert.equal((await a.view()).used,3)
  assert(!(await a.view()).canUse)
  a.s.admin('expense',{day:'2026-01-02',note:'手续费',amount:.1})
  const {totals,summary,ledger}=a.s.admin('overview',{})
  assert.equal(ledger.length,3)
  assert.equal(totals.sales,1000)
  assert.equal(totals.spend,432)
  assert.equal(summary[0].profit,667-288-10)
  assert.equal(summary[1].sales,333)
})
test('timeout cannot release credit without confirmed refund',async t=>{
  const a=await setup(t,{vendor:{poll:async()=>({state:'waiting'})},cancel:()=>{throw Error('network')}})
  await a.claim()
  a.advance(5000)
  await assert.rejects(a.cancel())
  assert((await a.view()).locked)
  a.advance(1500000)
  assert.equal((await a.view()).state,'review')
  assert.equal((await a.claim(1)).locked,true)
  a.s.admin('resolve',{id:1,state:'fresh',revision:1})
  assert.equal((await a.view()).used,0)
  assert((await a.view()).canUse)
})
for(const mode of ['first','issue'])test('validity starts on '+mode,async t=>{
  const a=await setup(t,{plan:{validity:mode,days:1}})
  a.advance(86400001)
  if(mode==='first'){
    assert.equal((await a.view()).until,null)
    await a.claim()
    a.advance(86400001)
    await a.view()
  }
  assert(!(await a.view()).canUse)
  await assert.rejects(a.claim(mode==='first'?1:0),/过期/)
})
test('no sms within 1 minute auto-refunds and switches number up to 10 times',async t=>{
  const a=await setup(t,{vendor:{poll:async()=>({state:'waiting'})},cancel:async()=>({state:'refunded'})})
  await a.claim()
  assert.equal(a.buys.length,1)
  a.advance(30000)
  let v=await a.view()
  assert.equal(a.buys.length,1)
  assert.equal(v.switches,0)
  for(let i=1;i<=10;i++){
    a.advance(i===1?30000:60000)
    v=await a.view()
    assert.equal(a.buys.length,1+i)
    assert.equal(v.switches,i)
    assert.equal(v.state,'waiting')
  }
  a.advance(60000)
  v=await a.view()
  assert.equal(a.buys.length,11)
  assert.equal(v.switches,10)
  assert.equal(v.state,'waiting')
})
test('manual stop has a 10s buffer and refunds only after it expires',async t=>{
  const a=await setup(t,{vendor:{poll:async()=>({state:'waiting'})},cancel:async()=>({state:'refunded'})})
  await a.claim()
  a.advance(1000)
  const stopped=await a.s.redeem({code:a.code,stop:true,revision:1})
  assert.equal(stopped.state,'waiting')
  assert(stopped.stopAt)
  assert.equal(a.cancels(),0)
  a.advance(9000)
  const still=await a.view()
  assert.equal(still.state,'waiting')
  assert.equal(a.cancels(),0)
  a.advance(2000)
  const after=await a.view()
  assert.equal(a.cancels(),1)
  assert.equal(after.state,'refunded')
  assert.equal(after.locked,false)
  assert.equal(after.used,0)
})
test('manual stop: sms arriving inside the 10s buffer still completes successfully',async t=>{
  let sms=false
  const a=await setup(t,{vendor:{poll:async()=>sms?{state:'done',sms:'111222'}:{state:'waiting'}},cancel:async()=>({state:'refunded'})})
  await a.claim()
  a.advance(1000)
  const stopped=await a.s.redeem({code:a.code,stop:true,revision:1})
  assert.equal(stopped.state,'waiting')
  sms=true
  a.advance(3000)
  const done=await a.view()
  assert.equal(done.state,'done')
  assert.equal(done.used,1)
  assert.equal(a.cancels(),0)
})
test('review order auto-refunds as soon as upstream reports refund',async t=>{
  let refunded=false
  const a=await setup(t,{vendor:{poll:async()=>refunded?{state:'refunded'}:{state:'waiting'}},cancel:()=>{throw Error('network')}})
  await a.claim()
  a.advance(1500000)
  assert.equal((await a.view()).state,'review')
  refunded=true
  a.advance(31000)
  await a.s.tick()
  const after=await a.view()
  assert.equal(after.state,'refunded')
  assert.equal(after.used,0)
  assert.equal(after.locked,false)
})
test('auto switch waits for the provider cancel time when it is later than 1 minute',async t=>{
  let claimAt=0
  const a=await setup(t,{vendor:{poll:async()=>({state:'waiting'}),buy:async()=>({ref:String(Date.now()),phone:'+1 202 555 0148',cost:200000,ttl:1200000,cancelDelay:180000})},cancel:async()=>{if(Date.now()-claimAt<180000)throw Error('too early');return {state:'refunded'}}})
  await a.claim()
  claimAt=Date.now()
  a.advance(61000)
  let v=await a.view()
  assert.equal(a.buys.length,1)
  assert.equal(v.switches,0)
  a.advance(120000)
  v=await a.view()
  assert.equal(a.buys.length,2)
  assert.equal(v.switches,1)
})

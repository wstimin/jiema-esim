import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'

function setup(t){
  let now=Date.parse('2026-01-01T15:59:45Z')
  t.mock.method(Date,'now',()=>now)
  const buys=[],cancels=[],refs=new Map()
  const store=openStore(':memory:',randomBytes(32),()=>({
    directory:async()=>({services:[{code:'chat',name:'聊天'}],countries:[{code:'12',name:'美国'}]}),
    prices:async()=>[{service:'chat',country:'12',stock:50,cost:200000}],
    buy:async b=>{const ref='R'+(buys.length+1);buys.push({ref,...b,at:now});refs.set(ref,{smsAt:null,at:now});return {ref,phone:'+1202555010'+buys.length,cost:200000,ttl:1200000,cancelDelay:60000}},
    poll:async ref=>{const r=refs.get(ref);return r&&r.smsAt!=null&&now>=r.smsAt?{state:'done',sms:'123456'}:{state:'waiting'}},
    // 模拟灰熊：到达 activationCancel（购买后 60 秒）之前取消会被拒
    cancel:async ref=>{const r=refs.get(ref);if(r&&now<r.at+60000)throw new Error('上游暂不允许取消，请稍后再试');cancels.push(ref);return {state:'refunded'}},
    balance:async()=>100, quote:async()=>({stock:10,cost:200000})
  }))
  t.after(()=>store.close())
  store.admin('source',{name:'测试通道',kind:'grizzly',secret:'Test-secret-12345678'})
  return {store,buys,cancels,refs,advance:ms=>now+=ms,now:()=>now}
}
async function prep(t,uses=3){
  const s=setup(t)
  await s.store.admin('directory',{id:1})
  s.store.admin('project',{name:'聊天',enabled:true,regions:[],links:[{pid:1,local:'chat',active:true}]})
  const g=s.store.admin('plan',{name:'手动卡',uses,price:10,mode:'manual',validity:'forever',manual:true,allServices:true,allCountries:true,services:[],countries:[]})
  const code=s.store.admin('issue',{id:g.id,count:1}).codes[0]
  await s.store.redeem({code,claim:true,revision:0,service:'chat',country:''})
  return {...s,code}
}

test('换号缓冲内到码：立即核销 1 次，不换号',async t=>{
  const a=await prep(t)
  const r=await a.store.redeem({code:a.code})
  assert.equal(r.state,'waiting')
  assert.equal(a.buys.length,1)
  await a.store.redeem({code:a.code,switch:true,revision:r.revision})
  assert.ok((await a.store.redeem({code:a.code})).switchAt>0)
  // 5 秒后来码（缓冲 10 秒内）
  a.refs.get(a.buys[0].ref).smsAt=a.now()+5000
  a.advance(5000)
  await a.store.tick()
  const after=await a.store.redeem({code:a.code})
  assert.equal(after.state,'done')
  assert.equal(after.sms,'123456')
  assert.equal(after.used,1)
  assert.equal(a.buys.length,1,'到码后不再换号')
  assert.equal(after.switchAt,null)
})

test('换号 10 秒无码：立刻退回次数并换新号，旧号进待退号队列到点退款',async t=>{
  const a=await prep(t)
  const r=await a.store.redeem({code:a.code})
  await a.store.redeem({code:a.code,switch:true,revision:r.revision})
  // 缓冲期内仍无码
  a.advance(10000)
  await a.store.tick()
  const after=await a.store.redeem({code:a.code})
  assert.equal(after.state,'waiting')
  assert.equal(after.used,0,'旧号没扣次数')
  assert.equal(after.phone,'+12025550102','已换成新号')
  assert.equal(a.buys.length,2)
  assert.equal(after.switchAt,null)
  // 旧号订单进入待退号队列（上游 cancelAt 未到，暂未退）
  const db=a.store
  assert.equal(a.cancels.length,0)
  // 到达可取消时间后自动退号
  a.advance(60000)
  await a.store.tick()
  assert.deepEqual(a.cancels,['R1'])
  const ledger=db.admin('overview',{view:'orders'}).ledger
  assert.equal(ledger.find(o=>o.ref==='R1').state,'refunded')
  // 旧号码只保留在后台订单记录里（前台只展示新号）
  assert.equal(ledger.find(o=>o.ref==='R1').phone,'+12025550101')
  assert.equal(ledger.find(o=>o.ref==='R2').phone,'+12025550102')
  assert.equal(after.phone,'+12025550102')
  assert.ok(!JSON.stringify(after.history).includes('12025550101'),'前台历史不出现旧号码')
})

test('1 次卡也能换号，新号到码后立即核销',async t=>{
  const a=await prep(t,1)
  const r=await a.store.redeem({code:a.code})
  await a.store.redeem({code:a.code,switch:true,revision:r.revision})
  a.advance(10000)
  await a.store.tick()
  const mid=await a.store.redeem({code:a.code})
  assert.equal(mid.state,'waiting')
  assert.equal(mid.used,0)
  assert.equal(a.buys.length,2)
  a.refs.get(a.buys[1].ref).smsAt=a.now()+1000
  a.advance(3500)
  await a.store.tick()
  const done=await a.store.redeem({code:a.code})
  assert.equal(done.state,'done')
  assert.equal(done.sms,'123456')
  assert.equal(done.used,1)
})

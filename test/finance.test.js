import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../store.js'
import {PhoneRejectedError} from '../gpt.js'
import {fakeVendor} from './vendor.mjs'

// 自动接码财务对账：每次扣次都要有收入单，号码成本先按未确认退款计入、退款确认后回冲。
const FX=7.2, PHONE_COST=300000, PHONE_YUAN=216   // $0.30 × 7.2 = ¥2.16 = 216 分
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,ms=3000){
  const end=Date.now()+ms
  for(;;){
    const v=fn()
    if(v)return v
    if(Date.now()>end)throw new Error('等待状态超时')
    await sleep(5)
  }
}

function setup(t,{login,vendor={}}={}){
  const dir=mkdtempSync(join(tmpdir(),'mayu-fin-'))
  const file=join(dir,'t.sqlite')
  const make=()=>({
    directory:async()=>({services:[],countries:[]}),
    prices:async()=>[{service:'chat',country:'12',stock:50,cost:PHONE_COST}],
    buy:async()=>({ref:'R'+Math.random().toString(36).slice(2),phone:'+12025550100',cost:PHONE_COST,ttl:600000,cancelDelay:0}),
    poll:async()=>({state:'done',sms:'验证码 123456'}),
    cancel:async()=>({state:'refunded'}),
    balance:async()=>100,
    quote:async()=>({stock:10,cost:PHONE_COST}),
    ...vendor
  })
  const s=openStore(file,randomBytes(32),make,login)
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{s.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  s.admin('source',{name:'测试通道',kind:'grizzly',secret:'Test-secret-12345678'})
  return {s,db}
}
function enablePhone(s){
  s.admin('settings',{section:'phone',phone_verify:true,phone_service:'chat',phone_cap:'0.5',phone_wait:10,phone_max:5})
}
function autoCard(s,{uses=2,price=100}={}){
  const g=s.admin('plan',{name:'自动卡',uses,price,currency:'USD',cap:0.5,scope:'all',mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  return s.admin('issue',{id:g.id,count:1}).codes[0]
}
const accStatus=(db,id)=>db.prepare('SELECT status FROM auto_accounts WHERE id=?').get(id)?.status
const rows=db=>db.prepare('SELECT state,revenue,spend FROM orders ORDER BY id').all().map(r=>[r.state,r.revenue,r.spend])
const account=(account='a@b.com')=>({account,password:'pw',sms_url:'http://example.com/sms'})

// 对账恒等式：每张卡已入账收入 = 按已用次数分摊的卡面售价；核销笔数 = 已用次数；汇总/按天/分组三方一致。
function reconcile(s,db){
  for(const c of db.prepare('SELECT c.id,c.used,c.sale,g.plan FROM cards c JOIN goods g ON g.id=c.gid').all()){
    const total=c.plan?JSON.parse(c.plan).uses:1
    const rev=db.prepare("SELECT coalesce(sum(revenue),0) r FROM orders WHERE cid=? AND state IN ('done','charged')").get(c.id).r
    const cnt=db.prepare("SELECT count(*) n FROM orders WHERE cid=? AND state IN ('done','charged')").get(c.id).n
    assert.equal(rev,Math.round(c.sale*c.used/total),`卡 #${c.id} 入账收入应等于已用次数分摊的售价`)
    assert.equal(cnt,c.used,`卡 #${c.id} 已用次数必须与入账笔数一致`)
  }
  const ov=s.admin('overview',{})
  const sum=k=>ov.summary.reduce((a,x)=>a+x[k],0)
  assert.equal(sum('sales'),ov.totals.sales)
  assert.equal(sum('count'),ov.totals.count)
  assert.equal(sum('spend'),ov.totals.spend)
  assert.equal(ov.breakdown.reduce((a,x)=>a+x.sales,0),ov.totals.sales)
  assert.equal(ov.breakdown.reduce((a,x)=>a+x.spend,0),ov.totals.spend)
  assert.equal(ov.breakdown.reduce((a,x)=>a+x.count,0),ov.totals.count)
  assert.equal(ov.totals.spend,db.prepare("SELECT coalesce(sum(spend),0) s FROM orders WHERE state IN ('done','charged','cost')").get().s)
  assert.equal(sum('profit'),ov.totals.sales-ov.totals.spend-sum('expense'))
  for(const d of ov.summary)assert.equal(d.profit,d.sales-d.spend-d.expense)
}

test('自动接码成功逐次入账，收入与卡面已用次数对平',async t=>{
  const {s,db}=setup(t,{login:async()=>({tokens:{t:1},code:'ok'})})
  const code=autoCard(s,{uses:2,price:100})
  await s.autoSubmit({code,accounts:[account('a@b.com'),account('b@b.com')]})
  await s.tick()
  await until(()=>db.prepare("SELECT count(*) n FROM auto_accounts WHERE status='done'").get().n===2)
  assert.deepEqual(rows(db),[['done',5000,0],['done',5000,0]])
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,2)
  const ov=s.admin('overview',{})
  assert.equal(ov.totals.count,2)
  assert.equal(ov.totals.sales,10000)
  assert.equal(ov.totals.spend,0)
  reconcile(s,db)
})

test('自动接码待确认：用户继续的首次扣次与重试成功都入账，合计等于整卡售价',async t=>{
  let calls=0
  const login=async()=>{if(++calls===1)throw new PhoneRejectedError({id:1},400,'bad');return {tokens:{t:1},code:'ok'}}
  const {s,db}=setup(t,{login})
  const code=autoCard(s,{uses:2,price:100})
  const r=await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>accStatus(db,1)==='confirm')
  await s.autoConfirm({job_id:r.job_id,token:r.token,account_id:1,action:'continue'})
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,1)
  assert.deepEqual(rows(db),[['charged',5000,0]])
  await s.tick()
  await until(()=>accStatus(db,1)==='done')
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,2)
  assert.deepEqual(rows(db),[['charged',5000,0],['done',5000,0]])
  const receipt=s.autoJob(r.job_id,r.token)
  assert.equal(receipt.billing.debited,2)
  assert.equal(receipt.billing.exact,true)
  assert.equal(receipt.accounts[0].billing.debited,2)
  const ov=s.admin('overview',{})
  assert.equal(ov.totals.count,2)
  assert.equal(ov.totals.sales,10000)
  reconcile(s,db)
})

test('自动接码待确认：用户取消的扣次同样入账，不再出现扣了次数却零收入',async t=>{
  const login=async()=>{throw new PhoneRejectedError({id:1},400,'bad')}
  const {s,db}=setup(t,{login})
  const code=autoCard(s,{uses:2,price:100})
  const r=await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>accStatus(db,1)==='confirm')
  await s.autoConfirm({job_id:r.job_id,token:r.token,account_id:1,action:'cancel'})
  assert.equal(accStatus(db,1),'failed')
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,1)
  assert.deepEqual(rows(db),[['charged',5000,0]])
  const ov=s.admin('overview',{})
  assert.equal(ov.totals.count,1)
  assert.equal(ov.totals.sales,5000)
  assert.equal(ov.totals.spend,0)
  reconcile(s,db)
})

test('收到验证码即扣 1 次；同卡没有空余次数（都被在途账号预留）时不再进入待确认',async t=>{
  let release
  const gate=new Promise(r=>{release=r})
  const login=async({email})=>{
    if(email==='a@b.com')throw new PhoneRejectedError({id:1},400,'bad')
    await gate
    return {tokens:{t:1},code:'ok'}
  }
  const {s,db}=setup(t,{login})
  const code=autoCard(s,{uses:3,price:100})
  await s.autoSubmit({code,accounts:[account('a@b.com'),account('b@b.com'),account('c@b.com')]})
  await s.tick()
  await until(()=>accStatus(db,1)==='failed'&&accStatus(db,2)==='processing')
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,1,'收到验证码立即扣 1 次')
  assert.deepEqual(rows(db),[['charged',3333,0]])
  assert.equal(accStatus(db,1),'failed','没有空余次数时直接结束，不再进入待确认')
  release()
  await until(()=>db.prepare("SELECT count(*) n FROM auto_accounts WHERE status='done'").get().n===2)
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,3)
  const ledger=rows(db)
  assert.deepEqual(ledger.map(x=>x[0]),['charged','done','done'])
  assert.equal(ledger.reduce((a,x)=>a+x[1],0),10000)
  reconcile(s,db)
})

test('自动接码手机号成本：成功单计入实际成本；待退款先计入，退款确认后回冲',async t=>{
  let releaseCancel
  const cancelGate=new Promise(r=>{releaseCancel=r})
  let calls=0
  const login=async({phone})=>{
    calls++
    const num=await phone.buy(0)
    const code=await phone.waitCode(num)
    if(calls===1){await phone.fail(num.id,'验证码验证失败');throw new PhoneRejectedError(num,400,'bad')}
    await phone.done(num.id,code)
    return {tokens:{t:1},code:'ok'}
  }
  const {s,db}=setup(t,{login,vendor:{cancel:async()=>{await cancelGate;return {state:'refunded'}}}})
  enablePhone(s)
  const code=autoCard(s,{uses:2,price:100})
  const r=await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>accStatus(db,1)==='confirm')
  assert.equal(db.prepare('SELECT state FROM phone_orders WHERE id=1').get().state,'to_refund')
  await s.autoConfirm({job_id:r.job_id,token:r.token,account_id:1,action:'continue'})
  // 退款尚未确认：待退款号码先按实际支出计入已扣次订单
  assert.deepEqual(rows(db),[['charged',5000,PHONE_YUAN]])
  await s.tick()
  await until(()=>accStatus(db,1)==='done')
  assert.deepEqual(rows(db),[['charged',5000,PHONE_YUAN],['done',5000,PHONE_YUAN]])
  let ov=s.admin('overview',{})
  assert.equal(ov.totals.sales,10000)
  assert.equal(ov.totals.spend,PHONE_YUAN*2)
  assert.equal(ov.totals.count,2)
  releaseCancel()
  await until(()=>db.prepare('SELECT state FROM phone_orders WHERE id=1').get().state==='refunded')
  // 上游确认退款：只回冲对应订单，成功单的实际成本保留
  assert.deepEqual(rows(db),[['charged',5000,0],['done',5000,PHONE_YUAN]])
  ov=s.admin('overview',{})
  assert.equal(ov.totals.sales,10000)
  assert.equal(ov.totals.spend,PHONE_YUAN)
  assert.equal(ov.totals.count,2)
  reconcile(s,db)
})

test('自动接码退款失败：号码成本保留在已扣次订单上，不被漏记',async t=>{
  const login=async({phone})=>{
    const num=await phone.buy(0)
    const code=await phone.waitCode(num)
    await phone.fail(num.id,'验证码验证失败')
    throw new PhoneRejectedError(num,400,'bad')
  }
  const {s,db}=setup(t,{login,vendor:{cancel:async()=>{throw new Error('上游拒绝退款')}}})
  enablePhone(s)
  const code=autoCard(s,{uses:2,price:100})
  const r=await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>accStatus(db,1)==='confirm')
  await s.autoConfirm({job_id:r.job_id,token:r.token,account_id:1,action:'cancel'})
  assert.deepEqual(rows(db),[['charged',5000,PHONE_YUAN]])
  db.prepare('UPDATE phone_orders SET tries=59,last=0').run()
  await s.tick()
  await until(()=>db.prepare('SELECT state FROM phone_orders WHERE id=1').get().state==='no_refund')
  assert.deepEqual(rows(db),[['charged',5000,PHONE_YUAN]])
  const ov=s.admin('overview',{})
  assert.equal(ov.totals.sales,5000)
  assert.equal(ov.totals.spend,PHONE_YUAN)
  assert.equal(ov.totals.count,1)
  assert.equal(ov.summary.reduce((a,x)=>a+x.profit,0),5000-PHONE_YUAN)
  reconcile(s,db)
})

test('自动接码手机验证通过后账号失败：记零收入成本单，不计次数与收入',async t=>{
  const login=async({phone})=>{
    const num=await phone.buy(0)
    const code=await phone.waitCode(num)
    await phone.done(num.id,code)
    throw new Error('换取令牌失败')
  }
  const {s,db}=setup(t,{login})
  enablePhone(s)
  const code=autoCard(s,{uses:2,price:100})
  await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>accStatus(db,1)==='failed')
  assert.deepEqual(rows(db),[['cost',0,PHONE_YUAN]])
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,0)
  const ov=s.admin('overview',{})
  assert.equal(ov.totals.count,0)
  assert.equal(ov.totals.sales,0)
  assert.equal(ov.totals.spend,PHONE_YUAN)
  assert.equal(ov.summary.reduce((a,x)=>a+x.profit,0),-PHONE_YUAN)
  reconcile(s,db)
})

test('自动接码未等到验证码就异常：等待中号码转入退款并计入成本，退款后回冲为 0',async t=>{
  let releaseCancel
  const cancelGate=new Promise(r=>{releaseCancel=r})
  const login=async({phone})=>{await phone.buy(0);throw new Error('提交手机号网络错误')}
  const {s,db}=setup(t,{login,vendor:{cancel:async()=>{await cancelGate;return {state:'refunded'}}}})
  enablePhone(s)
  const code=autoCard(s,{uses:2,price:100})
  await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>accStatus(db,1)==='failed')
  assert.equal(db.prepare('SELECT state FROM phone_orders WHERE id=1').get().state,'to_refund')
  assert.deepEqual(rows(db),[['cost',0,PHONE_YUAN]])
  await s.tick()
  releaseCancel()
  await until(()=>db.prepare('SELECT state FROM phone_orders WHERE id=1').get().state==='refunded')
  assert.deepEqual(rows(db),[['cost',0,0]])
  const ov=s.admin('overview',{})
  assert.equal(ov.totals.count,0)
  assert.equal(ov.totals.sales,0)
  assert.equal(ov.totals.spend,0)
  reconcile(s,db)
})

test('取消自动接码作业：已收到验证码的待确认账号已扣 1 次，号码成本随退款回冲',async t=>{
  let releaseCancel
  const cancelGate=new Promise(r=>{releaseCancel=r})
  const login=async({phone})=>{
    const num=await phone.buy(0)
    const code=await phone.waitCode(num)
    await phone.fail(num.id,'验证码验证失败')
    throw new PhoneRejectedError(num,400,'bad')
  }
  const {s,db}=setup(t,{login,vendor:{cancel:async()=>{await cancelGate;return {state:'refunded'}}}})
  enablePhone(s)
  const code=autoCard(s,{uses:2,price:100})
  const r=await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>accStatus(db,1)==='confirm')
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,1,'收到验证码即扣 1 次')
  assert.deepEqual(rows(db),[['charged',5000,PHONE_YUAN]])
  await s.autoCancel({job_id:r.job_id,token:r.token})
  assert.equal(accStatus(db,1),'failed')
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,1,'整单取消不再重复扣')
  assert.deepEqual(rows(db),[['charged',5000,PHONE_YUAN]])
  await s.tick()
  releaseCancel()
  await until(()=>db.prepare('SELECT state FROM phone_orders WHERE id=1').get().state==='refunded')
  assert.deepEqual(rows(db),[['charged',5000,0]])
  reconcile(s,db)
})

test('手动接码与自动接码混合：同一账本对账，汇总与分组一致',async t=>{
  let now=Date.now()
  const clock=t.mock.method(Date,'now',()=>now)
  const vendor=fakeVendor()
  const dir=mkdtempSync(join(tmpdir(),'mayu-fin-'))
  const file=join(dir,'t.sqlite')
  const s=openStore(file,randomBytes(32),()=>({...vendor,
    buy:async()=>({ref:'1',phone:'+12025550100',cost:200000,ttl:600000,cancelDelay:0}),
    poll:async()=>({state:'done',sms:'验证码 123456'}),
    cancel:async()=>({state:'refunded'})}),async()=>({tokens:{t:1},code:'ok'}))
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{s.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  s.admin('source',{name:'测试通道',kind:'grizzly',secret:'Test-secret-12345678'})
  await s.admin('directory',{id:1})
  s.admin('project',{name:'chat',enabled:true,regions:[],links:[{pid:1,local:'chat',active:true}]})
  // 手动卡：2 次，售价 30 元；单次成本 $0.20×7.2=¥1.44=144 分
  const mg=s.admin('plan',{pid:1,uses:2,validity:'forever',services:['chat'],allCountries:true,currency:'USD',price:30,cap:'0.26',name:'手动卡'})
  const mcode=s.admin('issue',{id:mg.id,count:1}).codes[0]
  await s.redeem({code:mcode,inspect:true,service:'chat'})
  await s.redeem({code:mcode,claim:true,service:'chat',country:'',revision:0})
  now+=11000 // 跳过手动单 9.5 秒的轮询节流
  const done=await s.redeem({code:mcode})
  assert.equal(done.used,1)
  clock.mock.restore()
  // 自动卡：2 次，售价 100 元
  const acode=autoCard(s,{uses:2,price:100})
  await s.autoSubmit({code:acode,accounts:[account()]})
  await s.tick()
  await until(()=>db.prepare("SELECT count(*) n FROM auto_accounts WHERE status='done'").get().n===1)
  const ov=s.admin('overview',{})
  assert.equal(ov.totals.count,2)
  assert.equal(ov.totals.sales,1500+5000)
  assert.equal(ov.totals.spend,144)
  assert.equal(ov.summary.reduce((a,x)=>a+x.profit,0),6500-144)
  const byProject=Object.fromEntries(ov.breakdown.map(x=>[x.project,[x.count,x.sales,x.spend]]))
  assert.deepEqual(byProject['chat'],[1,1500,144])
  assert.deepEqual(byProject['自动接码'],[1,5000,0])
  reconcile(s,db)
})

test('任务结算中途失败会撤销扣次与收入，标记待核对且不再重复入账',async t=>{
  const {s,db}=setup(t,{login:async()=>({tokens:{},code:''})})
  const code=autoCard(s,{uses:2,price:100})
  const r=await s.autoSubmit({code,accounts:[account()]})
  db.exec("CREATE TRIGGER interrupt_done BEFORE UPDATE OF status ON auto_accounts WHEN NEW.status='done' BEGIN SELECT RAISE(ABORT,'synthetic ledger error'); END")
  await s.tick()
  await until(()=>accStatus(db,1)==='failed')
  const receipt=s.autoJob(r.job_id,r.token)
  assert.equal(receipt.cardUsed,0)
  assert.equal(receipt.cardInflight,0)
  assert.equal(receipt.billing.review,1)
  assert.equal(receipt.billing.exact,false)
  assert.equal(receipt.status,'done')
  assert.equal(receipt.fail,1)
  assert.deepEqual(rows(db),[])
  assert.equal(s.adminAutoJobs({}).jobs[0].billing.review,1)
  db.exec('DROP TRIGGER interrupt_done')
  await s.tick()
  assert.deepEqual(rows(db),[])
})

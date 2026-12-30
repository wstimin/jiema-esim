import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'
import {fakeVendor} from './vendor.mjs'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,ms=3000){
  const end=Date.now()+ms
  for(;;){const v=fn();if(v)return v;if(Date.now()>end)throw new Error('等待状态超时');await sleep(5)}
}

// ---------- 按国家接码价区间 ----------
function bandFixture(t,tiers){
  const log=[]
  const store=openStore(':memory:',randomBytes(32),p=>{
    const mock=fakeVendor()
    return {
      directory:async()=>({services:[{code:'mail',name:'邮箱'}],countries:[{code:'12',name:'美国'}]}),
      prices:async()=>tiers.map(x=>({...x})),
      buy:async b=>{log.push(['buy',b.service,b.country,b.cap]);return {...await mock.buy({country:'12'}),cost:200000}},
      poll:async ref=>mock.poll(ref),
      cancel:async ref=>mock.cancel(ref)
    }
  })
  t.after(()=>store.close())
  const admin=(action,b={})=>store.admin(action,b)
  admin('source',{kind:'grizzly',name:'通道1',secret:'test'})
  return {store,admin,log}
}
const CARD={uses:3,price:15,cap:0.35,currency:'USD',name:'三次卡',count:1,validity:'forever',manual:true,allServices:true,allCountries:true}

test('项目按国家设接码价区间：区间外的档位不选，区间内取最低，下单上限跟着收窄',async t=>{
  const tiers=[{service:'mail',country:'12',stock:5,cost:50000},{service:'mail',country:'12',stock:5,cost:200000},{service:'mail',country:'12',stock:5,cost:400000}]
  const {store,admin,log}=bandFixture(t,tiers)
  await admin('directory',{id:1})
  const proj=admin('project',{name:'邮箱',enabled:true,regions:['12'],bands:{'12':{min:0.1,max:0.3}},links:[{pid:1,local:'mail',active:true}]})
  const [code]=admin('createCards',CARD).codes
  const view=await store.redeem({code,inspect:true,service:'mail'})
  // 只剩 0.20 这一档有资格：库存 5，而不是三档合计 15
  assert.equal(view.countries.length,1)
  assert.equal(view.countries[0].stock,5)
  await store.redeem({code,claim:true,revision:0,service:'mail',country:'12'})
  // 0.05 被下限挡掉、0.40 被上限挡掉；下单传给上游的最高价取 min(0.35, 0.30)=0.30
  assert.deepEqual(log[0],['buy','mail','12',300000])
  assert.ok(proj.id)
})

test('只设下限时只挡掉低于下限的档位',async t=>{
  const tiers=[{service:'mail',country:'12',stock:5,cost:50000},{service:'mail',country:'12',stock:5,cost:200000},{service:'mail',country:'12',stock:5,cost:400000}]
  const {store,admin,log}=bandFixture(t,tiers)
  await admin('directory',{id:1})
  admin('project',{name:'邮箱',enabled:true,regions:['12'],bands:{'12':{min:0.1,max:0}},links:[{pid:1,local:'mail',active:true}]})
  const [code]=admin('createCards',CARD).codes
  const view=await store.redeem({code,inspect:true,service:'mail'})
  // 0.05 被下限挡掉；0.40 超过套餐采购上限 0.35 本来就不选；只剩 0.20 一档
  assert.equal(view.countries[0].stock,5)
  await store.redeem({code,claim:true,revision:0,service:'mail',country:'12'})
  assert.deepEqual(log[0],['buy','mail','12',350000])
})

test('接码价区间下限高于上限会被拒绝',async t=>{
  const {admin}=bandFixture(t,[{service:'mail',country:'12',stock:5,cost:200000}])
  await admin('directory',{id:1})
  assert.throws(()=>admin('project',{name:'邮箱',enabled:true,regions:['12'],bands:{'12':{min:0.3,max:0.1}},links:[{pid:1,local:'mail',active:true}]}),/下限不能高于上限/)
  assert.throws(()=>admin('project',{name:'邮箱',enabled:true,regions:['12'],bands:{'12':{min:-1,max:0.1}},links:[{pid:1,local:'mail',active:true}]}),/非负/)
})

// ---------- 资源并发 ----------
function autoPrep(s){
  s.admin('source',{name:'测试通道',kind:'grizzly',secret:'Test-secret-12345678'})
  s.admin('settings',{section:'phone',phone_verify:true,phone_service:'chat',phone_cap:'0.5',phone_wait:10,phone_max:5})
  const g=s.admin('plan',{name:'自动卡',uses:2,price:100,currency:'USD',cap:0.5,scope:'all',mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  return s.admin('issue',{id:g.id,count:1}).codes[0]
}

test('后台可设并发数，作业返回资源/进行中/空闲/排队',async t=>{
  const s=openStore(':memory:',randomBytes(32),()=>fakeVendor(),async({getCode})=>{const c=await getCode();return {tokens:{t:1},code:c}})
  t.after(()=>s.close())
  s.admin('settings',{section:'concurrency',auto_concurrency:5,tools_concurrency:2})
  const ov=s.admin('overview',{})
  assert.equal(ov.auto_concurrency,5)
  assert.equal(ov.tools_concurrency,2)
  // 越界被夹到 1 至 20，非法值回到默认 3
  s.admin('settings',{section:'concurrency',auto_concurrency:99,tools_concurrency:'x'})
  assert.equal(s.admin('overview',{}).auto_concurrency,20)
  assert.equal(s.admin('overview',{}).tools_concurrency,3)
  s.admin('settings',{section:'concurrency',auto_concurrency:5,tools_concurrency:2})

  const code=autoPrep(s)
  const v=await s.autoValidate({code})
  assert.equal(v.stats.resources,5)
  assert.equal(v.stats.running,0)
  assert.equal(v.stats.free,5)
  assert.equal(v.stats.queued,0)

  const r=await s.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw'}]})
  await s.tick()
  await until(()=>s.autoJob(r.job_id,r.token).accounts[0].status==='need_code')
  const job=s.autoJob(r.job_id,r.token)
  assert.equal(job.stats.resources,5)
  assert.equal(job.stats.running,0)      // 等待验证码让出名额
  assert.equal(job.stats.needCode,1)
  assert.equal(job.stats.queued,0)
  assert.equal(job.stats.free,5)
  assert.equal((await s.autoValidate({code})).stats.needCode,1)
  await s.autoCancel({job_id:r.job_id,token:r.token})
})

test('账号工具并发数可设，作业返回统计',async t=>{
  const s=openStore(':memory:',randomBytes(32),()=>fakeVendor(),async()=>({tokens:{t:1},code:'ok'}))
  t.after(()=>s.close())
  s.admin('settings',{section:'concurrency',auto_concurrency:3,tools_concurrency:4})
  s.admin('toolsSettings',{enabled:'on',price:'0'})
  const out=await s.toolsSubmit({kind:'2fa',accounts:[{email:'a@b.com',password:'pw'}]})
  const job=s.toolsJob(out.job_id,out.token)
  assert.equal(job.stats.resources,4)
  assert.equal(typeof job.stats.running,'number')
  assert.equal(typeof job.stats.free,'number')
  assert.equal(typeof job.stats.queued,'number')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'
import {fakeVendor} from './vendor.mjs'
import {Declined} from '../providers.js'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,ms=3000){
  const end=Date.now()+ms
  for(;;){const v=fn();if(v)return v;if(Date.now()>end)throw new Error('等待状态超时');await sleep(5)}
}

// ---------- 全局价格区间 ----------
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
const CARD={uses:3,price:15,name:'三次卡',count:1,validity:'forever',manual:true,allServices:true,allCountries:true}

test('上游手动价格区间：区间外的档位不选，区间内取最低，下单上限锁到最低档',async t=>{
  const tiers=[{service:'mail',country:'12',stock:5,cost:50000},{service:'mail',country:'12',stock:5,cost:200000},{service:'mail',country:'12',stock:5,cost:400000}]
  const {store,admin,log}=bandFixture(t,tiers)
  await admin('directory',{id:1})
  admin('project',{name:'邮箱',enabled:true,regions:['12'],links:[{pid:1,local:'mail',active:true}]})
  admin('source',{id:1,name:'通道1',kind:'grizzly',price_manual_min:'0.1',price_manual_max:'0.3'})
  const [code]=admin('createCards',CARD).codes
  const view=await store.redeem({code,inspect:true,service:'mail'})
  // 只剩 0.20 这一档有资格：库存 5，而不是三档合计 15
  assert.equal(view.countries.length,1)
  assert.equal(view.countries[0].stock,5)
  await store.redeem({code,claim:true,revision:0,service:'mail',country:'12'})
  // 0.05 被下限挡掉、0.40 被上限挡掉；下单上限锁到最低档 0.20
  assert.deepEqual(log[0],['buy','mail','12',200000])
})

test('上游手动价格区间只设下限时只挡掉低于下限的档位，上限不限',async t=>{
  const tiers=[{service:'mail',country:'12',stock:5,cost:50000},{service:'mail',country:'12',stock:5,cost:200000},{service:'mail',country:'12',stock:5,cost:400000}]
  const {store,admin,log}=bandFixture(t,tiers)
  await admin('directory',{id:1})
  admin('project',{name:'邮箱',enabled:true,regions:['12'],links:[{pid:1,local:'mail',active:true}]})
  admin('source',{id:1,name:'通道1',kind:'grizzly',price_manual_min:'0.1'})
  const [code]=admin('createCards',CARD).codes
  const view=await store.redeem({code,inspect:true,service:'mail'})
  // 0.05 被下限挡掉；0.20 和 0.40 都在区间内
  assert.equal(view.countries[0].stock,10)
  await store.redeem({code,claim:true,revision:0,service:'mail',country:'12'})
  // 区间内最低档是 0.20，下单上限锁到 0.20 而不是整个区间
  assert.deepEqual(log[0],['buy','mail','12',200000])
})

test('上游价格区间下限高于上限或格式有误会被拒绝，留空即清除',async t=>{
  const {admin}=bandFixture(t,[{service:'mail',country:'12',stock:5,cost:200000}])
  await admin('directory',{id:1})
  assert.throws(()=>admin('source',{id:1,name:'通道1',kind:'grizzly',price_manual_min:'0.3',price_manual_max:'0.1'}),/下限不能高于上限/)
  assert.throws(()=>admin('source',{id:1,name:'通道1',kind:'grizzly',price_auto_min:'0.3',price_auto_max:'0.1'}),/下限不能高于上限/)
  assert.throws(()=>admin('source',{id:1,name:'通道1',kind:'grizzly',price_manual_min:'-1'}),/格式有误/)
  assert.throws(()=>admin('source',{id:1,name:'通道1',kind:'grizzly',price_auto_max:'abc'}),/格式有误/)
  admin('source',{id:1,name:'通道1',kind:'grizzly',price_manual_min:'0.1',price_manual_max:'0.3'})
  let ov=admin('overview',{}).sources[0]
  assert.equal(ov.price_manual_min,'0.1')
  assert.equal(ov.price_manual_max,'0.3')
  // 留空即清除
  admin('source',{id:1,name:'通道1',kind:'grizzly',price_manual_min:'',price_manual_max:''})
  assert.equal(admin('overview',{}).sources[0].price_manual_max,null)
})

test('自动接码价格区间：按上游单独过滤手机号报价，留空不限',async t=>{
  const tiers=[{service:'chat',country:'12',stock:5,cost:50000},{service:'chat',country:'12',stock:5,cost:300000},{service:'chat',country:'12',stock:5,cost:600000}]
  const buys=[]
  const store=openStore(':memory:',randomBytes(32),()=>{
    const mock=fakeVendor()
    return {
      directory:async()=>({services:[{code:'chat',name:'聊天'}],countries:[{code:'12',name:'美国'}]}),
      prices:async()=>tiers.map(x=>({...x})),
      buy:async b=>{buys.push(b);return {...await mock.buy({country:'12'}),cost:300000}},
      poll:async()=>({state:'done',sms:'验证码 123456'}),
      cancel:async ref=>mock.cancel(ref)
    }
  },async({phone})=>{
    const num=await phone.buy(0)
    const code=await phone.waitCode(num)
    await phone.done(num.id,code)
    return {tokens:{t:1},code:'ok'}
  })
  t.after(()=>store.close())
  store.admin('source',{name:'测试通道',kind:'grizzly',secret:'Test-secret-12345678'})
  store.admin('settings',{section:'phone',phone_verify:true,phone_service:'chat',phone_wait:10,phone_max:5})
  const g=store.admin('plan',{name:'自动卡',uses:2,price:100,mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const code=store.admin('issue',{id:g.id,count:1}).codes[0]
  // 该上游自动价格区间留空 = 不限：最便宜的 0.05 档被选中
  const r=await store.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw'}]})
  await store.tick()
  await until(()=>store.autoJob(r.job_id,r.token).accounts[0].status!=='pending'&&store.autoJob(r.job_id,r.token).accounts[0].status!=='processing')
  assert.equal(buys.length,1)
  assert.equal(buys[0].cap,99999000000)
  // 该上游自动区间下限 0.1、上限 0.4：0.05 被下限挡掉，只剩 0.30；上限锁到 0.40
  store.admin('source',{id:1,name:'测试通道',kind:'grizzly',price_auto_min:'0.1',price_auto_max:'0.4'})
  const g2=store.admin('plan',{name:'自动卡2',uses:2,price:100,mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const code2=store.admin('issue',{id:g2.id,count:1}).codes[0]
  const r2=await store.autoSubmit({code:code2,accounts:[{account:'c@b.com',password:'pw'}]})
  await store.tick()
  await until(()=>store.autoJob(r2.job_id,r2.token).accounts[0].status==='done')
  assert.equal(buys.length,2)
  assert.equal(buys[1].cap,400000)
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

test('下单从最低档开始，没号时逐档往上试',async t=>{
  const tiers=[{service:'mail',country:'12',stock:5,cost:50000},{service:'mail',country:'12',stock:5,cost:200000},{service:'mail',country:'12',stock:5,cost:400000}]
  const caps=[]
  const store=openStore(':memory:',randomBytes(32),()=>{
    const mock=fakeVendor()
    return {
      directory:async()=>({services:[{code:'mail',name:'邮箱'}],countries:[{code:'12',name:'美国'}]}),
      prices:async()=>tiers.map(x=>({...x})),
      buy:async b=>{caps.push(b.cap);if(b.cap<400000)throw new Declined('当前库存不足或成本超过上限');return {...await mock.buy({country:'12'}),cost:400000}},
      poll:async ref=>mock.poll(ref),
      cancel:async ref=>mock.cancel(ref)
    }
  })
  t.after(()=>store.close())
  store.admin('source',{kind:'grizzly',name:'通道1',secret:'test'})
  await store.admin('directory',{id:1})
  store.admin('project',{name:'邮箱',enabled:true,regions:['12'],links:[{pid:1,local:'mail',active:true}]})
  store.admin('source',{id:1,name:'通道1',kind:'grizzly',price_manual_min:'0.1',price_manual_max:'0.5'})
  const [code]=store.admin('createCards',CARD).codes
  const r=await store.redeem({code,claim:true,revision:0,service:'mail',country:'12'})
  assert.deepEqual(caps,[200000,400000],'先按最低档 0.20 下单，上游没号再升到 0.40')
  assert.equal(r.state,'waiting')
  assert.equal(store.admin('overview',{view:'orders'}).ledger[0].cost,400000)
})

test('换号时原国家没货自动换同项目其他国家',async t=>{
  let now=Date.parse('2026-01-01T15:59:45Z')
  t.mock.method(Date,'now',()=>now)
  let stock12=true
  const store=openStore(':memory:',randomBytes(32),()=>{
    const mock=fakeVendor()
    return {
      directory:async()=>({services:[{code:'chat',name:'聊天'}],countries:[{code:'12',name:'美国'},{code:'16',name:'英国'}]}),
      prices:async()=>[
        ...(stock12?[{service:'chat',country:'12',stock:5,cost:200000}]:[]),
        {service:'chat',country:'16',stock:5,cost:150000}
      ],
      buy:async b=>{const x=await mock.buy({country:b.country});return {...x,cost:b.country==='16'?150000:200000}},
      poll:async()=>({state:'waiting'}),
      cancel:async ref=>mock.cancel(ref)
    }
  })
  t.after(()=>store.close())
  store.admin('source',{kind:'grizzly',name:'通道1',secret:'test'})
  await store.admin('directory',{id:1})
  store.admin('project',{name:'聊天',enabled:true,regions:[],links:[{pid:1,local:'chat',active:true}]})
  const [code]=store.admin('createCards',{...CARD,manual:true}).codes
  // 用户选美国：第一次取到美国号
  const r=await store.redeem({code,claim:true,revision:0,service:'chat',country:'12'})
  assert.equal(r.state,'waiting')
  assert.match(r.phone,/^\+1 202/)
  // 美国没货后点取消并换号：自动换到英国号，不用用户重新选
  stock12=false
  await store.redeem({code,switch:true,revision:r.revision})
  now+=61000 // 超过 60 秒报价缓存，换号时重新拉价发现美国没货
  await store.tick()
  const cur=await store.redeem({code})
  assert.equal(cur.state,'waiting')
  assert.match(cur.phone,/^\+44/,'自动换到同项目的其他国家')
  assert.equal(cur.used,0)
})

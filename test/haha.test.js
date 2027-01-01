import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'
import {hahaAdapter} from '../providers.js'

// 模拟 haha66.space REST API v1：一个 Key 下按渠道钱包独立记次
function fakeHaha(t,initial={international:10,us:5}){
  let now=Date.parse('2026-01-01T12:00:00Z')
  t.mock.method(Date,'now',()=>now)
  const wallets=new Map()
  for(const [channel,available] of Object.entries(initial))
    wallets.set(channel,{channel,channelLabel:channel==='us'?'美国实卡通道':channel==='international'?'国际随机高稳通道':channel+'通道',quota:available,used:0,available})
  const orders=new Map(),cdks=new Map(),calls=[],topups=[],ctl={auto:false}
  let seq=0
  const json=(status,data)=>({ok:status<400,status,json:async()=>data})
  const list=()=>[...wallets.values()].map(w=>({...w}))
  async function fetchImpl(url,init={}){
    const u=new URL(url),method=init.method||'GET',path=u.pathname.replace(/^\/api\/v1/,'')
    const body=init.body?JSON.parse(init.body):{}
    calls.push([method,path,body])
    if((init.headers?.Authorization||'')!=='Bearer sk-haha-test')return json(401,{ok:false,error:'缺少鉴权'})
    if(method==='GET'&&path==='/balance')return json(200,{ok:true,now,wallets:list(),card:list()[0]})
    if(method==='POST'&&path==='/topup'){
      const cdk=String(body.cdk||'')
      const item=cdks.get(cdk)
      if(!item)return json(404,{ok:false,error:'CDK 无效或已使用'})
      cdks.delete(cdk);topups.push([cdk,item.channel])
      const w=wallets.get(item.channel)||{channel:item.channel,channelLabel:item.channel+'通道',quota:0,used:0,available:0}
      w.quota+=item.count;w.available+=item.count;wallets.set(item.channel,w)
      return json(200,{ok:true,added:item.count,wallets:list()})
    }
    if(method==='POST'&&path==='/sms/acquire'){
      const channel=String(body.channel||'international')
      const w=wallets.get(channel)
      if(!w||w.available<=0)return json(409,{ok:false,error:'可用次数不足'})
      w.available--;w.used++
      const id='msms_'+(++seq)
      const order={id,state:'waiting_sms',channel,phone:'+1202555'+(1000+seq),smsCode:'',expiresAt:now+600000,replaceAvailableAt:now+60000,createdAt:now,error:''}
      if(ctl.auto){order.state='received';order.smsCode='验证码 123456'}
      orders.set(id,order)
      return json(200,{ok:true,order:{...order}})
    }
    const m=/^\/sms\/orders\/([^/]+)(?:\/(cancel|complete|replace))?$/.exec(path)
    if(m){
      const order=orders.get(decodeURIComponent(m[1]))
      if(!order)return json(404,{ok:false,error:'订单不存在'})
      if(method==='GET'&&!m[2])return json(200,{ok:true,order:{...order}})
      if(method==='POST'&&m[2]==='cancel'){
        if(now<order.replaceAvailableAt)return json(429,{ok:false,error:'操作过频或冷却中'})
        if(order.state!=='waiting_sms'&&order.state!=='acquiring')return json(409,{ok:false,error:'订单状态不允许取消'})
        order.state='cancelled'
        const w=wallets.get(order.channel);w.available++;w.used--
        return json(200,{ok:true,order:{...order}})
      }
      if(method==='POST'&&m[2]==='complete'){order.state='completed';return json(200,{ok:true})}
    }
    return json(404,{ok:false,error:'接口不存在'})
  }
  return {fetchImpl,wallets,orders,cdks,topups,calls,ctl,advance:ms=>now+=ms,now:()=>now,
    receive(id,code='123456'){const o=orders.get(id);o.smsCode=code;o.state='received'}}
}

function openHaha(t,api){
  const store=openStore(':memory:',randomBytes(32),p=>{
    if(p.kind!=='haha')throw new Error('unexpected provider '+p.kind)
    return hahaAdapter(p,api.fetchImpl)
  })
  t.after(()=>store.close())
  return store
}

const CFG={key:'sk-haha-test',cost:'0.10',costs:{us:'0.35'},threshold:20,cdks:[]}
async function setup(t,api,cfg={...CFG}){
  const store=openHaha(t,api)
  const admin=(a,b={})=>store.admin(a,b)
  admin('source',{kind:'haha',name:'haha通道',url:'https://haha66.space/api/v1',priority:100,secret:JSON.stringify(cfg)})
  await admin('directory',{id:1})
  admin('project',{name:'随机接码',enabled:true,regions:[],links:[{pid:1,local:'haha',active:true}]})
  const g=admin('plan',{name:'haha卡',uses:3,price:10,mode:'manual',validity:'forever',manual:true,allServices:true,allCountries:true,services:[],countries:[]})
  const code=admin('issue',{id:g.id,count:1}).codes[0]
  return {store,admin,code}
}

test('haha 渠道目录、取号、收码与成本按渠道记账',async t=>{
  const api=fakeHaha(t)
  const {store,admin,code}=await setup(t,api)
  const view=await store.redeem({code,inspect:true,service:'haha'})
  assert.equal(view.services.length,1)
  assert.equal(view.services[0].code,'haha')
  assert.deepEqual(view.countries.map(c=>c.code).sort(),['haha:international','haha:us'])
  // 选择美国实卡渠道
  const r=await store.redeem({code,claim:true,revision:view.revision,service:'haha',country:'haha:us'})
  assert.equal(r.state,'waiting')
  assert.match(r.phone,/^\+1202555/)
  assert.equal(api.calls.filter(c=>c[1]==='/sms/acquire').at(-1)[2].channel,'us')
  // 收码后自动完成上游订单并核销 1 次
  const order=[...api.orders.values()][0]
  api.receive(order.id,'654321')
  api.advance(4000)
  await store.tick()
  const done=await store.redeem({code})
  assert.equal(done.state,'done')
  assert.equal(done.sms,'654321')
  assert.equal(done.used,1)
  assert.equal(api.orders.get(order.id).state,'completed','收到验证码后自动释放持号槽位')
  // 成本按所选渠道：美国实卡 0.35 美元
  const ledger=admin('overview',{view:'orders'}).ledger
  assert.equal(ledger.find(o=>o.ref===order.id).cost,350000)
})

test('haha 余额低于阈值时用囤货 CDK 自动 topup 并移除已用 CDK',async t=>{
  const api=fakeHaha(t,{international:25,us:3})
  api.cdks.set('CDK-US-1',{channel:'us',count:10})
  api.cdks.set('CDK-US-2',{channel:'us',count:10})
  const {store,admin}=await setup(t,api,{...CFG,threshold:20,cdks:['CDK-BAD','CDK-US-1','CDK-US-2']})
  await store.tick()
  await new Promise(r=>setTimeout(r,50))
  // 美国实卡 3 < 20：先丢弃无效的 CDK-BAD，再充两张 US 卡到 23 次后停止
  assert.deepEqual(api.topups,[['CDK-US-1','us'],['CDK-US-2','us']])
  assert.equal(api.wallets.get('us').available,23)
  assert.equal(api.wallets.get('international').available,25,'未低于阈值的渠道不充值')
  assert.deepEqual(admin('overview',{}).sources[0].haha.cdks,[],'已用 CDK 从囤货中移除')
  // 余额估算：25×0.10 + 23×0.35 = 10.55
  assert.equal(admin('overview',{}).sources[0].balance,10.55)
})

test('haha 换号：未满 60 秒取消被拒先进待退号队列，到点自动退款',async t=>{
  const api=fakeHaha(t)
  const {store,admin,code}=await setup(t,api)
  const view=await store.redeem({code,inspect:true})
  const r=await store.redeem({code,claim:true,revision:view.revision,service:'haha',country:'haha:international'})
  assert.equal(r.state,'waiting')
  const first=[...api.orders.values()][0]
  await store.redeem({code,switch:true,revision:r.revision})
  api.advance(10000)
  await store.tick()
  const after=await store.redeem({code})
  assert.equal(after.state,'waiting')
  assert.notEqual(after.phone,r.phone,'已换成新号')
  assert.equal(after.used,0)
  assert.equal(api.orders.size,2)
  // 旧号未满 60 秒无法取消：进入待退号队列
  const ledger=()=>admin('overview',{view:'orders'}).ledger
  assert.equal(ledger().find(o=>o.ref===first.id).state,'to_refund')
  // 到 60 秒后自动退款
  api.advance(60000)
  await store.tick()
  assert.equal(api.orders.get(first.id).state,'cancelled')
  assert.equal(ledger().find(o=>o.ref===first.id).state,'refunded')
  assert.equal(api.wallets.get('international').used,1,'新号仍占 1 次，旧号已退')
})

test('haha 上游无次数时取号失败不扣次数',async t=>{
  const api=fakeHaha(t,{international:0,us:0})
  const {store,admin,code}=await setup(t,api)
  // 目录仍可见（钱包存在但可用为 0），价格区间内无可用档位时前端拿不到可选项
  const view=await store.redeem({code,inspect:true})
  assert.equal(view.countries.length,0)
  await assert.rejects(()=>store.redeem({code,claim:true,revision:view.revision,service:'haha',country:''}),/暂不可用|重新选择/)
  assert.equal((await store.redeem({code})).used,0)
  assert.equal(api.calls.filter(c=>c[1]==='/sms/acquire').length,0)
})

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,ms=3000){
  const end=Date.now()+ms
  for(;;){const v=fn();if(v)return v;if(Date.now()>end)throw new Error('等待状态超时');await sleep(5)}
}

test('自动接码手机验证走 haha 渠道（美国实卡）',async t=>{
  const api=fakeHaha(t,{international:10,us:5})
  api.ctl.auto=true
  const store=openStore(':memory:',randomBytes(32),p=>{
    if(p.kind!=='haha')throw new Error('unexpected provider '+p.kind)
    return hahaAdapter(p,api.fetchImpl)
  },async({phone})=>{
    const num=await phone.buy(0)
    const code=await phone.waitCode(num)
    await phone.done(num.id,code)
    return {tokens:{t:1},code}
  })
  t.after(()=>store.close())
  const admin=(a,b={})=>store.admin(a,b)
  admin('source',{kind:'haha',name:'haha通道',url:'https://haha66.space/api/v1',priority:100,secret:JSON.stringify(CFG)})
  await admin('directory',{id:1})
  admin('project',{name:'随机接码',enabled:true,regions:[],links:[{pid:1,local:'haha',active:true}]})
  admin('settings',{section:'phone',phone_verify:true,phone_channel:'haha_us',phone_service:'',phone_wait:10,phone_max:3})
  const g=admin('plan',{name:'自动卡',uses:2,price:100,mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const code=admin('issue',{id:g.id,count:1}).codes[0]
  const r=await store.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw'}]})
  await store.tick()
  await until(()=>store.autoJob(r.job_id,r.token).accounts[0].status==='done')
  assert.equal(api.calls.filter(c=>c[1]==='/sms/acquire').at(-1)[2].channel,'us','按美国实卡渠道取号')
  const phone=admin('phones')[0]
  assert.equal(phone.country,'haha:us')
  assert.equal(phone.cost,350000,'按 haha 分渠道成本记账')
  assert.equal(phone.code,'123456')
})

test('卡种绑定 haha 渠道：前台直接固定渠道，不显示国家选择',async t=>{
  const api=fakeHaha(t)
  const store=openHaha(t,api)
  const admin=(a,b={})=>store.admin(a,b)
  admin('source',{kind:'haha',name:'haha通道',url:'https://haha66.space/api/v1',priority:100,secret:JSON.stringify(CFG)})
  await admin('directory',{id:1})
  admin('project',{name:'随机接码',enabled:true,regions:[],links:[{pid:1,local:'haha',active:true}]})
  const g=admin('plan',{name:'haha美国实卡卡',uses:2,price:10,mode:'manual',validity:'forever',manual:true,allServices:true,allCountries:true,services:[],countries:[],bind:'1:us'})
  const code=admin('issue',{id:g.id,count:1}).codes[0]
  const v=await store.redeem({code,inspect:true})
  assert.equal(v.service,'haha')
  assert.equal(v.country,'haha:us')
  assert.equal(v.bound.country,'haha:us')
  const v2=await store.redeem({code,inspect:true,service:'haha'})
  assert.deepEqual(v2.countries.map(c=>c.code),['haha:us'],'只显示绑定的渠道')
  const r=await store.redeem({code,claim:true,revision:v.revision,service:v.service,country:v.country})
  assert.equal(r.state,'waiting')
  assert.equal(api.calls.filter(c=>c[1]==='/sms/acquire').at(-1)[2].channel,'us')
})

test('自动接码手机验证跟随卡种绑定的 haha 渠道（不受全局手机验证通道限制）',async t=>{
  const api=fakeHaha(t,{international:10,us:5})
  api.ctl.auto=true
  const store=openStore(':memory:',randomBytes(32),p=>hahaAdapter(p,api.fetchImpl),async({phone})=>{
    const num=await phone.buy(0)
    const code=await phone.waitCode(num)
    await phone.done(num.id,code)
    return {tokens:{t:1},code}
  })
  t.after(()=>store.close())
  const admin=(a,b={})=>store.admin(a,b)
  admin('source',{kind:'haha',name:'haha通道',url:'https://haha66.space/api/v1',priority:100,secret:JSON.stringify(CFG)})
  await admin('directory',{id:1})
  admin('project',{name:'随机接码',enabled:true,regions:[],links:[{pid:1,local:'haha',active:true}]})
  admin('settings',{section:'phone',phone_verify:true,phone_channel:'code',phone_service:'',phone_wait:10,phone_max:3})
  const g=admin('plan',{name:'自动卡',uses:2,price:100,mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false,bind:'1:us'})
  const code=admin('issue',{id:g.id,count:1}).codes[0]
  const r=await store.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw'}]})
  await store.tick()
  await until(()=>store.autoJob(r.job_id,r.token).accounts[0].status==='done')
  assert.equal(api.calls.filter(c=>c[1]==='/sms/acquire').at(-1)[2].channel,'us','绑定的 haha 美国实卡被使用')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {fakeVendor} from './vendor.mjs'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {randomBytes} from 'node:crypto'
import {adapter,Declined,grizzly,endpoint} from '../providers.js'
import {once} from 'node:events'
import {readFileSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const key=randomBytes(32)
const p={name:'测试',kind:'grizzly',secret:'Test-secret-12345678'}
const g={pid:1,name:'测试',country:'12',region:'地区',service:'test',cap:0.35,price:4.5}
function init(t,make){
  const s=openStore(':memory:',key,make)
  t.after(()=>s.close())
  s.admin('source',p)
  s.admin('goods',g)
  return s
}
function issue(s){return s.admin('issue',{id:1,count:1}).codes[0]}
const activation={cost:350000,phone:'+12025550100',ref:'124',ttl:1200000}
test('Grizzly V2 normalizes price, currency, phone, lifetime and status',async()=>{
  const client=adapter({...p,url:grizzly},async u=>{
    const x=u.searchParams
    assert.equal(x.get('api_key'),p.secret)
    if(x.get('action')==='getNumberV2'){
      assert.equal(x.get('maxPrice'),'0.35')
      return JSON.stringify({activationId:124,activationCost:0.35,currency:840,phoneNumber:'12025550100',activationTime:'2026-05-07 13:58:16',activationEnd:'2026-05-07 14:18:16'})
    }
    if(x.get('action')==='getBalance')return 'ACCESS_BALANCE:1.23'
    if(x.get('action')==='getStatus')return 'STATUS_OK:123:456'
    if(x.get('action')==='getPrices')return '{"12":{"test":{"count":"21","cost":0.23}}}'
  })
  assert.deepEqual(await client.buy({...g,cap:350000}),activation)
  assert.equal(await client.balance(),1.23)
  assert.deepEqual(await client.quote(g),{stock:21,cost:230000})
  assert.deepEqual(await client.poll(124),{state:'done',sms:'123:456'})
})
test('untrusted endpoint formats and non-USD purchases fail closed',async()=>{
  for(const u of ['http://localhost','https://127.0.0.1','https://user@abc.test','https://abc.test?api_key=bad','https://[::1]/'])assert.throws(()=>endpoint(u))
  const c=adapter({...p,url:grizzly},async()=>'{"currency":978,"activationCost":0.3,"activationId":"1","phoneNumber":"12345678"}')
  await assert.rejects(c.buy({...g,cap:350000}))
})
test('compatible provider cancel confirmation is treated as refunded',async()=>{
  const c=adapter({...p,kind:'compatible',url:'https://example.org/api'},async()=> 'ACCESS_CANCEL')
  assert.deepEqual(await c.cancel('1'),{state:'refunded'})
  const d=adapter({...p,kind:'compatible',url:'https://example.org/api'},async()=> 'STATUS_REFUNDED')
  assert.deepEqual(await d.poll('1'),{state:'refunded'})
})
test('repeated concurrent claims only create one purchase',async t=>{
  let calls=0
  const s=init(t,()=>({buy:async()=>{calls++;await new Promise(r=>setTimeout(r,20));return activation}}))
  const code=issue(s)
  await assert.rejects(s.redeem({code}))
  const rows=await Promise.all(Array.from({length:12},()=>s.redeem({code,claim:true})))
  assert.equal(calls,1)
  assert.equal(rows[0].phone,activation.phone)
  assert.equal((await s.redeem({code:code.toLowerCase()})).phone,activation.phone)
  assert.ok(!JSON.stringify(s.admin('overview',{})).includes(p.secret))
  assert.ok(!JSON.stringify(s.catalog()).includes('cap'))
  assert.throws(()=>s.admin('source',{...p,id:1}))
})
test('known rejection is retryable, ambiguous purchase stays in review',async t=>{
  let calls=0
  const s=init(t,()=>({buy:async()=>{if(++calls===1)throw new Declined('no stock');throw Error('timeout')}}))
  const code=issue(s)
  await assert.rejects(s.redeem({code,claim:true}))
  assert.equal((await s.redeem({code,claim:true})).state,'review')
  assert.equal((await s.redeem({code,claim:true})).state,'review')
  assert.equal(calls,2)
  s.admin('resolve',{id:1,state:'fresh'})
  s.admin('resolve',{id:1,state:'void'})
  await assert.rejects(s.redeem({code,claim:true}))
})
test('pricing guard, multiple providers, routing and suspended supply',async t=>{
  const s=init(t,p=>({balance:async()=>p.kind==='compatible'?12:34}))
  s.admin('source',{kind:'compatible',url:'https://example.org/api',name:'second',secret:'another'})
  assert.equal(await s.admin('balance',{id:2}).then(r=>r.balance),12)
  assert.throws(()=>s.admin('goods',{...g,price:2.52}))
  const code=issue(s)
  s.admin('toggle',{id:1,type:'sources'})
  assert.equal(s.catalog().products.length,0)
  await assert.rejects(s.redeem({code,claim:true}))
})
test('polling, price snapshot, gross profit, expiry',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const s=init(t,()=>({buy:async()=>activation,poll:async()=>({state:'done',sms:'111222'})}))
  const code=issue(s)
  await s.redeem({code,claim:true})
  s.admin('settings',{fx:8,brand:'test',contact:''})
  now+=11000
  await s.tick()
  assert.equal((await s.redeem({code})).sms,'111222')
  assert.deepEqual({...s.admin('overview',{}).totals},{count:1,sales:450,spend:252})
  now+=1200000
  await s.tick()
  const result=await s.redeem({code})
  assert.equal(result.state,'expired')
  assert.equal(result.phone+result.sms,'')
})
test('persistent database reopens with no plaintext secret or CDK',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-')),file=join(dir,'test.db')
  const s=openStore(file,key,fakeVendor)
  s.admin('source',p)
  s.admin('goods',g)
  const [code]=s.admin('issue',{id:1,count:1}).codes
  await s.redeem({code,claim:true})
  s.close()
  for(const v of [p.secret,code,'+1 202 555 0148'])assert(!readFileSync(file).includes(v))
  const again=openStore(file,key,fakeVendor)
  assert.equal((await again.redeem({code})).phone,'+1 202 555 0148')
  again.close()
  unlinkSync(file);rmdirSync(dir)
})
test('admin authorization, cookie flags and cross-origin requests',async t=>{
  const s=init(t)
  const password=randomBytes(16).toString('hex')
  const server=createApp(s,password)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const post=(k,b={},extra={})=>fetch('http://127.0.0.1:'+server.address().port+'/api/'+k,{method:'POST',body:JSON.stringify(b),headers:{'Content-Type':'application/json',...extra}})
  assert.equal((await post('admin/overview')).status,401)
  assert.equal((await post('login',{password},{origin:'https://example.org'})).status,403)
  const auth=await post('login',{password}),cookie=auth.headers.get('set-cookie')
  assert.match(cookie,/HttpOnly.*SameSite=Strict.*Secure/)
  const headers={cookie:cookie.split(';')[0]}
  assert.equal((await post('admin/overview',{},headers)).status,200)
  await post('logout',{},headers)
  assert.equal((await post('admin/overview',{},headers)).status,401)
})

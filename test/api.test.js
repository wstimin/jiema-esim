import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {fakeVendor} from './vendor.mjs'

const plan=(s,name='自动卡',extra={})=>s.admin('plan',{name,uses:5,price:100,currency:'USD',cap:0.5,scope:'all',mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false,...extra})

async function boot(t){
  const s=openStore(':memory:',randomBytes(32),fakeVendor,async()=>({tokens:{access_token:'a',refresh_token:'r',id_token:'i'},code:'ok'}))
  t.after(()=>s.close())
  const password=randomBytes(16).toString('hex')
  const server=createApp(s,password)
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port
  const call=async(method,path,{key,body}={})=>{
    const headers={}
    if(key)headers.authorization='Bearer '+key
    if(body)headers['content-type']='application/json'
    const res=await fetch(base+path,{method,headers,body:body?JSON.stringify(body):undefined})
    let json=null;try{json=await res.json()}catch{}
    return {status:res.status,json}
  }
  return {s,base,call}
}

test('api v1: client key is not bound to a CDK and calls carry code in the body',async t=>{
  const {s,call}=await boot(t)
  const g=plan(s)
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  // client key: no code needed at creation
  const k=s.admin('apiKey',{name:'合作方A',kind:'client'})
  assert.match(k.key,/^myk_[a-f0-9]{32}$/)
  const list=s.admin('overview',{}).apiKeys
  assert.equal(list.length,1); assert.equal(list[0].kind,'client'); assert.equal('card_tail' in list[0],false)
  // no key / bad key
  assert.equal((await call('GET','/api/v1/me')).status,401)
  assert.equal((await call('GET','/api/v1/me',{key:'myk_bad'})).status,401)
  const me=await call('GET','/api/v1/me',{key:k.key})
  assert.equal(me.status,200); assert.equal(me.json.ok,true); assert.equal('card_tail' in me.json.data,false)
  const cat=await call('GET','/api/v1/catalog',{key:k.key})
  assert.equal(cat.status,200)
  // missing code → 400
  assert.equal((await call('POST','/api/v1/auto/validate',{key:k.key,body:{}})).status,400)
  // auto validate with code
  const v=await call('POST','/api/v1/auto/validate',{key:k.key,body:{code}})
  assert.equal(v.status,200); assert.equal(v.json.data.total,5); assert.equal(v.json.data.tail,code.slice(-6))
  // auto job
  const j=await call('POST','/api/v1/auto/jobs',{key:k.key,body:{code,accounts:[{account:'a@b.com',password:'pw',sms_url:'http://example.com/sms'}]}})
  assert.equal(j.status,200); assert.ok(j.json.data.job_id); assert.ok(j.json.data.token)
  const jobId=j.json.data.job_id, tok=j.json.data.token
  const got=await call('GET','/api/v1/auto/jobs/'+jobId+'?token='+tok,{key:k.key})
  assert.equal(got.status,200); assert.equal(got.json.data.accounts.length,1)
  // wrong token → 404 (autoJob returns null)
  assert.equal((await call('GET','/api/v1/auto/jobs/'+jobId+'?token=bad',{key:k.key})).status,404)
  // export txt through API
  const ex=await call('GET','/api/v1/auto/jobs/'+jobId+'/export?format=txt&token='+tok,{key:k.key})
  assert.equal(ex.status,200); assert.equal(ex.json.data.encoding,'utf8'); assert.equal(ex.json.data.content,'')
  // disable key → 403
  s.admin('apiKeyToggle',{id:k.id})
  assert.equal((await call('GET','/api/v1/me',{key:k.key})).status,403)
  s.admin('apiKeyDelete',{id:k.id})
  assert.equal(s.admin('overview',{}).apiKeys.length,0)
})

test('api v1: manual redeem CDK works through /api/v1/redeem with body.code',async t=>{
  const {s,call}=await boot(t)
  const g=plan(s,'手动卡',{mode:'manual',manual:true})
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  const k=s.admin('apiKey',{name:'手动接码方',kind:'client'})
  // missing code → 400
  assert.equal((await call('POST','/api/v1/redeem',{key:k.key,body:{inspect:true}})).status,400)
  // wrong code → 400
  assert.equal((await call('POST','/api/v1/redeem',{key:k.key,body:{code:'MY-NOPE',inspect:true}})).status,400)
  const r=await call('POST','/api/v1/redeem',{key:k.key,body:{code,inspect:true}})
  assert.equal(r.status,200); assert.equal(r.json.ok,true)
  assert.equal(r.json.data.tail,code.slice(-6)); assert.equal(r.json.data.total,5); assert.equal(r.json.data.manual,true)
})

test('api v1: reseller key issues one card per order_no (idempotent)',async t=>{
  const {s,call}=await boot(t)
  const g=plan(s,'自动卡2')
  const k=s.admin('apiKey',{name:'发卡网X',kind:'reseller',gid:g.id})
  // reseller key cannot call client endpoints
  assert.equal((await call('POST','/api/v1/auto/validate',{key:k.key,body:{code:'x'}})).status,403)
  const a=await call('POST','/api/v1/reseller/cards',{key:k.key,body:{order_no:'ORD-1'}})
  assert.equal(a.status,200); assert.match(a.json.data.code,/^MY-/); assert.equal(a.json.data.repeated,false)
  const b=await call('POST','/api/v1/reseller/cards',{key:k.key,body:{order_no:'ORD-1'}})
  assert.equal(b.json.data.code,a.json.data.code); assert.equal(b.json.data.repeated,true)
  const c=await call('POST','/api/v1/reseller/cards',{key:k.key,body:{order_no:'ORD-2'}})
  assert.notEqual(c.json.data.code,a.json.data.code)
  // 缺 order_no → 400
  assert.equal((await call('POST','/api/v1/reseller/cards',{key:k.key,body:{}})).status,400)
  const stock=await call('GET','/api/v1/reseller/stock',{key:k.key})
  assert.equal(stock.status,200); assert.equal(stock.json.data.available,0)
  // 客户端密钥不能调 reseller
  const ck=s.admin('apiKey',{name:'客户端',kind:'client'})
  assert.equal((await call('POST','/api/v1/reseller/cards',{key:ck.key,body:{order_no:'X'}})).status,403)
})

test('api v1: client key calls tools with a tools CDK code in the body',async t=>{
  const {s,call}=await boot(t)
  s.admin('toolsSettings',{enabled:'on',cdk:'on',price:'1'})
  const tc=s.admin('toolsIssue',{name:'工具卡',count:1,uses:3,price:'1'})
  const tcode=tc.codes[0]
  const k=s.admin('apiKey',{name:'工具方',kind:'client'})
  assert.equal((await call('POST','/api/v1/tools/validate',{key:k.key,body:{}})).status,400)
  const v=await call('POST','/api/v1/tools/validate',{key:k.key,body:{code:tcode}})
  assert.equal(v.status,200); assert.equal(v.json.data.total,3)
  const me=await call('GET','/api/v1/me',{key:k.key})
  assert.equal('card_tail' in me.json.data,false)
  // tools job accepts a tools CDK code
  const j=await call('POST','/api/v1/tools/jobs',{key:k.key,body:{code:tcode,kind:'2fa',accounts:[{email:'a@b.com',password:'pw',sms_url:'http://example.com/sms'}]}})
  assert.equal(j.status,200); assert.ok(j.json.data.job_id); assert.ok(j.json.data.token)
})

test('site pages: /api-doc standalone page, api_doc switch and contact settings',async t=>{
  const {s,base}=await boot(t)
  // /api-doc is its own page with the 未开放 block
  const page=await fetch(base+'/api-doc')
  assert.equal(page.status,200)
  const html=await page.text()
  assert.match(html,/API 对接文档未开放/)
  assert.match(html,/\/apidoc\.js/)
  // home page: no embedded doc, nav points to /api-doc, 手动接码 hero and the three step cards are back
  const home=await (await fetch(base+'/')).text()
  assert.match(home,/href="\/api-doc"/)
  assert(!home.includes('id="apidoc"'))
  assert.match(home,/手动<span>接码<\/span>/)
  assert.match(home,/输入兑换码/)
  assert.match(home,/选择项目/)
  assert.match(home,/接收短信/)
  assert(!home.includes('常见问题'))
  // contact / notice settings reach the catalog
  assert.equal(s.catalog().apiDoc,true)
  s.admin('settings',{section:'basic',brand:'码屿',fx:'7.2',contact:'微信：mayu-cs',notice:'购买后自动发货',buy_url:'',api_doc:'on'})
  let cat=s.catalog()
  assert.equal(cat.contact,'微信：mayu-cs'); assert.equal(cat.notice,'购买后自动发货'); assert.equal(cat.apiDoc,true)
  // dedicated apiDoc section only flips the switch
  s.admin('settings',{section:'apiDoc',api_doc:''})
  cat=s.catalog()
  assert.equal(cat.apiDoc,false); assert.equal(cat.contact,'微信：mayu-cs'); assert.equal(cat.notice,'购买后自动发货')
  s.admin('settings',{section:'apiDoc',api_doc:'on'})
  assert.equal(s.catalog().apiDoc,true)
})

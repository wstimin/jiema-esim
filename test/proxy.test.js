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

test('代理池：多行节点保存去重、格式校验，后台返回节点状态',async t=>{
  const s=openStore(':memory:',randomBytes(32),()=>fakeVendor())
  t.after(()=>s.close())
  s.admin('settings',{section:'proxy',auto_proxy_enabled:1,auto_proxy_type:'static',
    auto_proxy:'http://u:p@127.0.0.1:1\nsocks5://u:p@127.0.0.1:2\n\nhttp://u:p@127.0.0.1:1'})
  const ov=s.admin('overview',{})
  assert.equal(ov.auto_proxy,'http://u:p@127.0.0.1:1\nsocks5://u:p@127.0.0.1:2','按行保存并去重')
  assert.equal(ov.proxyNodes.length,2)
  assert.equal(ov.proxyNodes[0].ok,null)
  assert.throws(()=>s.admin('settings',{section:'proxy',auto_proxy_enabled:1,auto_proxy:'ftp://127.0.0.1:21'}),/仅支持 http 或 socks5/)
  assert.throws(()=>s.admin('settings',{section:'proxy',auto_proxy_enabled:1,auto_proxy:'不是地址'}),/格式有误/)
})

test('自动接码：代理/TLS 失败自动换下一个节点重试',async t=>{
  const seen=[]
  let first=true
  const store=openStore(':memory:',randomBytes(32),()=>fakeVendor(),async({proxy})=>{
    seen.push(proxy)
    if(first){first=false;throw new Error('Client network socket disconnected before secure TLS connection was established')}
    return {tokens:{t:1},code:'ok'}
  })
  t.after(()=>store.close())
  store.admin('settings',{section:'proxy',auto_proxy_enabled:1,auto_proxy:'http://a:b@127.0.0.1:1\nsocks5://c:d@127.0.0.1:2'})
  const g=store.admin('plan',{name:'自动卡',uses:2,price:100,mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const code=store.admin('issue',{id:g.id,count:1}).codes[0]
  const r=await store.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw'}]})
  await store.tick()
  await until(()=>store.autoJob(r.job_id,r.token).accounts[0].status==='done')
  assert.equal(seen.length,2,'第一次代理失败后换节点重试')
  assert.notEqual(seen[0],seen[1],'重试换了另一个节点')
  assert.ok(['http://a:b@127.0.0.1:1','socks5://c:d@127.0.0.1:2'].includes(seen[0]))
})

test('自动接码：非代理错误不换节点重试',async t=>{
  const seen=[]
  const store=openStore(':memory:',randomBytes(32),()=>fakeVendor(),async({proxy})=>{
    seen.push(proxy)
    throw new Error('密码错误')
  })
  t.after(()=>store.close())
  store.admin('settings',{section:'proxy',auto_proxy_enabled:1,auto_proxy:'http://a:b@127.0.0.1:1\nsocks5://c:d@127.0.0.1:2'})
  const g=store.admin('plan',{name:'自动卡',uses:2,price:100,mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const code=store.admin('issue',{id:g.id,count:1}).codes[0]
  const r=await store.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw'}]})
  await store.tick()
  await until(()=>store.autoJob(r.job_id,r.token).accounts[0].status==='failed')
  assert.equal(seen.length,1,'业务错误不换节点')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openStore} from '../store.js'
import {hahaAdapter, Declined, safeFetchText} from '../providers.js'
import {fakeVendor} from './vendor.mjs'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,ms=3000){
  const end=Date.now()+ms
  for(;;){const v=fn();if(v)return v;if(Date.now()>end)throw new Error('等待状态超时');await sleep(5)}
}

function setup(t,{login,vendor={}}={}){
  const dir=mkdtempSync(join(tmpdir(),'mayu-rect-'))
  const file=join(dir,'t.sqlite')
  const make=()=>({...fakeVendor(),...vendor})
  const s=openStore(file,randomBytes(32),make,login)
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{s.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  s.admin('source',{name:'测试通道',kind:'grizzly',secret:'Test-secret-12345678'})
  return {s,db}
}
function autoCard(s,{uses=2,price=100,validity='forever',days=0}={}){
  const g=s.admin('plan',{name:'自动卡',uses,price,currency:'USD',cap:0.5,scope:'all',mode:'auto',validity,days,allServices:true,allCountries:true,services:[],countries:[],manual:false})
  return s.admin('issue',{id:g.id,count:1}).codes[0]
}
const accStatus=(db,id)=>db.prepare('SELECT status FROM auto_accounts WHERE id=?').get(id)?.status
const account=(account='a@b.com')=>({account,password:'pw',sms_url:'http://example.com/sms'})

test('自动接码并发调度不重复执行同一账号',async t=>{
  let release
  const gate=new Promise(r=>{release=r})
  const calls=[]
  const {s,db}=setup(t,{login:async({email})=>{calls.push(email);await gate;return {tokens:{t:1},code:'ok'}}})
  const code=autoCard(s,{uses:2})
  await s.autoSubmit({code,accounts:[account('a@b.com'),account('b@b.com')]})
  await s.tick()
  await until(()=>db.prepare("SELECT count(*) n FROM auto_accounts WHERE status='processing'").get().n>=1)
  await s.tick()
  await sleep(30)
  release()
  await until(()=>db.prepare("SELECT count(*) n FROM auto_accounts WHERE status='done'").get().n===2)
  await sleep(30)
  assert.equal(calls.length,2,'每个账号只执行一次')
  assert.equal(new Set(calls).size,2)
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,2)
  assert.equal(db.prepare("SELECT count(*) n FROM orders WHERE state='done'").get().n,2)
})

test('整单取消后迟到的成功结果不入账、不覆盖取消',async t=>{
  let release
  const gate=new Promise(r=>{release=r})
  const {s,db}=setup(t,{login:async()=>{await gate;return {tokens:{t:1},code:'ok'}}})
  const code=autoCard(s,{uses:2})
  const r=await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>accStatus(db,1)==='processing')
  await s.autoCancel({job_id:r.job_id,token:r.token})
  assert.equal(accStatus(db,1),'failed')
  release()
  await sleep(80)
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,0,'迟到成功不扣次')
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,0,'不写收入单')
  assert.equal(accStatus(db,1),'failed')
  await assert.rejects(s.autoCancel({job_id:r.job_id,token:r.token}),/已结束/)
})

test('进行中的自动接码卡不能被批量作废',async t=>{
  let release
  const gate=new Promise(r=>{release=r})
  const {s,db}=setup(t,{login:async()=>{await gate;return {tokens:{t:1},code:'ok'}}})
  const code=autoCard(s,{uses:2})
  await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>accStatus(db,1)==='processing')
  const res=s.admin('voidCards',{ids:[1]})
  assert.equal(res.done,0); assert.equal(res.skipped,1)
  assert.equal(db.prepare('SELECT state FROM cards WHERE id=1').get().state,'fresh')
  release()
  await until(()=>accStatus(db,1)==='done')
})

test('有待退号订单时不能更换上游密钥',async t=>{
  let now=Date.parse('2026-01-01T15:59:45Z')
  t.mock.method(Date,'now',()=>now)
  const {s,db}=setup(t,{vendor:{
    poll:async()=>({state:'waiting'}),
    cancel:async ref=>{if(Date.now()-Number(ref)<=60000)throw new Error('上游暂不允许取消，请稍后再试');return {state:'refunded'}}
  }})
  await s.admin('directory',{id:1})
  s.admin('project',{name:'chat',enabled:true,regions:[],links:[{pid:1,local:'chat',active:true}]})
  const g=s.admin('plan',{name:'手动卡',uses:3,price:10,mode:'manual',validity:'forever',manual:true,allServices:true,allCountries:true,services:[],countries:[]})
  const code=s.admin('issue',{id:g.id,count:1}).codes[0]
  const r=await s.redeem({code,claim:true,revision:0,service:'chat',country:''})
  await s.redeem({code,switch:true,revision:r.revision})
  now+=10000
  await s.tick()
  assert.equal(db.prepare("SELECT count(*) n FROM orders WHERE state='to_refund'").get().n,1)
  assert.throws(()=>s.admin('source',{id:1,name:'测试通道',kind:'grizzly',secret:'Another-secret-12345678',priority:100}),/待退号|未结束/)
})

test('手机号待核对超过 24 小时转人工',async t=>{
  const {s,db}=setup(t)
  const old=Date.now()-25*3600000
  db.prepare("INSERT INTO phone_orders(job_id,account_id,pid,ref,phone,country,service,cost,cancel_at,state,created,last) VALUES(0,0,1,'R1','+12025550100','12','chat',300000,0,'review',?,0)").run(old)
  await s.tick()
  await until(()=>db.prepare('SELECT state FROM phone_orders WHERE ref=?').get('R1').state==='no_refund')
  assert.match(db.prepare('SELECT note FROM phone_orders WHERE ref=?').get('R1').note,/24 小时/)
})

test('手动卡延期后到期时间按 extraDays 计算',async t=>{
  let now=Date.parse('2026-01-01T00:00:00Z')
  t.mock.method(Date,'now',()=>now)
  const {s}=setup(t)
  await s.admin('directory',{id:1})
  s.admin('project',{name:'chat',enabled:true,regions:[],links:[{pid:1,local:'chat',active:true}]})
  const g=s.admin('plan',{name:'手动卡',uses:2,price:10,mode:'manual',validity:'issue',days:1,manual:true,allServices:true,allCountries:true,services:[],countries:[]})
  const code=s.admin('issue',{id:g.id,count:1}).codes[0]
  const card=s.admin('overview',{}).cards[0]
  s.admin('extend',{id:card.id,days:10})
  now+=2*86400000
  const r=await s.redeem({code,inspect:true,service:'chat'})
  assert.equal(r.until,now-2*86400000+11*86400000)
  assert.equal(r.canUse,true)
  const r2=await s.redeem({code,claim:true,revision:r.revision,service:'chat',country:''})
  assert.equal(r2.state,'waiting')
})

test('发卡网：过期卡不发、导出过的卡不发、已售卡不可删且重查不顶替',async t=>{
  let now=Date.parse('2026-01-02T00:00:00Z')
  t.mock.method(Date,'now',()=>now)
  const {s,db}=setup(t)
  const g=s.admin('plan',{name:'发卡卡',uses:1,price:10,mode:'manual',validity:'issue',days:1,manual:true,allServices:true,allCountries:true,services:[],countries:[]})
  const [oldCode]=s.admin('issue',{id:g.id,count:1}).codes
  const kc=s.admin('apiKey',{name:'发卡网',kind:'reseller',gid:g.id})
  const k={id:kc.id,gid:g.id,kind:'reseller'}
  now+=2*86400000
  assert.equal(s.resellerStock(k).available,0)
  const issued=s.resellerIssue(k,'ORD-1')
  assert.notEqual(issued.code,oldCode,'不能把过期卡发出去')
  const row=db.prepare('SELECT id FROM cards WHERE tail=?').get(issued.tail)
  const del=s.admin('deleteCards',{ids:[row.id]})
  assert.match(del.blocked[0].reason,/发卡网/)
  // 再生成一张未使用的卡：导出明文后标记已出库，发卡网不再发出
  const [fresh]=s.admin('issue',{id:g.id,count:1}).codes
  assert.equal(s.resellerStock(k).available,1)
  const exp=s.admin('exportCodes',{})
  assert(exp.txt.includes(fresh))
  assert(!exp.txt.includes(issued.code),'发卡网已发出的卡不出现在待领取导出')
  assert.equal(s.resellerStock(k).available,0,'导出过的卡发卡网不再发')
  // 重复订单返回原卡
  const again=s.resellerIssue(k,'ORD-1')
  assert.equal(again.code,issued.code); assert.equal(again.repeated,true)
  // 原卡被删后，即使新卡复用同一编号也不能顶替
  db.prepare('DELETE FROM cards WHERE id=?').run(row.id)
  db.prepare("INSERT INTO cards(id,hash,tail,gid,state,used,created,sale,mode) VALUES(?,?,?,?,?,?,?,?,?)").run(row.id,'reused-new-hash','NEWTAIL',g.id,'fresh',0,now,100,'manual')
  assert.throws(()=>s.resellerIssue(k,'ORD-1'),/不可用/)
})

test('haha 适配器：503 空响应算结果不明，带业务错误才算无号',async t=>{
  const mk=fetchImpl=>hahaAdapter({kind:'haha',url:'https://haha.test/api/v1',secret:JSON.stringify({key:'sk-haha-test',cost:'0.1',costs:{us:'0.35'}})},fetchImpl)
  const empty=mk(async()=>({ok:false,status:503,json:async()=>{throw new Error('no json')}}))
  await assert.rejects(empty.buy({country:'haha:us'}),e=>!(e instanceof Declined))
  const biz=mk(async url=>{
    if(new URL(url).pathname.endsWith('/balance'))return {ok:true,status:200,json:async()=>({ok:true,wallets:[{channel:'us',available:5}]})}
    return {ok:false,status:503,json:async()=>({ok:false,error:'通道暂时无号'})}
  })
  await assert.rejects(biz.buy({country:'haha:us'}),e=>e instanceof Declined)
})

test('haha 自动充值：刷新余额失败不会再丢下一张 CDK',async t=>{
  const state={balanceCalls:0,topups:0}
  const fetchImpl=async(url,init={})=>{
    const path=new URL(url).pathname.replace(/^\/api\/v1/,'')
    const method=init.method||'GET'
    if(method==='GET'&&path==='/balance'){
      state.balanceCalls++
      if(state.balanceCalls>1)return {ok:false,status:404,json:async()=>({ok:false,error:'not found'})}
      return {ok:true,status:200,json:async()=>({ok:true,wallets:[{channel:'us',channelLabel:'美国实卡通道',available:1,quota:1,used:0}]})}
    }
    if(method==='POST'&&path==='/topup'){state.topups++;return {ok:true,status:200,json:async()=>({ok:true,added:10})}}
    return {ok:false,status:404,json:async()=>({ok:false,error:'no'})}
  }
  const store=openStore(':memory:',randomBytes(32),p=>hahaAdapter(p,fetchImpl))
  t.after(()=>store.close())
  store.admin('source',{kind:'haha',name:'haha通道',url:'https://haha66.space/api/v1',priority:100,secret:JSON.stringify({key:'sk-haha-test',cost:'0.10',costs:{us:'0.35'},threshold:20,cdks:['CDK-1','CDK-2']})})
  await store.tick()
  await until(()=>store.admin('overview',{}).sources[0].haha.cdks.length===1)
  assert.equal(state.topups,1,'只尝试充值一张')
  assert.deepEqual(store.admin('overview',{}).sources[0].haha.cdks,['CDK-2'])
})

test('haha 自动充值不回写旧配置（不覆盖管理员同时保存的新配置）',async t=>{
  let release
  const gate=new Promise(r=>{release=r})
  const fetchImpl=async(url,init={})=>{
    const path=new URL(url).pathname.replace(/^\/api\/v1/,'')
    const method=init.method||'GET'
    if(method==='GET'&&path==='/balance')return {ok:true,status:200,json:async()=>({ok:true,wallets:[{channel:'us',channelLabel:'美国实卡通道',available:1,quota:1,used:0}]})}
    if(method==='POST'&&path==='/topup'){await gate;return {ok:true,status:200,json:async()=>({ok:true,added:10})}}
    return {ok:false,status:404,json:async()=>({ok:false,error:'no'})}
  }
  const store=openStore(':memory:',randomBytes(32),p=>hahaAdapter(p,fetchImpl))
  t.after(()=>store.close())
  store.admin('source',{kind:'haha',name:'haha通道',url:'https://haha66.space/api/v1',priority:100,secret:JSON.stringify({key:'sk-haha-test',cost:'0.10',costs:{us:'0.35'},threshold:20,cdks:['CDK-OLD']})})
  await store.tick()
  await sleep(30)
  store.admin('source',{id:1,kind:'haha',name:'haha通道',url:'https://haha66.space/api/v1',priority:100,secret:JSON.stringify({key:'',cost:'0.20',costs:{us:'0.35'},threshold:20,cdks:['CDK-OLD','CDK-NEW']})})
  release()
  await until(()=>store.admin('overview',{}).sources[0].haha.cdks.length===1)
  const h=store.admin('overview',{}).sources[0].haha
  assert.equal(h.cost,'0.20','管理员改的成本保留')
  assert.deepEqual(h.cdks,['CDK-NEW'],'只移除已核销的旧卡，新卡保留')
})

test('待核对订单限频自动核对：上游确认退款后恢复次数',async t=>{
  const {s,db}=setup(t,{vendor:{poll:async()=>({state:'refunded'})}})
  await s.admin('directory',{id:1})
  s.admin('project',{name:'chat',enabled:true,regions:[],links:[{pid:1,local:'chat',active:true}]})
  const g=s.admin('plan',{name:'手动卡',uses:2,price:10,mode:'manual',validity:'forever',manual:true,allServices:true,allCountries:true,services:[],countries:[]})
  const code=s.admin('issue',{id:g.id,count:1}).codes[0]
  await s.redeem({code,inspect:true,service:'chat'})
  db.prepare("UPDATE cards SET state='review',ref='R1',revision=1 WHERE id=1").run()
  db.prepare("INSERT INTO orders(cid,state,project,region,started,fx,pid,provider,ref) VALUES(1,'review','chat','美国',?,7.2,1,'测试通道','R1')").run(Date.now())
  await s.tick()
  await until(()=>db.prepare('SELECT state FROM cards WHERE id=1').get().state==='refunded')
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,0)
})

test('账号工具开启 CDK 收费后，工具卡扣次收入并入总表；未开启时不统计',async t=>{
  const {s,db}=setup(t)
  const now=Date.now()
  const day=db.prepare('SELECT date(?/1000,\'unixepoch\',\'+8 hours\') d').get(now).d
  db.prepare('INSERT INTO tools_orders(card_id,revenue,day,created) VALUES(1,500,?,?)').run(day,now)
  s.admin('toolsSettings',{enabled:'on',price:'9.9'})
  let ov=s.admin('overview',{})
  assert.equal(Number(ov.totals.sales||0),0,'未开启 CDK 收费时不计入')
  s.admin('toolsSettings',{enabled:'on',cdk:'on',price:'9.9'})
  ov=s.admin('overview',{})
  assert.equal(Number(ov.totals.sales),500)
  assert.equal(Number(ov.totals.count),1)
  const fin=s.admin('overview',{view:'finance'})
  assert(fin.breakdown.some(x=>x.provider==='账号工具'&&Number(x.sales)===500))
})

test('接码地址读取拒绝内网与非法协议（SSRF 防护）',async t=>{
  await assert.rejects(safeFetchText('http://127.0.0.1:80/'),/address/)
  await assert.rejects(safeFetchText('http://10.0.0.1/'),/address/)
  await assert.rejects(safeFetchText('ftp://example.com/x'),/http/)
})

test('保存站点信息不会覆盖 API 文档开关，损坏的 state.json 按空状态处理',async t=>{
  const {s}=setup(t)
  s.admin('settings',{section:'apiDoc',api_doc:true})
  assert.equal(s.catalog().apiDoc,true)
  s.admin('settings',{section:'basic',brand:'码屿',fx:7.2,contact:'',notice:'',buy_url:''})
  assert.equal(s.catalog().apiDoc,true,'未带 api_doc 时保持原值')
  s.admin('settings',{section:'basic',brand:'码屿',fx:7.2,contact:'',notice:'',buy_url:'',api_doc:false})
  assert.equal(s.catalog().apiDoc,false)
  const root=mkdtempSync(join(tmpdir(),'mayu-state-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,'state.json'),'{bad json')
  const {readState}=await import('../updates.js')
  assert.deepEqual(readState(root),{})
})

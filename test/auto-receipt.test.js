import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {createApp} from '../server.js'
import {openStore} from '../store.js'
import {allowed} from '../updates.js'
import {publicTaskReceipt} from '../public-receipt.js'
import {debitText,billNote,balanceText,rowCharge,rowLabel,issueText,scrubSession,autoProgress} from '../public/auto-receipt.js'

const privateData={account:'PRIVATE_USER',phone:'PRIVATE_PHONE',phone_no:'PRIVATE',code:'PRIVATE',result:'PRIVATE',token:'PRIVATE',internal:'PRIVATE'}
const job={...privateData,id:4,total:1,status:'done',success:0,fail:1,
  billing:{...privateData,open:0,exact:true,debited:2,review:0,failed:0,cancelled:1,legacyConfirm:0},
  stats:{...privateData,resources:1},
  accounts:[{...privateData,id:2,status:'failed',billing:{...privateData,debited:2,exact:true,cancelledBy:'single'}}]}

test('browser task response excludes private details and preserves independent charges and cancellations',()=>{
  assert.equal(publicTaskReceipt(null),null)
  const safe=publicTaskReceipt(job)
  assert.doesNotMatch(JSON.stringify(safe),/PRIVATE/)
  assert.ok(!Object.hasOwn(safe,'stats'))
  assert.equal(safe.billing.failed,0)
  assert.equal(safe.billing.cancelled,1)
  assert.equal(safe.billing.debited,2)
  assert.equal(rowLabel(safe.accounts[0]),'已取消')
  assert.equal(rowCharge(safe.accounts[0]),'已扣 2 次')
  assert.equal(job.accounts[0].account,'PRIVATE_USER')
  assert.equal(publicTaskReceipt({...job,status:'PRIVATE'}).status,'unknown')
})

test('uncertain or missing debits are distinguished from confirmed zero charges',()=>{
  assert.equal(debitText({debited:0,exact:true}),'已扣 0 次')
  assert.equal(debitText({debited:0,exact:false}),'扣次待核对')
  for(const debited of [-2,NaN,undefined,'5',null])assert.equal(debitText({debited,exact:true}),'扣次待核对')
  assert.match(debitText({debited:4,review:1,exact:false}),/至少已扣 4 次/)
  assert.match(billNote({debited:4,review:2,exact:false}),/2 条结算待核对/)
  assert.match(billNote({debited:2,exact:false}),/历史账单/)
  assert.match(rowCharge({billing:{exact:false,legacyConfirm:true,debited:0}}),/补扣 1 次/)
  assert.match(rowCharge({status:'confirm',billing:{exact:true,debited:1}}),/不重复扣次/)
  assert.doesNotMatch(rowCharge({status:'confirm',billing:{exact:false,debited:0}}),/不重复扣次/)
  assert.match(issueText(503),/尚未确认/)
})

test('card totals and reserved uses must agree before showing remaining balance',()=>{
  const r={cardTotal:10,cardUsed:3,cardInflight:2,cardAvailable:5}
  assert.match(balanceText(r),/预留 2 · 可用 5/)
  assert.match(balanceText({...r,cardTotal:null}),/不可用/)
  for(const cardAvailable of [0,NaN,null,'7',9])assert.match(balanceText({...r,cardAvailable}),/待核对/)
})

test('old session migration removes card values even before remote configuration loads',()=>{
  let entry
  const storage={getItem:()=>entry,setItem:(_,s)=>{entry=s},removeItem:()=>{entry=null}}
  entry=JSON.stringify({jobId:17,token:'test-only',code:'PRIVATE',other:'PRIVATE'})
  scrubSession(storage,'test')
  assert.deepEqual(JSON.parse(entry),{jobId:17,token:'test-only'})
  for(const old of ['broken','{"code":"PRIVATE"}','{"jobId":-1,"token":"PRIVATE"}']){
    entry=old;scrubSession(storage,'test');assert.equal(entry,null)
  }
  storage.setItem=()=>{throw Error('blocked')}
  entry=JSON.stringify({jobId:17,token:'test-only',code:'PRIVATE'})
  scrubSession(storage,'test')
  assert.equal(entry,null)
})

test('HTTP task receipt uses the redacted web format and is never cached',async t=>{
  const db=openStore(':memory:',randomBytes(32))
  const server=createApp({...db,autoJob:()=>job},randomBytes(16).toString('hex'),false)
  t.after(()=>{server.close();db.close()})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  for(const suffix of ['','?token=','?token=a&token=b'])
    assert.equal(await (await fetch(base+'/api/auto/job/4'+suffix)).json(),null)
  const r=await fetch(base+'/api/auto/job/4?token=fixture')
  assert.equal(r.status,200)
  assert.equal(r.headers.get('cache-control'),'no-store')
  assert.deepEqual(await r.json(),publicTaskReceipt(job))
  for(const file of ['public-receipt.js','public/auto-receipt.js','public/auto-receipt.css'])assert.ok(allowed(file))
})

test('auto progress only shows corroborated job stages and known counts',()=>{
  assert.equal(autoProgress().label,'未验证')
  const ready=autoProgress({phase:2})
  assert.equal(ready.label,'待提交')
  assert.equal(ready.steps.findIndex(s=>s.state==='current'),1)
  const running=autoProgress({phase:3,status:'running',total:3,accounts:[
    {id:1,status:'done'},{id:2,status:'need_code',need_code:true},{id:3,status:'confirm'}
  ]})
  assert.equal(running.label,'待输入验证码 1')
  const current=running.steps.find(s=>s.state==='current')
  assert.equal(current.key,'code')
  assert.match(current.note,/验证码/)
  assert.equal(running.steps.find(s=>s.key==='confirm').hidden,false)
  assert.doesNotMatch(JSON.stringify(running),/已完成/)
  const plain=autoProgress({phase:3,status:'running',total:2,accounts:[{id:1,status:'processing'}]})
  assert.equal(plain.steps.find(s=>s.key==='code').hidden,true)
  assert.equal(plain.steps.find(s=>s.key==='confirm').hidden,true)
  assert.equal(plain.steps.find(s=>s.state==='current').key,'process')
  const done=autoProgress({phase:4,status:'done',total:3,success:3,accounts:[]})
  assert.equal(done.label,'已完成')
  assert.ok(done.steps.filter(s=>!s.hidden).every(s=>s.state==='done'))
  assert.equal(autoProgress({phase:4,status:'cancelled'}).label,'已取消')
  assert.equal(autoProgress({phase:4,status:'failed'}).label,'任务失败')
  const stale=autoProgress({phase:3,status:'running',stale:true})
  assert.equal(stale.label,'状态待核对')
  assert.equal(stale.tone,'review')
  assert.doesNotMatch(JSON.stringify(stale),/已完成|已收到/)
  assert.equal(autoProgress({phase:4,status:'done',stale:true}).label,'已完成')
})

test('public auto receipts map failure reasons to whitelisted Chinese labels',()=>{
  const receipt=publicTaskReceipt({id:1,status:'done',total:2,success:0,fail:2,billing:{debited:0,exact:true,open:0},
    accounts:[
      {id:1,status:'failed',result:'密码验证失败 HTTP 401 PRIVATE_TOKEN'},
      {id:2,status:'failed',result:'PRIVATE unknown upstream detail'},
      {id:3,status:'done',result:'account----PRIVATE_PASSWORD'}
    ]})
  assert.equal(receipt.accounts[0].reason,'账号或密码错误')
  assert.equal(receipt.accounts[1].reason,'任务失败，请查看结果或联系商家')
  assert.equal(receipt.accounts[2].reason,'')
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE/)
})

test('failed records stop the flow at the failed step with the reason',()=>{
  const part=autoProgress({phase:4,status:'done',total:2,success:1,accounts:[
    {id:1,status:'done',stage:'deliver',reason:''},
    {id:2,status:'failed',stage:'code',reason:'验证码有误'}
  ]})
  assert.equal(part.label,'部分失败')
  assert.equal(part.tone,'review')
  assert.equal(part.steps.find(s=>s.key==='code').state,'failed')
  assert.match(part.steps.find(s=>s.key==='code').note,/验证码有误/)
  assert.equal(part.steps.find(s=>s.key==='deliver').state,'closed')
  assert.match(part.steps.find(s=>s.key==='deliver').note,/成功 1 条 · 失败 1 条/)
  const allFail=autoProgress({phase:4,status:'done',total:1,success:0,accounts:[
    {id:1,status:'failed',stage:'process',reason:'账号或密码错误'}
  ]})
  assert.equal(allFail.label,'失败')
  assert.equal(allFail.steps.find(s=>s.key==='process').state,'failed')
  assert.equal(allFail.steps.find(s=>s.key==='deliver').state,'closed')
})

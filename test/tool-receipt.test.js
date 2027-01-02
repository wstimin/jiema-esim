import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {allowed} from '../updates.js'
import {publicToolBalance,publicToolReceipt} from '../public-receipt.js'
import {toolBalance,toolBill,toolProgress} from '../public/tool-receipt.js'

test('web receipt excludes identities, raw results, future fields and global resource counters',()=>{
  const privateFields={email:'PRIVATE',new_email:'PRIVATE',result:'PRIVATE',step:'PRIVATE',token:'PRIVATE',
    internal:'PRIVATE',cdk_tail:'PRIVATE',hash:'PRIVATE',code_label:'PRIVATE',stats:{resources:3}}
  const row={...privateFields,id:4,status:'PRIVATE',kind:'PRIVATE',need_code:true}
  const receipt=publicToolReceipt({...row,total:-1,success:'PRIVATE',fail:null,mode:'PRIVATE',accounts:[row]})
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE/)
  assert.equal(receipt.mode,'unknown')
  assert.equal(receipt.total,null)
  assert.equal(receipt.success,null)
  assert.equal(receipt.accounts[0].status,'unknown')
  assert.ok(!Object.hasOwn(receipt,'stats'))
  assert.equal(publicToolReceipt(null),null)
  assert.deepEqual(publicToolBalance({...privateFields,tail:'PRIVATE',name:'PRIVATE',used:1,total:4,inflight:2}),
    {used:1,total:4,inflight:2})
  for(const f of ['public/tool-receipt.js','public/tool-receipt.css'])assert.ok(allowed(f))
})

test('receipt never derives debits from successful rows or current catalog switches',()=>{
  assert.match(toolBill('card').note,/无法确认本单扣次/)
  assert.match(toolBill('free').title,/提交时免费/)
  for(const unknown of [null,undefined,'','other'])assert.match(toolBill(unknown).title,/待核对/)
  assert.match(toolBalance({total:8,used:2,inflight:1}),/可用 5/)
  for(const inflight of [7,null,-1,1.2,'0'])assert.match(toolBalance({total:8,used:2,inflight}),/待核对/)
})

test('web receipts require one matching credential and respect recorded fee mode',async t=>{
  const temp=mkdtempSync(join(tmpdir(),'mayu-receipt-'))
  const file=join(temp,'records.db')
  const db=openStore(file,randomBytes(32))
  const server=createApp(db,randomBytes(16).toString('hex'),false)
  t.after(async()=>{
    if(server.listening)await new Promise(resolve=>server.close(resolve))
    db.close()
    rmSync(temp,{recursive:true,force:true})
  })
  const fixture=new DatabaseSync(file)
  try{
    const insert=fixture.prepare("INSERT INTO tools_jobs (id,token,cdk_hash,cdk_tail,status,total,success,fail) VALUES (?,?,?,'PRIVATE','done',1,1,0)")
    for(const [id,token,hash] of [[1,'first','PRIVATE'],[2,'second',''],[3,'third',null],[4,'','']]){
      insert.run(id,token,hash)
      fixture.prepare("INSERT INTO tools_accounts(job_id,email,new_email,status,step,result) VALUES (?,'PRIVATE','PRIVATE','done','PRIVATE','PRIVATE')").run(id)
    }
  }finally{fixture.close()}
  assert.equal(db.toolsJob(4,''),null)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port+'/api/tools/job/'
  const get=async path=>{
    const response=await fetch(base+path)
    assert.equal(response.headers.get('cache-control'),'no-store')
    assert.equal(response.headers.get('referrer-policy'),'no-referrer')
    return response.json()
  }
  for(const path of ['1','4?token=','1?token=second','2?token=first','1?token=first&token=second','5?token=first']){
    assert.equal(await get(path),null)
  }
  for(const [path,mode] of [['1?token=first','card'],['2?token=second','free'],['3?token=third','unknown']]){
    const r=await get(path)
    assert.equal(r.mode,mode)
    assert.equal(r.accounts[0].status,'done')
    assert.doesNotMatch(JSON.stringify(r),/PRIVATE|first|second|third/)
    assert.ok(!Object.hasOwn(r,'debited'))
  }
})

test('tool progress follows the selected kind and never asserts unverified results',()=>{
  assert.equal(toolProgress({phase:1,cdk:true}).label,'未验证')
  const free=toolProgress({phase:2,cdk:false})
  assert.equal(free.label,'待提交')
  assert.equal(free.steps[0].title,'确认收费状态')
  assert.equal(free.steps[0].state,'done')
  const email=toolProgress({phase:3,status:'running',kind:'email',cdk:true,total:2,accounts:[
    {id:1,status:'done'},{id:2,status:'need_code',need_code:true}
  ]})
  assert.equal(email.steps[3].title,'换绑邮箱')
  assert.match(email.steps[3].note,/验证码/)
  assert.equal(email.label,'处理中')
  assert.doesNotMatch(JSON.stringify(email),/已完成/)
  const done=toolProgress({phase:4,status:'done',kind:'login',accounts:[{status:'done'}]})
  assert.equal(done.label,'已完成')
  assert.equal(done.steps[3].title,'转换格式')
  assert.equal(toolProgress({phase:4,status:'failed'}).label,'任务失败')
  assert.equal(toolProgress({phase:4,status:'cancelled'}).label,'已取消')
  assert.equal(toolProgress({phase:3,status:'running',stale:true}).label,'状态待核对')
  const privateRow=toolProgress({phase:3,status:'running',kind:'email',accounts:[{email:'PRIVATE',status:'need_code',need_code:true}]})
  assert.doesNotMatch(JSON.stringify(privateRow),/PRIVATE/)
})

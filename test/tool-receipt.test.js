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
    {id:1,status:'done'},{id:2,status:'need_code',need_code:true,code_label:'新邮箱验证码'}
  ]})
  assert.equal(email.label,'待输入验证码 1')
  const cur=email.steps.find(s=>s.state==='current')
  assert.equal(cur.title,'等待新邮箱验证码')
  assert.equal(email.codeKey,'newcode')
  assert.match(cur.note,/新邮箱/)
  assert.notEqual(email.label,'已完成')
  assert.equal(email.steps.find(s=>s.key==='newcode').state,'current')
  const done=toolProgress({phase:4,status:'done',kind:'login',accounts:[{status:'done'}]})
  assert.equal(done.label,'已完成')
  assert.equal(done.steps.find(s=>s.key==='token').title,'换取令牌')
  assert.ok(done.steps.filter(s=>!s.hidden).every(s=>s.state==='done'))
  assert.equal(toolProgress({phase:4,status:'failed'}).label,'任务失败')
  assert.equal(toolProgress({phase:4,status:'cancelled'}).label,'已取消')
  assert.equal(toolProgress({phase:3,status:'running',stale:true}).label,'状态待核对')
  const privateRow=toolProgress({phase:3,status:'running',kind:'email',accounts:[{email:'PRIVATE',status:'need_code',need_code:true}]})
  assert.doesNotMatch(JSON.stringify(privateRow),/PRIVATE/)
})

test('public tool receipts map failure reasons and stages to whitelisted labels',()=>{
  const r=publicToolReceipt({id:1,kind:'email',status:'done',total:2,success:1,fail:1,mode:'card',accounts:[
    {id:1,kind:'email',status:'failed',step:'失败',result:'验证码有误 PRIVATE@example.com'},
    {id:2,kind:'email',status:'done',step:'完成',result:'new@example.com----PRIVATE----SECRET----https://x'},
    {id:3,kind:'email',status:'processing',step:'等待新邮箱验证码',result:''},
    {id:4,kind:'email',status:'processing',step:'注册新的 2FA',result:''}
  ]})
  assert.equal(r.accounts[0].reason,'验证码有误')
  assert.equal(r.accounts[1].reason,'')
  assert.equal(r.accounts[1].stage,'done')
  assert.equal(r.accounts[2].stage,'newcode')
  assert.equal(r.accounts[3].stage,'register')
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE|example|SECRET/)
})

test('tools submit validation errors stay free of account identities',t=>{
  const s=openStore(':memory:',randomBytes(32))
  t.after(()=>s.close())
  s.admin('toolsSettings',{enabled:'on',price:'9'})
  return Promise.all([
    s.toolsSubmit({kind:'2fa',accounts:[{email:'private@example.com',password:''}]}).then(()=>assert.fail(),e=>{
      assert.match(e.message,/请填写登录密码/)
      assert.doesNotMatch(e.message,/private@example\.com/)
    }),
    s.toolsSubmit({kind:'change2fa',accounts:[{email:'private@example.com',password:'pw'}]}).then(()=>assert.fail(),e=>{
      assert.match(e.message,/请填写旧 2FA 密钥/)
      assert.doesNotMatch(e.message,/private@example\.com/)
    })
  ])
})

test('failed tool records stop the flow at the failed step',()=>{
  const part=toolProgress({phase:4,status:'done',kind:'email',accounts:[
    {id:1,kind:'email',status:'done',stage:'done',reason:''},
    {id:2,kind:'email',status:'failed',stage:'verify',reason:'验证码有误'}
  ]})
  assert.equal(part.label,'部分失败')
  const failed=part.steps.find(s=>s.state==='failed')
  assert.equal(failed.key,'verifyNew')
  assert.match(failed.note,/验证码有误/)
  assert.equal(part.steps.find(s=>s.key==='deliver').state,'closed')
  assert.match(part.steps.find(s=>s.key==='deliver').note,/成功 1 条 · 失败 1 条/)
  const single=toolProgress({phase:4,status:'done',kind:'change2fa',accounts:[
    {id:1,status:'failed',stage:'login',reason:'2FA 动态码错误'}
  ]})
  assert.equal(single.label,'失败')
  assert.equal(single.steps.find(s=>s.state==='failed').key,'login')
  assert.equal(single.steps.find(s=>s.key==='deliver').state,'closed')
})

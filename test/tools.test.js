import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {openStore} from '../store.js'
import {createApp} from '../server.js'

function fresh(t){
  const s=openStore(':memory:',randomBytes(32))
  t.after(()=>s.close())
  return s
}
const mk=n=>Array.from({length:n},(_,i)=>({email:'u'+i+'@b.com',password:'pw',sms_url:'http://example.com/code'}))

test('tools board is closed by default and opens without CDK',async t=>{
  const s=fresh(t)
  assert.equal(s.catalog().tools.enabled,false)
  await assert.rejects(s.toolsValidate({code:'x'}),/暂未开放/)
  await assert.rejects(s.toolsSubmit({kind:'2fa',accounts:mk(1)}),/暂未开放/)
  const r=s.admin('toolsSettings',{enabled:'on',price:'9.9'})
  assert.equal(r.enabled,true); assert.equal(r.cdk,false); assert.equal(r.price,990)
  assert.equal(s.catalog().tools.enabled,true)
  assert.equal(s.catalog().tools.cdk,false)
  const out=await s.toolsSubmit({kind:'2fa',accounts:[{email:'a@b.com',password:'pw',sms_url:'http://example.com/code'}]})
  assert.match(out.token,/^[a-f0-9]{48}$/)
  assert.equal(out.total,1)
  assert.equal(s.toolsJob(out.job_id),null)
  assert.equal(s.toolsJob(out.job_id,'wrong'),null)
  const job=s.toolsJob(out.job_id,out.token)
  assert.equal(job.accounts.length,1)
  assert.equal(job.accounts[0].email,'a@b.com')
  assert.equal('token' in job,false)
  assert.match(await s.toolsExport(out.job_id,out.token),/操作","邮箱","新邮箱/)
  await assert.rejects(s.toolsExport(out.job_id,'bad'),/任务不存在/)
  s.admin('toolsSettings',{enabled:'',cdk:'',price:'0'})
  assert.equal(s.catalog().tools.enabled,false)
})

test('tools email change requires a different new mailbox and valid urls',async t=>{
  const s=fresh(t)
  s.admin('toolsSettings',{enabled:'on',price:'0'})
  await assert.rejects(s.toolsSubmit({kind:'email',accounts:[{email:'a@b.com',password:'pw',sms_url:'http://x'}]}),/有效的邮箱/)
  await assert.rejects(s.toolsSubmit({kind:'email',accounts:[{email:'a@b.com',password:'pw',sms_url:'http://x',new_email:'a@b.com',new_sms_url:'http://y'}]}),/不能与原邮箱相同/)
  await assert.rejects(s.toolsSubmit({kind:'email',accounts:[{email:'a@b.com',password:'pw',sms_url:'ftp://x',new_email:'n@b.com',new_sms_url:'http://y'}]}),/接码地址/)
  const out=await s.toolsSubmit({kind:'email',accounts:[{email:'a@b.com',password:'pw',sms_url:'http://x',new_email:'n@b.com',new_sms_url:'http://y'}]})
  assert.equal(out.total,1)
  // new mailbox sms url is optional: wait for the code entered manually on the progress page
  const manual=await s.toolsSubmit({kind:'email',accounts:[{email:'b@b.com',password:'pw',sms_url:'http://x',new_email:'m@b.com',new_sms_url:''}]})
  assert.equal(manual.total,1)
  const manualJob=s.toolsJob(manual.job_id,manual.token)
  assert.equal(manualJob.accounts[0].need_code,false)
  const job=s.toolsJob(out.job_id,out.token)
  assert.equal(job.kind,'email')
  assert.equal(job.accounts[0].new_email,'n@b.com')
})

test('tools CDK charges per successful account and rejects over-submission',async t=>{
  const s=fresh(t)
  s.admin('toolsSettings',{enabled:'on',cdk:'on',price:'9.9'})
  assert.equal(s.catalog().tools.cdk,true)
  await assert.rejects(s.toolsValidate({code:'TK-NOPE'}),/无效/)
  const issued=s.admin('toolsIssue',{name:'工具卡',uses:3,price:'19.9',count:2})
  assert.equal(issued.codes.length,2)
  assert.match(issued.codes[0],/^TK-/)
  const code=issued.codes[0]
  let v=await s.toolsValidate({code})
  assert.equal(v.total,3); assert.equal(v.used,0); assert.equal(v.inflight,0); assert.equal(v.price,1990)
  await assert.rejects(s.toolsSubmit({kind:'2fa',code:'TK-BAD',accounts:mk(1)}),/无效/)
  const j1=await s.toolsSubmit({kind:'2fa',code,accounts:mk(2)})
  assert.equal(j1.total,2)
  await assert.rejects(s.toolsSubmit({kind:'2fa',code,accounts:mk(2)}),/剩余次数不足/)
  const j2=await s.toolsSubmit({kind:'2fa',code,accounts:mk(1)})
  assert.equal(j2.total,1)
  v=await s.toolsValidate({code})
  assert.equal(v.inflight,3)
  const ov=s.admin('overview',{})
  assert.equal(ov.toolsCards.length,2)
  assert.equal(ov.toolsJobs.length,2)
  assert.equal(ov.tools_enabled,1); assert.equal(ov.tools_cdk,1); assert.equal(ov.tools_price,990)
  const card=ov.toolsCards.find(c=>code.endsWith(c.tail))
  assert.equal(s.admin('toolsVoid',{ids:[card.id]}).done,1)
  await assert.rejects(s.toolsValidate({code}),/无效或已停用/)
  assert(!JSON.stringify(s.catalog()).includes('tools_price'))
})

test('tools pages and job endpoints follow the auto job token rules',async t=>{
  const s=fresh(t)
  s.admin('toolsSettings',{enabled:'on',price:'0'})
  const out=await s.toolsSubmit({kind:'2fa',accounts:mk(1)})
  const password=randomBytes(16).toString('hex')
  const server=createApp(s,password)
  server.listen(0,'127.0.0.1'); await once(server,'listening')
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port
  const page=await fetch(base+'/tools')
  assert.equal(page.status,200)
  assert.match(await page.text(),/账号工具/)
  assert.equal((await fetch(base+'/tools.js')).status,200)
  assert.equal(await (await fetch(base+'/api/tools/job/'+out.job_id)).text(),'null')
  assert.equal((await fetch(base+'/api/tools/job/'+out.job_id+'?token='+out.token)).status,200)
  const csv=await fetch(base+'/api/tools/export?job_id='+out.job_id+'&token='+out.token)
  assert.equal(csv.status,200)
  assert.match(csv.headers.get('content-type'),/text\/csv/)
  const bad=await fetch(base+'/api/tools/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind:'2fa',accounts:[]})})
  assert.equal(bad.status,400)
})

test('tools change2fa requires the old TOTP secret and stores the job kind',async t=>{
  const s=fresh(t)
  s.admin('toolsSettings',{enabled:'on',price:'0'})
  await assert.rejects(s.toolsSubmit({kind:'change2fa',accounts:[{email:'a@b.com',password:'pw',sms_url:'http://example.com/code'}]}),/旧 2FA 密钥/)
  const out=await s.toolsSubmit({kind:'change2fa',accounts:[{email:'a@b.com',password:'pw',secret:'ABCDEFGHIJK234567',sms_url:'http://example.com/code'}]})
  assert.equal(out.total,1)
  const job=s.toolsJob(out.job_id,out.token)
  assert.equal(job.kind,'change2fa')
  assert.equal(job.accounts[0].email,'a@b.com')
  assert.match(await s.toolsExport(out.job_id,out.token),/更换2FA/)
})

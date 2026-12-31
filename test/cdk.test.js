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

test('auto job endpoints require the job token returned at submit',async t=>{
  const s=fresh(t)
  const g=s.admin('plan',{name:'自动卡',uses:5,price:100,currency:'USD',cap:0.5,mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  const r=await s.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw',sms_url:'http://example.com'}]})
  assert.match(r.token,/^[a-f0-9]{48}$/)
  assert.equal('hash' in r,false)
  assert.equal(s.autoJob(r.job_id),null)
  assert.equal(s.autoJob(r.job_id,'wrong'),null)
  const job=s.autoJob(r.job_id,r.token)
  assert.equal(job.id,r.job_id)
  assert.equal(job.accounts.length,1)
  await assert.rejects(s.autoExport(r.job_id,''),/作业不存在/)
  await assert.rejects(s.autoExport(r.job_id,'nope'),/作业不存在/)
  const exp=await s.autoExport(r.job_id,r.token)
  assert.equal(exp.filename,'auto-job-'+r.job_id+'.txt')
  assert.match(exp.type,/text\/plain/)
  await assert.rejects(s.autoExport(r.job_id,r.token,'csv'),/不支持的导出格式/)

  const password=randomBytes(16).toString('hex')
  const server=createApp(s,password)
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port
  const noTok=await fetch(base+'/api/auto/job/'+r.job_id)
  assert.equal(await noTok.text(),'null')
  assert.equal((await fetch(base+'/api/auto/job/'+r.job_id+'?token='+r.token)).status,200)
  assert.equal((await fetch(base+'/api/auto/account/1')).status,403)
  const dl=await fetch(base+'/api/auto/export?job_id='+r.job_id+'&token='+r.token)
  assert.equal(dl.status,200)
  assert.match(dl.headers.get('content-type'),/text\/plain/)
  const csvReq=await fetch(base+'/api/auto/export?job_id='+r.job_id+'&token='+r.token+'&format=csv')
  assert.equal(csvReq.status,400,'CSV 导出已去掉')
})

test('auto submit counts in-flight accounts against the CDK and rejects over-submission',async t=>{
  const s=fresh(t)
  const g=s.admin('plan',{name:'自动卡',uses:3,price:100,currency:'USD',cap:0.5,mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  const mk=n=>Array.from({length:n},(_,i)=>({account:'u'+i+'@b.com',password:'pw',sms_url:'http://example.com'}))
  const first=await s.autoSubmit({code,accounts:mk(2)})
  assert.equal(first.total,2)
  await assert.rejects(s.autoSubmit({code,accounts:mk(2)}),/剩余次数不足/)
  const second=await s.autoSubmit({code,accounts:mk(1)})
  assert.equal(second.total,1)
  const v=await s.autoValidate({code})
  assert.equal(v.inflight,3)
})

test('cdk admin: view states, extend, void batch and csv export',async t=>{
  const s=fresh(t)
  const forever=s.admin('plan',{name:'永久卡',uses:1,price:10,currency:'USD',cap:0.5,validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const timed=s.admin('plan',{name:'30天卡',uses:2,price:20,currency:'USD',cap:0.5,validity:'issue',days:30,allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const [c1]=s.admin('issue',{id:forever.id,count:1}).codes
  const [c2,c3]=s.admin('issue',{id:timed.id,count:2}).codes

  const cards=()=>s.admin('overview',{size:100}).cards
  assert.deepEqual(new Set(cards().map(c=>c.view)),new Set(['fresh']))
  const row=cards().find(c=>c.id===2)
  assert(cards().find(c=>c.id===2).until>Date.now())
  assert.equal(cards().find(c=>c.id===2).total,2)

  // extend
  assert.throws(()=>s.admin('extend',{id:1,days:5}),/永久有效/)
  assert.throws(()=>s.admin('extend',{id:2,days:0}),/1 至 3650/)
  const before=cards().find(c=>c.id===2).until
  assert.deepEqual(s.admin('extend',{id:2,days:10}),( {ok:true,days:10} ))
  assert.equal(cards().find(c=>c.id===2).until-before,10*86400000)

  // batch void skips nothing for fresh cards
  const r=s.admin('voidCards',{ids:[1,3]})
  assert.equal(r.done,2);assert.equal(r.skipped,0)
  assert.equal(cards().find(c=>c.id===1).view,'void')
  assert.throws(()=>s.admin('voidCards',{ids:[]}),/请选择/)

  // export includes filtered rows and neutralises formula-leading note text
  const all=s.admin('exportCards',{})
  assert.equal(all.count,3)
  assert.match(all.csv,/尾号/);assert.match(all.csv,/卡种/);assert.match(all.csv,/模式/)
  assert.match(all.csv,/已作废/)
  const onlyTimed=s.admin('exportCards',{state:'fresh'})
  assert.equal(onlyTimed.count,1)
})

test('admin auto jobs query is available for monitoring by cdk tail',async t=>{
  const s=fresh(t)
  const g=s.admin('plan',{name:'自动卡',uses:2,price:100,currency:'USD',cap:0.5,mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  await s.autoSubmit({code,accounts:[{account:'x@y.com',password:'pw',sms_url:'http://e'}]})
  const r=s.adminAutoJobs({q:code.slice(-6)})
  assert.equal(r.jobs.length,1)
  assert.equal(r.jobs[0].total,1)
  assert.equal('token' in r.jobs[0],false)
})

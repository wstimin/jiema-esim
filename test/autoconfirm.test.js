import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../store.js'

test('auto confirm：收到验证码时已扣 1 次，继续/取消不再重复扣；旧数据未扣的确认时补扣',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-confirm-'))
  const file=join(dir,'t.sqlite')
  const s=openStore(file,randomBytes(32))
  t.after(()=>s.close())
  const g=s.admin('plan',{name:'自动卡',uses:2,price:100,currency:'USD',cap:0.5,scope:'all',mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  const r=await s.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw',secret:'',type:'auto',sms_url:'http://example.com'}]})
  const db=new DatabaseSync(file)
  t.after(()=>db.close())
  const tok=r.token
  const setConfirm=charged=>db.prepare("UPDATE auto_accounts SET status='confirm', charged=? WHERE id=1").run(charged)
  // 新流程：收到验证码时已自动扣 1 次（charged=1），确认继续/取消都不再重复扣
  db.prepare('UPDATE cards SET used=used+1 WHERE id=1').run()
  setConfirm(1)
  await s.autoConfirm({job_id:r.job_id,token:tok,account_id:1,action:'continue'})
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,1,'继续不重复扣')
  assert.equal(db.prepare('SELECT status FROM auto_accounts WHERE id=1').get().status,'pending')
  setConfirm(1)
  await s.autoConfirm({job_id:r.job_id,token:tok,account_id:1,action:'cancel'})
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,1,'取消不重复扣')
  const acc=db.prepare('SELECT status,result FROM auto_accounts WHERE id=1').get()
  assert.equal(acc.status,'failed')
  assert.equal(acc.result,'已取消本条，未新增扣次')
  assert.equal(s.autoJob(r.job_id,tok).status,'done')
  await assert.rejects(s.autoConfirm({job_id:r.job_id,token:tok,account_id:1,action:'cancel'}),/已结束/)
  // Independent legacy rows are still awaiting confirmation. Never reopen a closed job.
  db.exec("INSERT INTO auto_jobs(id,cdk_hash,token,status,total) SELECT 2,cdk_hash,'legacy','running',2 FROM auto_jobs WHERE id=1; INSERT INTO auto_accounts(id,job_id,status,charged) VALUES(2,2,'confirm',0),(3,2,'confirm',0)")
  const receipt=await s.autoConfirm({job_id:2,token:'legacy',account_id:2,action:'cancel'})
  assert.equal(receipt.chargedNow,1)
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,2,'旧记录确认时补扣 1 次')
  await assert.rejects(s.autoConfirm({job_id:2,token:'legacy',account_id:3,action:'continue'}),/次数已用完/)
})

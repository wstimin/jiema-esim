import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../store.js'

test('auto confirm cancel/continue deducts uses and enforces remaining count',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-confirm-'))
  const file=join(dir,'t.sqlite')
  const s=openStore(file,randomBytes(32))
  t.after(()=>s.close())
  const g=s.admin('plan',{name:'自动卡',uses:2,price:100,currency:'USD',cap:0.5,scope:'all',mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  const r=await s.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw',secret:'',type:'auto',sms_url:'http://example.com'}]})
  const db=new DatabaseSync(file)
  t.after(()=>db.close())
  const setConfirm=()=>db.prepare("UPDATE auto_accounts SET status='confirm' WHERE id=1").run()
  const tok=r.token
  setConfirm()
  await s.autoConfirm({job_id:r.job_id,token:tok,account_id:1,action:'continue'})
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,1)
  assert.equal(db.prepare('SELECT status FROM auto_accounts WHERE id=1').get().status,'pending')
  setConfirm()
  await s.autoConfirm({job_id:r.job_id,token:tok,account_id:1,action:'cancel'})
  assert.equal(db.prepare('SELECT used FROM cards WHERE id=1').get().used,2)
  const acc=db.prepare('SELECT status,result FROM auto_accounts WHERE id=1').get()
  assert.equal(acc.status,'failed')
  assert.equal(acc.result,'已接受到验证码但gpt验证失败，用户取消。')
  setConfirm()
  await assert.rejects(s.autoConfirm({job_id:r.job_id,token:tok,account_id:1,action:'continue'}),/次数不足/)
})

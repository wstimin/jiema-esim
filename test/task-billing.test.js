import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../store.js'

// Synthetic ledger rows only. No credentials, suppliers or external requests.
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'mayu-billing-')),file=join(dir,'ledger.sqlite'),key=randomBytes(32)
  let store=openStore(file,key)
  const db=new DatabaseSync(file)
  t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true,maxRetries:4})})
  db.exec(`INSERT INTO goods(id,name,plan,mode) VALUES(1,'测试卡种','{"uses":8}','auto');
    INSERT INTO cards(id,gid,hash,used,sale) VALUES(1,1,'fixture',2,8000);
    INSERT INTO auto_jobs(id,cdk_hash,token,status,total,success,fail) VALUES(1,'fixture','local','running',6,1,1);
    INSERT INTO auto_accounts(id,job_id,status,charged,billing_known) VALUES
      (1,1,'done',0,1),(2,1,'confirm',1,1),(3,1,'processing',0,1),
      (4,1,'pending',0,1),(5,1,'need_code',0,1),(6,1,'failed',0,1);
    INSERT INTO orders(id,cid,state,revenue,spend,fx,auto_account_id)
      VALUES(1,1,'done',1000,0,7,1),(2,1,'charged',1000,70,7,2);
    INSERT INTO phone_orders(id,job_id,account_id,state,cost,fx,order_id)
      VALUES(1,1,2,'to_refund',100000,7,2),(2,1,3,'waiting',200000,7,NULL);`)
  const auth={job_id:1,token:'local'}
  const view=()=>store.autoJob(1,'local')
  const stop=(extra={})=>store.autoCancel({...auth,...extra})
  const single=(extra={})=>store.autoConfirm({...auth,account_id:2,action:'cancel',...extra})
  const adminReceipt=()=>store.adminAutoJobs({}).jobs[0].billing
  const ledger=()=>db.prepare('SELECT state,revenue,spend,auto_account_id FROM orders ORDER BY id').all().map(Object.values)
  const restart=()=>{store.close();store=openStore(file,key)}
  return {db,view,stop,single,ledger,restart,adminReceipt}
}

for(const singleFirst of [true,false])test('mixed cancellations keep the same debits and costs, single first = '+singleFirst,async t=>{
  const {db,view,stop,single,ledger,restart,adminReceipt}=setup(t)
  assert.equal(view().cardInflight,4)
  assert.equal(view().cardAvailable,2)
  if(singleFirst){
    const result=await single()
    assert.equal(result.chargedNow,0)
    assert.equal(result.cardInflight,3)
    assert.equal(view().status,'running')
    await assert.rejects(single(),/无需确认/)
  }
  const receipt=await stop()
  assert.equal(receipt.cancelled,singleFirst?3:4)
  assert.equal(receipt.chargedNow,0)
  assert.equal(receipt.cardUsed,2)
  assert.equal(receipt.cardAvailable,6)
  assert.deepEqual(ledger(),[['done',1000,0,1],['charged',1000,70,2],['cost',0,140,3]])
  const r=view()
  assert.equal(r.status,'cancelled')
  assert.deepEqual(adminReceipt(),r.billing)
  assert.deepEqual([r.success,r.fail],[1,5])
  assert.deepEqual(r.billing,{debited:2,exact:true,review:0,cancelled:4,failed:1,legacyConfirm:0,open:0})
  assert.equal(r.accounts[1].billing.cancelledBy,singleFirst?'single':'job')
  assert(r.accounts.filter(x=>x.billing.cancelledBy).every(x=>x.finished>0))
  assert.equal(db.prepare('SELECT state FROM phone_orders WHERE id=2').get().state,'to_refund')
  await assert.rejects(stop(),/已结束/)
  await assert.rejects(single(),/已结束/)
  restart()
  assert.equal(view().cardUsed,2)
  assert.equal(view().billing.cancelled,4)
  assert.equal(ledger().length,3)
})

test('an old preview, wrong job identity or non-confirm row cannot cancel or debit',async t=>{
  const {stop,single,view,ledger}=setup(t)
  await assert.rejects(stop({token:'wrong'}),/不存在/)
  await assert.rejects(single({account_id:3}),/无需确认/)
  await assert.rejects(stop({expectedOpen:5,expectedUsed:2}),/重新核对/)
  await assert.rejects(stop({expectedOpen:4,expectedUsed:1}),/重新核对/)
  assert.equal(view().billing.open,4)
  assert.equal(ledger().length,2)
  await stop({expectedOpen:4,expectedUsed:2})
  assert.equal(view().status,'cancelled')
})

test('whole cancellation rolls back all statuses and costs if receipt write fails',async t=>{
  const {db,stop,view,ledger}=setup(t)
  db.exec("CREATE TRIGGER simulate_failure BEFORE UPDATE OF status ON auto_jobs BEGIN SELECT RAISE(ABORT,'fixture interruption'); END")
  await assert.rejects(stop(),/fixture interruption/)
  assert.equal(view().billing.open,4)
  assert.equal(view().billing.cancelled,0)
  assert.equal(ledger().length,2)
  assert.equal(db.prepare('SELECT state FROM phone_orders WHERE id=2').get().state,'waiting')
  db.exec('DROP TRIGGER simulate_failure')
  await stop()
  assert.equal(ledger().length,3)
})

test('legacy unbilled confirm is never retroactively charged by whole cancellation',async t=>{
  const {db,view,stop,ledger}=setup(t)
  db.exec("UPDATE auto_accounts SET status='confirm',billing_known=0 WHERE id=4")
  assert.equal(view().billing.legacyConfirm,1)
  assert.equal(view().billing.exact,false)
  const receipt=await stop()
  assert.equal(receipt.cardUsed,2)
  assert.equal(ledger().filter(r=>r[0]==='charged').length,1)
})

test('legacy single debit and order are atomic, including duplicate cancellation',async t=>{
  const {db,view,single,ledger}=setup(t)
  db.exec(`UPDATE auto_accounts SET status='confirm',billing_known=0 WHERE id=4;
    CREATE TRIGGER simulate_failure BEFORE UPDATE OF cancel_scope ON auto_accounts BEGIN SELECT RAISE(ABORT,'fixture interruption'); END`)
  await assert.rejects(single({account_id:4}),/fixture interruption/)
  assert.equal(view().cardUsed,2)
  assert.equal(ledger().length,2)
  assert.equal(view().accounts[3].charged,false)
  db.exec('DROP TRIGGER simulate_failure')
  const attempts=await Promise.allSettled([single({account_id:4}),single({account_id:4})])
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1)
  assert.equal(view().cardUsed,3)
  assert.equal(ledger().length,3)
  assert.equal(view().accounts[3].billing.debited,1)
})

test('restart closes unassigned purchase costs once and does not reopen interrupted records',t=>{
  const {db,view,restart,ledger}=setup(t)
  db.exec("UPDATE phone_orders SET state='review' WHERE id=2")
  restart()
  assert.equal(view().accounts[2].status,'failed')
  assert.equal(view().cardUsed,2)
  assert.equal(view().billing.failed,2)
  assert.deepEqual(ledger()[2],['cost',0,140,3])
  restart()
  assert.equal(ledger().length,3)
})

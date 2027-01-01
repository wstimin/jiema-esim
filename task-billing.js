// Financial projections never infer debits from a task's failure count.
// Rows created before order linkage was introduced can only give a lower bound.
export function taskBilling({db,one,all,run,add}){
  add('orders','auto_account_id INTEGER')
  add('auto_accounts','cancel_scope TEXT')
  add('auto_accounts','billing_review INTEGER NOT NULL DEFAULT 0')
  add('auto_accounts','billing_known INTEGER NOT NULL DEFAULT 0')
  db.exec('CREATE INDEX IF NOT EXISTS auto_billing_rows ON orders(auto_account_id,state) WHERE auto_account_id IS NOT NULL')

  function cardBalance(hash){
    const card=one('SELECT c.used,g.plan FROM cards c JOIN goods g ON g.id=c.gid WHERE c.hash=?',hash)
    if(!card)return {cardUsed:null,cardTotal:null,cardInflight:null,cardAvailable:null}
    const cardUsed=Number(card.used||0),cardTotal=card.plan?JSON.parse(card.plan)?.uses||1:1
    const cardInflight=one(`SELECT count(*) n FROM auto_accounts a JOIN auto_jobs j ON j.id=a.job_id
      WHERE j.cdk_hash=? AND j.status IN ('pending','running')
      AND a.status IN ('pending','processing','confirm','need_code')`,hash).n
    return {cardUsed,cardTotal,cardInflight,cardAvailable:Math.max(0,cardTotal-cardUsed-cardInflight)}
  }

  function annotate(jobs,accounts){
    if(!jobs.length)return jobs
    const byId=new Map(jobs.map(job=>[job.id,job]))
    const records=new Map((accounts||[]).map(account=>[account.id,account]))
    for(const job of jobs)job.billing={debited:0,exact:true,review:0,cancelled:0,failed:0,legacyConfirm:0,open:0}
    const ledger=all(`SELECT a.job_id,a.status,a.id,a.charged,a.cancel_scope,a.billing_known,a.billing_review,
        count(o.id) billed, count(CASE WHEN o.state='charged' THEN 1 END) rejected,
        count(CASE WHEN o.state='done' THEN 1 END) delivered
      FROM auto_accounts a LEFT JOIN orders o ON o.auto_account_id=a.id AND o.state IN ('done','charged')
      WHERE a.job_id IN (${jobs.map(()=>'?').join(',')}) GROUP BY a.id`,...byId.keys())
    for(const row of ledger){
      const account=records.get(row.id)
      const billing=byId.get(row.job_id).billing
      const charged=!!row.charged||row.rejected>0,completed=row.status==='done'
      const exact=!row.billing_review&&!!row.billing_known&&charged===(row.rejected>0)&&row.delivered===Number(completed)
      // Old success records without a linked ledger cannot prove a debit.
      const debited=Math.max(row.billed,Number(charged))
      const legacyConfirm=row.status==='confirm'&&!charged
      if(account){
        account.charged=charged
        account.billing={debited,exact,review:!!row.billing_review,legacyConfirm,cancelledBy:row.cancel_scope}
      }
      billing.debited+=debited
      if(row.billing_review)billing.review++
      if(!exact)billing.exact=false
      if(row.cancel_scope)billing.cancelled++
      else if(row.status==='failed')billing.failed++
      if(legacyConfirm)billing.legacyConfirm++
      if(['pending','processing','confirm','need_code'].includes(row.status))billing.open++
    }
    return jobs
  }

  // Keep old clients' fail count inclusive of cancelled rows. The separate
  // cancellation field is available for clients that render four categories.
  function recount(jobId,when,cancel=false){
    const {success,fail,remaining}=one(`SELECT
      count(CASE WHEN status='done' THEN 1 END) success,
      count(CASE WHEN status='failed' THEN 1 END) fail,
      count(CASE WHEN status IN ('pending','processing','confirm','need_code') THEN 1 END) remaining
      FROM auto_accounts WHERE job_id=?`,jobId)
    const terminal=cancel?'cancelled':remaining?null:'done'
    run(`UPDATE auto_jobs SET success=?,fail=?,status=coalesce(?,status),finished=CASE WHEN ? IS NULL THEN finished ELSE ? END
      WHERE id=? AND status IN ('pending','running')`,success,fail,terminal,terminal,when,jobId)
  }
  return {annotate,cardBalance,recount}
}

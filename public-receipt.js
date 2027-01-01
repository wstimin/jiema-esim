// Public job receipts deliberately omit identity, phone, messages and free-form logs.
// Keep an explicit allowlist so future store fields are private by default.
const rowStates=new Set(['pending','processing','need_code','confirm','done','failed','skipped'])
const jobStates=new Set(['pending','running','done','failed','cancelled'])
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null

function publicBilling(data,summary=false){
  if(!data)return null
  const debited=count(data.debited)
  const common={debited,exact:data.exact===true&&debited!==null}
  if(summary)return {...common,review:count(data.review),cancelled:count(data.cancelled),
    failed:count(data.failed),legacyConfirm:count(data.legacyConfirm),open:count(data.open)}
  return {...common,review:!!data.review,legacyConfirm:!!data.legacyConfirm,
    cancelledBy:['single','job'].includes(data.cancelledBy)?data.cancelledBy:data.cancelledBy?'cancelled':null}
}

export function publicTaskReceipt(job){
  if(!job)return null
  return {
    id:count(job.id),status:jobStates.has(job.status)?job.status:'unknown',
    total:count(job.total),success:count(job.success),fail:count(job.fail),
    billing:publicBilling(job.billing,true),
    cardTotal:count(job.cardTotal),cardUsed:count(job.cardUsed),
    cardInflight:count(job.cardInflight),cardAvailable:count(job.cardAvailable),
    accounts:job.accounts.map(row=>({
      id:count(row.id),status:rowStates.has(row.status)?row.status:'unknown',
      need_code:row.need_code===true,billing:publicBilling(row.billing)
    }))
  }
}

const toolKind=kind=>['2fa','change2fa','email','login'].includes(kind)?kind:'unknown'
const codeLabels=new Set(['邮箱验证码','新邮箱验证码'])
export function publicToolReceipt(job){
  if(!job)return null
  return {
    id:count(job.id),kind:toolKind(job.kind),status:jobStates.has(job.status)?job.status:'unknown',
    mode:['card','free'].includes(job.mode)?job.mode:'unknown',
    total:count(job.total),success:count(job.success),fail:count(job.fail),
    accounts:job.accounts.map(row=>({
      id:count(row.id),kind:toolKind(row.kind),status:rowStates.has(row.status)?row.status:'unknown',
      need_code:row.need_code===true,
      code_label:row.need_code===true&&codeLabels.has(row.code_label)?row.code_label:''
    }))
  }
}

export function publicTaskBalance(card){
  return {...publicToolBalance(card),expires:count(card.expires),mode:card.mode==='auto'?'auto':'manual'}
}

export function publicToolBalance(card){
  return {total:count(card.total),used:count(card.used),inflight:count(card.inflight)}
}

// Presentation only. Never infer charges from the number of successful or failed rows.
const valid=n=>Number.isSafeInteger(n)&&n>=0
export const value=n=>valid(n)?String(n):'—'
export function debitText(b){
  if(!b||!valid(b.debited))return '扣次待核对'
  if(b.review||!b.exact)return b.debited?'至少已扣 '+b.debited+' 次，待核对':'扣次待核对'
  return '已扣 '+b.debited+' 次'
}

export function billNote(b){
  if(!b||!valid(b.debited))return '扣次明细不完整，请联系商家核对。'
  if(b.review)return '有 '+value(b.review)+' 条结算待核对，当前显示的次数可能不完整。'
  if(!b.exact)return '历史账单关联不完整，无法确认最终扣次。'
  if(b.legacyConfirm)return '含 '+value(b.legacyConfirm)+' 条旧版未扣记录。单条确认或取消补扣 1 次，整单取消不补扣。'
  return '成功或收到手机验证码后验证被拒，每次扣 1 次。普通失败不新增扣次。'
}

export function balanced(r){
  const {cardTotal:total,cardUsed:used,cardInflight:held,cardAvailable:available}=r
  return [total,used,held,available].every(valid)&&used+held+available===total
}

export function balanceText(r){
  const {cardTotal:total,cardUsed:used,cardInflight:held,cardAvailable:available}=r
  if(total===null)return '卡片不可用，请与商家核对历史账单。'
  if(!balanced(r))
    return '卡片余额待核对，暂不显示可用次数。'
  return '总计 '+total+' 次 · 已用 '+used+' · 预留 '+held+' · 可用 '+available
}

const rowNames=new Map([['pending','待处理'],['processing','处理中'],['need_code','等待输入'],
    ['confirm','待确认'],['done','已完成'],['failed','失败'],['skipped','已跳过']])
export function rowLabel(row){
  if(row.billing?.cancelledBy)return '已取消'
  return rowNames.get(row.status)||'待核对'
}

export function rowCharge(row){
  const b=row.billing
  if(!b)return '扣次待核对'
  let note=''
  if(b.legacyConfirm)note=' · 旧版未扣，单条确认或取消补扣 1 次'
  else if(row.status==='confirm'&&b.exact&&b.debited>0&&!b.review)note=' · 单条取消不重复扣次'
  return debitText(b)+note
}

export function issueText(status){
  if(status===404||status===401||status===403)return '当前无法查看这笔账单，请联系商家核对。'
  if(status===429)return '请求过于频繁，最新状态尚未确认。'
  if(status>=500)return '服务暂时不可用，最新结算结果尚未确认。'
  return '未能更新账单，当前扣次尚未确认。'
}

// Drop plaintext card values from older sessions even when the catalog is unavailable.
export function scrubSession(storage,key){
  try{
    const saved=JSON.parse(storage.getItem(key)||'null')
    if(!saved)return
    if(!valid(saved.jobId)||!saved.jobId||typeof saved.token!=='string'||!saved.token){
      storage.removeItem(key)
      return
    }
    storage.setItem(key,JSON.stringify({jobId:saved.jobId,token:saved.token}))
  }catch{
    try{storage.removeItem(key)}catch{}
  }
}

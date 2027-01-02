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

// Read-only progress view for the auto job. Only known states and masked counts are shown.
const autoStages=['验证兑换码','导入任务','提交处理','处理账号','交付结果']
export function autoProgress({phase=1,status='',accounts=[],total=0,success=null,stale=false}={}){
  const rows=['等待验证自动模式 CDK。','粘贴账号列表并检查格式。','提交后生成任务记录。','尚未开始。','完成后可导出结果。']
  const states=Array(5).fill('future')
  const list=Array.isArray(accounts)?accounts:[]
  const count=valid(total)&&total>0?total:list.length
  const finished=valid(success)?success:list.filter(a=>a.status==='done').length
  const needCode=list.filter(a=>a.need_code).length
  const confirm=list.filter(a=>a.status==='confirm').length
  const terminal=['done','failed','cancelled'].includes(status)
  const view=(label,tone='normal')=>({label,tone,steps:autoStages.map((title,i)=>({title,note:rows[i],state:states[i]}))})
  const done=n=>states.fill('done',0,n)
  if(stale&&!terminal){
    done(3);states[3]='review';states[4]='review'
    rows[3]='最新处理状态尚未确认。'
    rows[4]='结果与扣次待核对，请勿重复提交。'
    return view('状态待核对','review')
  }
  if(phase<=1&&!terminal){states[0]='current';return view('未验证')}
  if(phase===2&&!terminal){done(1);states[1]='current';rows[0]='已确认自动模式 CDK。';return view('待提交')}
  if(!terminal&&phase<4){
    done(3);states[3]='current'
    rows[0]='已确认自动模式 CDK。';rows[1]='已接收 '+count+' 条账号记录。';rows[2]='已提交并生成任务。'
    rows[3]=status==='pending'?'任务已提交，等待处理。':'正在逐条处理账号。'
    if(status!=='pending'&&confirm)rows[3]='有 '+confirm+' 条待确认。'
    else if(status!=='pending'&&needCode)rows[3]='有 '+needCode+' 条等待输入邮箱验证码。'
    rows[4]='完成后可导出结果。'
    return view(status==='pending'?'待处理':'处理中')
  }
  done(3)
  rows[0]='已确认自动模式 CDK。';rows[1]='已接收 '+count+' 条账号记录。';rows[2]='已提交并生成任务。'
  if(status==='failed'){
    states[3]='review';states[4]='review'
    rows[3]='任务处理失败。';rows[4]='结果与扣次待核对，请查看账单明细。'
    return view('任务失败','review')
  }
  if(status==='cancelled'){
    states[3]='closed';states[4]='closed'
    rows[3]='任务已取消，保留已完成记录。';rows[4]='可导出已完成的记录。'
    return view('已取消','neutral')
  }
  if(status==='done'){
    states.fill('done')
    rows[3]='已完成 '+finished+' / '+count+' 条记录。'
    rows[4]='可在下方导出结果。'
    return view('已完成','settled')
  }
  states[3]='review';states[4]='review'
  rows[3]='最新处理状态尚未确认。';rows[4]='结果与扣次待核对，请查看账单明细。'
  return view('待核对','review')
}

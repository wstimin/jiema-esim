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
const autoStages=[
  ['verify','验证兑换码'],['import','导入账号'],['submit','提交任务'],['process','处理账号'],
  ['code','填写邮箱验证码'],['confirm','等待确认'],['deliver','交付结果']
]
export function autoProgress({phase=1,status='',accounts=[],total=0,success=null,stale=false}={}){
  const list=Array.isArray(accounts)?accounts:[]
  const count=valid(total)&&total>0?total:list.length
  const finished=valid(success)?success:list.filter(a=>a.status==='done').length
  const waiting=list.filter(a=>a.need_code).length
  const confirm=list.filter(a=>a.status==='confirm').length
  const terminal=['done','failed','cancelled'].includes(status)
  const rows={
    verify:'等待验证自动模式 CDK。',
    import:'粘贴账号列表并检查格式。',
    submit:'提交后生成任务记录。',
    process:'尚未开始。',
    code:'需要手填验证码时会在这里提示。',
    confirm:'有记录待确认时会在这里处理。',
    deliver:'完成后可导出结果。'
  }
  const hidden={code:true,confirm:true}
  const states={}
  for(const [key] of autoStages)states[key]='future'
  const mark=(key,state,note)=>{states[key]=state;if(note!==undefined)rows[key]=note}
  const doneThrough=n=>{autoStages.slice(0,n).forEach(([key])=>states[key]='done')}
  const view=(label,tone='normal')=>({
    label,tone,
    codeKey:waiting?'code':'',
    confirmKey:confirm?'confirm':'',
    steps:autoStages.map(([key,title])=>({key,title,note:rows[key],state:states[key],hidden:!!hidden[key]}))
  })
  if(stale&&!terminal){
    doneThrough(4)
    mark('process','review','最新处理状态尚未确认。')
    mark('deliver','review','结果与扣次待核对，请勿重复提交。')
    return view('状态待核对','review')
  }
  if(phase<=1&&!terminal){mark('verify','current');return view('未验证')}
  if(phase===2&&!terminal){
    mark('verify','done','已确认自动模式 CDK。')
    mark('import','current')
    return view('待提交')
  }
  if(!terminal&&phase<4){
    mark('verify','done','已确认自动模式 CDK。')
    mark('import','done','已接收 '+count+' 条账号记录。')
    mark('submit','done','已提交并生成任务。')
    if(status==='pending'){mark('process','current','任务已提交，等待处理。');return view('待处理')}
    if(waiting){
      hidden.code=false
      mark('process','done','已提交处理，等待输入验证码。')
      mark('code','current',waiting+' 条等待输入邮箱验证码。')
    }else if(confirm){
      hidden.confirm=false
      mark('process','done','已处理完成，等待确认。')
      mark('confirm','current',confirm+' 条待确认。')
    }else{
      mark('process','current','正在逐条处理账号。')
    }
    if(waiting&&confirm){hidden.confirm=false;mark('confirm','future',confirm+' 条待确认。')}
    mark('deliver','future','完成后可导出结果。')
    return view(waiting?'待输入验证码 '+waiting:confirm?'待确认 '+confirm:'处理中',waiting||confirm?'review':'normal')
  }
  mark('verify','done','已确认自动模式 CDK。')
  mark('import','done','已接收 '+count+' 条账号记录。')
  mark('submit','done','已提交并生成任务。')
  if(status==='failed'){
    mark('process','review','任务处理失败。')
    mark('deliver','review','请查看每条记录的原因与账单明细。')
    return view('任务失败','review')
  }
  if(status==='cancelled'){
    mark('process','closed','任务已取消，保留已完成记录。')
    mark('deliver','closed','可导出已完成的记录。')
    return view('已取消','neutral')
  }
  if(status==='done'){
    const failedList=list.filter(a=>a.status==='failed')
    if(!failedList.length){
      mark('process','done','已完成 '+finished+' / '+count+' 条记录。')
      mark('deliver','done','可在下方导出结果。')
      return view('已完成','settled')
    }
    const order=autoStages.map(([key])=>key)
    const failStep=a=>{
      if(['process','code','confirm'].includes(a.stage))return a.stage
      const reason=String(a.reason||'')
      if(/验证码/.test(reason))return 'code'
      if(/收到验证码|验证未通过/.test(reason))return 'confirm'
      return 'process'
    }
    const failedSteps=failedList.map(failStep)
    if(failedSteps.includes('code'))hidden.code=false
    if(failedSteps.includes('confirm'))hidden.confirm=false
    const failKey=failedSteps.reduce((a,b)=>order.indexOf(a)<=order.indexOf(b)?a:b)
    const failAt=order.indexOf(failKey)
    const firstFailed=failedList[failedSteps.indexOf(failKey)]
    for(const [key] of autoStages){
      if(key==='deliver'||hidden[key])continue
      const i=order.indexOf(key)
      if(i<failAt){states[key]='done';if(rows[key]==='尚未开始。')rows[key]='已完成。'}
      else if(i===failAt){states[key]='failed';rows[key]='失败原因：'+(firstFailed.reason||'任务失败')}
      else states[key]='future'
    }
    rows.verify='已确认自动模式 CDK。'
    rows.import='已接收 '+count+' 条账号记录。'
    rows.submit='已提交并生成任务。'
    if(failAt>3)rows.process='已完成。'
    states.deliver='closed'
    rows.deliver='成功 '+finished+' 条 · 失败 '+failedList.length+' 条。'
    return view(finished>0?'部分失败':'失败','review')
  }
  mark('process','review','最新处理状态尚未确认。')
  mark('deliver','review','结果与扣次待核对，请查看账单明细。')
  return view('待核对','review')
}

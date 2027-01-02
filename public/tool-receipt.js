import {balanceText} from './auto-receipt.js'

// A card balance is a snapshot. Neither that snapshot nor successful rows prove a job debit.
export function toolBalance(card){
  const {total,used,inflight}=card
  if(![total,used,inflight].every(n=>Number.isSafeInteger(n)&&n>=0)||used+inflight>total)
    return '卡片余额待核对，暂不显示可用次数。'
  return balanceText({cardTotal:total,cardUsed:used,cardInflight:inflight,cardAvailable:total-used-inflight})
}

export function toolBill(mode){
  if(mode==='free')return {title:'本单提交时免费',note:'未使用工具卡，不扣卡片次数。',review:false}
  if(mode==='card')return {title:'本单使用工具卡',note:'流水按卡片汇总，无法确认本单扣次。请以卡片账单为准，成功数不代表已扣次数。',review:true}
  return {title:'本单费用待核对',note:'缺少提交时的收费记录，请联系商家核对。',review:true}
}

const TOOL_KIND_NAME={'2fa':'开启 2FA',change2fa:'更换 2FA',email:'换绑邮箱',login:'邮箱转换格式'}
// Steps per tool kind, matching the real worker order.
const TOOL_STEPS={
  '2fa':[['login','登录账号'],['register','注册 2FA'],['activate','激活 2FA']],
  change2fa:[['login','登录账号'],['register','注册新 2FA'],['activate','激活并移除旧因子']],
  email:[['login','登录原账号'],['apply','提交换绑申请'],['newcode','等待新邮箱验证码'],['verifyNew','验证并确认']],
  login:[['login','登录账号'],['token','换取令牌']]
}
const TOOL_STAGE_STEP={
  '2fa':{login:'login',register:'register',activate:'activate',done:'deliver'},
  change2fa:{login:'login',register:'register',activate:'activate',cleanup:'activate',done:'deliver'},
  email:{login:'login',apply:'apply',newcode:'newcode',verify:'verifyNew',done:'deliver'},
  login:{login:'login',token:'token',done:'deliver'}
}
const validCount=n=>Number.isSafeInteger(n)&&n>=0
// Read-only progress view for the tools job. Never include account identities or raw results.
export function toolProgress({phase=1,status='',accounts=[],total=0,stale=false,kind='2fa',cdk=true}={}){
  const list=Array.isArray(accounts)?accounts:[]
  const count=validCount(total)&&total>0?total:list.length
  const ended=list.filter(a=>['done','failed','skipped'].includes(a.status)).length
  const waiting=list.filter(a=>a.need_code)
  const active=list.filter(a=>!['done','failed','skipped'].includes(a.status))
  const terminal=['done','failed','cancelled'].includes(status)
  const k=Object.hasOwn(TOOL_KIND_NAME,kind)?kind:'2fa'
  const defs=[['verify',cdk?'验证兑换码':'确认收费状态'],['import','导入账号'],...TOOL_STEPS[k],['deliver','交付结果']]
  const order=defs.map(([key])=>key)
  const rows={
    verify:cdk?'等待验证账号工具 CDK。':'当前免费开放，无需兑换码。',
    import:'选择工具类型并粘贴账号。',
    deliver:'完成后可导出结果。'
  }
  for(const [key] of defs)if(rows[key]===undefined)rows[key]='尚未开始。'
  const hidden={newcode:true}
  const states={}
  for(const key of order)states[key]='future'
  const mark=(key,state,note)=>{if(key in states){states[key]=state;if(note!==undefined)rows[key]=note}}
  const waitingNew=waiting.some(a=>a.code_label==='新邮箱验证码')
  const codeKey=waiting.length?(waitingNew&&k==='email'?'newcode':'login'):''
  const view=(label,tone='normal')=>{
    if(codeKey)hidden[codeKey]=false
    return {label,tone,codeKey,steps:defs.map(([key,title])=>({key,title,note:rows[key],state:states[key],hidden:!!hidden[key]}))}
  }
  const cdkNote=()=>mark('verify','done',cdk?'已确认账号工具 CDK。':'当前免费开放。')
  const loginKey=TOOL_STEPS[k][0][0]
  if(stale&&!terminal){
    cdkNote()
    mark('import','done','已接收 '+count+' 条账号记录。')
    mark(loginKey,'review','最新处理状态尚未确认。')
    mark('deliver','review','结果与扣次待核对，请勿重复提交。')
    return view('状态待核对','review')
  }
  if(phase<=1&&!terminal){mark('verify','current');return view('未验证')}
  if(phase===2&&!terminal){
    cdkNote()
    mark('import','current')
    return view('待提交')
  }
  if(!terminal&&phase<4){
    cdkNote()
    mark('import','done','已接收 '+count+' 条账号记录。')
    const loginIndex=order.indexOf(loginKey)
    if(status==='pending'){
      mark(loginKey,'current','任务已提交，等待处理。')
      return view('待处理')
    }
    const map=TOOL_STAGE_STEP[k]
    let curIndex=loginIndex
    for(const a of active){
      let key=map[a.stage]||''
      if(a.need_code)key=waitingNew&&k==='email'?'newcode':map.login
      const idx=order.indexOf(key)
      if(idx>curIndex)curIndex=idx
    }
    curIndex=Math.min(curIndex,order.length-2)
    const curKey=order[curIndex]
    for(let i=0;i<order.length;i++){
      const key=order[i]
      if(i<curIndex){states[key]=states[key]==='done'?states[key]:'done';if(rows[key]==='尚未开始。')rows[key]='已完成。'}
      else if(i===curIndex)states[key]='current'
      else states[key]='future'
    }
    rows[curKey]=waiting.length
      ?waiting.length+' 条等待输入'+(waitingNew&&k==='email'?'新邮箱':'')+'验证码。'
      :'正在处理 '+(active.length||count)+' 条账号。'
    mark('deliver','future','完成后可导出结果。')
    return view(waiting.length?'待输入验证码 '+waiting.length:'处理中',waiting.length?'review':'normal')
  }
  cdkNote()
  mark('import','done','已接收 '+count+' 条账号记录。')
  if(status==='failed'){
    mark(loginKey,'review','任务处理失败。')
    mark('deliver','review','请查看每条记录的原因与账单明细。')
    return view('任务失败','review')
  }
  if(status==='cancelled'){
    for(const [key] of defs)if(key!=='deliver'){states[key]='closed';if(rows[key]==='尚未开始。')rows[key]='已停止。'}
    mark('deliver','closed','任务已取消，保留已完成记录。')
    return view('已取消','neutral')
  }
  if(status==='done'){
    const failedList=list.filter(a=>a.status==='failed')
    if(!failedList.length){
      for(const [key] of defs)if(!hidden[key]){states[key]='done';if(rows[key]==='尚未开始。')rows[key]='已完成。'}
      rows.deliver='已完成 '+ended+' / '+count+' 条记录。'
      return view('已完成','settled')
    }
    const map=TOOL_STAGE_STEP[k]
    const failStep=a=>{
      const key=map[a.stage]
      return key&&key!=='deliver'?key:loginKey
    }
    const failedSteps=failedList.map(failStep)
    if(failedSteps.includes('newcode'))hidden.newcode=false
    const failKey=failedSteps.reduce((a,b)=>order.indexOf(a)<=order.indexOf(b)?a:b)
    const failAt=order.indexOf(failKey)
    const firstFailed=failedList[failedSteps.indexOf(failKey)]
    const succCount=list.filter(a=>a.status==='done').length
    for(const [key] of defs){
      if(key==='deliver'||hidden[key])continue
      const i=order.indexOf(key)
      if(i<failAt){states[key]='done';if(rows[key]==='尚未开始。')rows[key]='已完成。'}
      else if(i===failAt){states[key]='failed';rows[key]='失败原因：'+(firstFailed.reason||'任务失败')}
      else states[key]='future'
    }
    states.deliver='closed'
    rows.deliver='成功 '+succCount+' 条 · 失败 '+failedList.length+' 条。'
    return view(succCount>0?'部分失败':'失败','review')
  }
  mark(loginKey,'review','最新处理状态尚未确认。')
  mark('deliver','review','结果与扣次待核对，请查看账单明细。')
  return view('待核对','review')
}

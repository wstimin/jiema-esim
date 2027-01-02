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

const TOOL_STAGES={'2fa':'开启 2FA',change2fa:'更换 2FA',email:'换绑邮箱',login:'转换格式'}
const validCount=n=>Number.isSafeInteger(n)&&n>=0
// Read-only progress view for the tools job. Never include account identities or raw results.
export function toolProgress({phase=1,status='',accounts=[],total=0,stale=false,kind='2fa',cdk=true}={}){
  const stageName=TOOL_STAGES[kind]||'处理账号'
  const titles=[cdk?'验证兑换码':'确认收费状态','选择工具','提交处理',stageName,'交付结果']
  const rows=[cdk?'等待验证账号工具 CDK。':'当前免费开放，无需兑换码。','选择工具类型并粘贴账号。','提交后生成任务记录。','尚未开始。','完成后可导出结果。']
  const states=Array(5).fill('future')
  const list=Array.isArray(accounts)?accounts:[]
  const count=validCount(total)&&total>0?total:list.length
  const ended=list.filter(a=>['done','failed','skipped'].includes(a.status)).length
  const needCode=list.filter(a=>a.need_code).length
  const terminal=['done','failed','cancelled'].includes(status)
  const view=(label,tone='normal')=>({label,tone,steps:titles.map((title,i)=>({title,note:rows[i],state:states[i]}))})
  const done=n=>states.fill('done',0,n)
  if(stale&&!terminal){
    done(3);states[3]='review';states[4]='review'
    rows[3]='最新处理状态尚未确认。'
    rows[4]='结果与扣次待核对，请勿重复提交。'
    return view('状态待核对','review')
  }
  if(phase<=1&&!terminal){states[0]='current';return view('未验证')}
  if(phase===2&&!terminal){
    done(1);states[1]='current'
    rows[0]=cdk?'已确认账号工具 CDK。':'当前免费开放。'
    return view('待提交')
  }
  if(!terminal&&phase<4){
    done(3);states[3]='current'
    rows[0]=cdk?'已确认账号工具 CDK。':'当前免费开放。'
    rows[1]='已选择'+stageName+'。'
    rows[2]='已接收 '+count+' 条账号记录并提交。'
    rows[3]=status==='pending'?'任务已提交，等待处理。':'正在逐条处理账号。'
    if(status!=='pending'&&needCode)rows[3]='有 '+needCode+' 条等待输入邮箱验证码。'
    rows[4]='完成后可导出结果。'
    return view(status==='pending'?'待处理':'处理中')
  }
  done(3)
  rows[0]=cdk?'已确认账号工具 CDK。':'当前免费开放。'
  rows[1]='已选择'+stageName+'。'
  rows[2]='已接收 '+count+' 条账号记录并提交。'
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
    rows[3]='已处理 '+ended+' / '+count+' 条记录。'
    rows[4]='可在下方导出结果。'
    return view('已完成','settled')
  }
  states[3]='review';states[4]='review'
  rows[3]='最新处理状态尚未确认。';rows[4]='结果与扣次待核对，请查看账单明细。'
  return view('待核对','review')
}

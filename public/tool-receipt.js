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

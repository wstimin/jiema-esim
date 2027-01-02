import {$,esc} from './common.js'

// Use only known status labels. Never render provider notes or account data in a receipt.
const receipts=new Map([
  ['done',['已扣 1 次','settled']],
  ['waiting',['冻结 1 次','hold']],
  ['buying',['冻结 1 次','hold']],
  ['review',['冻结待核对','hold']],
  ['declined',['未扣次','neutral']],
  ['refunded',['冻结已释放','settled']],
  ['to_refund',['旧单待退号','neutral']],
  ['cost',['未扣次','neutral']],
  ['closed',['已取消','neutral']],
  ['void',['已作废','neutral']],
  ['expired',['已到期','neutral']]
])
const chinaTime=new Intl.DateTimeFormat('zh-CN',{
  timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23'
})
function receiptTime(ms){
  return Number.isSafeInteger(ms)&&ms>0&&ms<=8640000000000000?chinaTime.format(ms):'时间待核对'
}
export function recordMarkup(rows){
  return rows.slice(0,20).map(row=>{
    const [state,tone]=receipts.get(row?.state)||['待核对','hold']
    const ref=Number.isSafeInteger(row?.id)&&row.id>0?'订单 #'+row.id:'编号待核对'
    return `<li><strong>${ref}</strong><span>${esc(receiptTime(row?.started))}</span><b class="recordState ${tone}">${state}</b></li>`
  }).join('')
}

export function problemTitle(status){
  if(status===429)return '请求过于频繁'
  if(status===503)return '服务暂时不可用'
  if(status>=500)return '暂时无法读取服务状态'
  if(status===400)return '卡片或订单状态未确认'
  return status?'请求未完成':'连接中断'
}

export function accountNotice(card){
  if(!card)return null
  if(card.problem)return [card.problem,card.name?
    '页面保留上次读取的记录。最新扣次尚未确认，请勿重复提交。':
    '未取得有效记录，无法判断本次是否扣次。请勿重复提交。']
  if(card.state==='review')return ['订单待核对','当前冻结 1 次。请等待核对结果，暂时不要重复提交。']
  if(card.state==='refunded')return ['冻结已释放','原订单的冻结已解除。现金退款需另行核对。','settled']
  if(card.state==='fresh'&&card.history?.[0]?.state==='declined')return ['本次未扣次','最近一笔取号明确失败，未消耗卡片次数。']
  if(card.state==='expired')return ['号码已到期','号码到期不会撤销原有扣次。请以订单记录为准。']
  if(card.state==='waiting'&&card.switchAt)return ['换号申请待确认','缓冲期内仍可能扣次，请以最终记录为准。']
  if(card.warning)return ['部分信息未更新','项目数据暂时不可用，已入账的记录不受影响。']
  return null
}

function setText(node,value){
  if(node.textContent!==value)node.textContent=value
}

// Filter only the already masked rows in this document. Never send or cache a query.
function filterRecords(){
  const active=$('[data-receipts][aria-pressed="true"]').dataset.receipts
  const query=$('#receiptQuery').value.trim().replace(/^订单\s*/,'').replace(/^#/,'')
  const rows=$('#recordList').children
  let count=0
  for(const row of rows){
    const match=active==='all'||row.querySelector('b').classList.contains(active)
    row.hidden=!match||!row.querySelector('strong').textContent.includes(query)
    if(!row.hidden)count++
  }
  $('#receiptEmpty').hidden=rows.length===0||count>0
}

function selectRecords(value){
  for(const button of document.querySelectorAll('[data-receipts]')){
    button.setAttribute('aria-pressed',String(button.dataset.receipts===value))
  }
  filterRecords()
}

if(typeof document!=='undefined'&&$('#receiptQuery')){
  $('#receiptQuery').addEventListener('input',filterRecords)
  for(const button of document.querySelectorAll('[data-receipts]')){
    button.addEventListener('click',()=>selectRecords(button.dataset.receipts))
  }
}

// A read-only view of the selected card. A history row may belong to an earlier attempt.
// Never copy provider messages, card values, phone numbers or codes into the progress list.
const stages=['验证兑换码','选择项目','领取号码','接收短信','核对结果']
export function receiptProgress(card){
  const rows=['暂未读取卡片信息。','核对服务、地区与本次费用。','尚无分配记录。','尚未开始。','暂无结算记录。']
  const states=Array(5).fill('future')
  let ref=''
  function view(label,tone='normal'){
    return {label,tone,ref,steps:stages.map((title,i)=>({title,note:rows[i],state:states[i]}))}
  }
  function focus(index,completed=index){
    states.fill('done',0,completed)
    states[index]='current'
  }
  if(!card){focus(0);return view('未验证')}
  const last=Array.isArray(card.history)?card.history[0]:null
  const verified=Boolean(card.name)&&Number.isSafeInteger(card.serverTime)&&card.serverTime>0
  if(card.problem||card.error){
    rows[0]=verified?'上次读取的卡片信息仅供参考。':'未能确认卡片信息。'
    rows[2]='当前订单状态未知。'
    rows[3]='暂无最新状态。'
    rows[4]='扣次待核对，请查看使用记录或联系商家。'
    states[4]='review'
    return view(verified?'上次读取 · 待核对':'状态未确认','review')
  }
  if(!verified){
    focus(0)
    rows[0]='等待卡片信息。'
    return view('待确认')
  }
  rows[0]='已读取当前卡片。'
  if(card.pendingText){
    rows[2]='等待服务端确认。'
    rows[3]='暂未取得新状态。'
    rows[4]='扣次待确认。'
    focus(2,1)
    return view('确认中')
  }
  const state=card.state
  if(state==='fresh'){
    if(card.canUse)focus(1)
    else{states[0]='done';states[1]='review';rows[1]='当前卡片不可用，请核对卡片状态。'}
    if(last?.state==='declined')rows[4]='最近一次分配失败，未扣次。'
    else if(last)rows[4]='此前的扣次请查看使用记录。'
    return view(card.canUse?'待选择':'暂不可用',card.canUse?'normal':'review')
  }
  const related=last&&(last.state===state||(state==='expired'&&last.state==='done'))
  if(related&&Number.isSafeInteger(last.id)&&last.id>0)ref='订单 #'+last.id
  rows[1]='以当前订单记录为准。'
  rows[2]='分配结果待核对。'
  rows[3]='接收结果待核对。'
  rows[4]='扣次待核对，请联系商家。'
  const uncertain=()=>{
    states[0]='done';states[4]='review'
    return view('待核对','review')
  }
  if(!related)return uncertain()
  if(state==='buying'){
    focus(2);rows[2]='号码分配中。';rows[3]='尚未开始。';rows[4]='冻结 1 次，尚未结算。'
    return view('分配中')
  }
  if(state==='waiting'){
    focus(3);rows[2]='已分配号码。'
    rows[3]=card.switchAt?'换号申请待确认。':'正在等待短信。'
    rows[4]=card.switchAt?'冻结 1 次，缓冲期内仍可能扣次。':'冻结 1 次，尚未结算。'
    return view(card.switchAt?'换号待确认':'等待中')
  }
  if(state==='done'||(state==='expired'&&last.state==='done')){
    states.fill('done');rows[2]='已分配号码。';rows[3]='已收到短信。'
    rows[4]=state==='expired'?'已扣 1 次，号码到期不撤销扣次。':'本单已扣 1 次。'
    return view(state==='expired'?'已到期':'已完成','settled')
  }
  states[0]='done'
  if(state==='review'||state==='to_refund'){
    rows[4]=state==='review'?'冻结待核对，暂未确认最终扣次。':'旧单待退号，退款尚未确认。'
    states[4]='review'
    return view('待核对','review')
  }
  if(['closed','refunded','declined','cost','void','expired'].includes(state)){
    rows[2]='本单已结束。';rows[3]='不再更新。'
    rows[4]=state==='refunded'?'冻结已释放，现金退款需另行核对。':receipts.get(state)[0]+'。请以使用记录为准。'
    states[4]='closed'
    return view(receipts.get(state)[0],'neutral')
  }
  return uncertain()
}

function updateProgress(card){
  const list=$('#orderProgress')
  if(!list)return
  const {steps,ref,label,tone}=receiptProgress(card)
  const link=$('#progressRef'),badge=$('#progressState')
  link.hidden=!ref
  setText(link,ref)
  badge.dataset.tone=tone
  setText(badge,label)
  steps.forEach(({title,note,state},i)=>{
    const item=list.children[i]
    item.dataset.progress=state
    if(state==='current')item.setAttribute('aria-current','step')
    else item.removeAttribute('aria-current')
    setText(item.querySelector('strong'),title)
    setText(item.querySelector('p'),note)
  })
}

export function showRecords(card){
  updateProgress(card)
  const notice=accountNotice(card)
  const block=$('#manualFeedback')
  block.hidden=!notice
  block.dataset.tone=notice?.[2]||'hold'
  setText($('#feedbackTitle'),notice?.[0]||'')
  setText($('#feedbackText'),notice?.[1]||'')
  const rows=Array.isArray(card?.history)?card.history.slice(0,20):[]
  const total=$('#receiptTotal')
  if(total){
    total.hidden=!rows.length
    setText(total,String(rows.length))
  }
  let hint='当前没有可显示的记录。'
  if(card?.problem&&!rows.length)hint='暂时无法确认使用记录。'
  else if(card?.name&&!Array.isArray(card.history))hint='使用记录不完整，请与商家核对。'
  else if(card?.name&&!rows.length)hint='这张卡暂无使用记录。'
  else if(rows.length)hint=(card?.problem?'上次读取 · ':'')+'最近 '+rows.length+' 笔 · 北京时间'
  else if(card)hint='正在核对记录…'
  setText($('#historyHint'),hint)
  const list=$('#recordList')
  const html=recordMarkup(rows)
  if(list.innerHTML!==html)list.innerHTML=html
  if(!$('#receiptQuery'))return
  if(!card){
    $('#receiptQuery').value=''
    selectRecords('all')
  }else filterRecords()
}

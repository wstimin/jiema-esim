export const $=s=>document.querySelector(s)
export const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export const icon=(id,n=18)=>'<svg class="ic" aria-hidden="true" width="'+n+'" height="'+n+'"><use href="/i.svg#'+id+'"/></svg>'
export const money=c=>'¥'+(c/100).toFixed(2)
export const time=ms=>ms?new Date(ms).toLocaleString('zh-CN',{hour12:false}):'—'
export async function api(path,body,signal){
  const res=await fetch('/api/'+path,body?{signal,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{signal})
  // 先保留 HTTP 状态再尝试解析 JSON：网关返回 HTML（502/503）时仍能带上状态码
  let data=null
  try{data=await res.json()}catch{}
  if(!res.ok)throw Object.assign(new Error((data&&data.error)||'请求失败 ('+res.status+')'),{status:res.status})
  if(!data)throw Object.assign(new Error('响应格式有误'),{status:res.status})
  return data
}
let timer
export function notify(msg){
  const t=$('#toast')
  t.textContent=msg;t.hidden=false
  clearTimeout(timer);timer=setTimeout(()=>t.hidden=true,3400)
}
export async function copy(s){
  try {await navigator.clipboard.writeText(s);notify('已复制到剪贴板')}
  catch {notify('无法访问剪贴板，请手动复制')}
}
export function icons(){for(const e of document.querySelectorAll('[data-i]'))e.innerHTML=icon(e.dataset.i,e.dataset.size||18)}
export const labels={fresh:'待领取',buying:'分配中',waiting:'等待短信',done:'已接收',review:'待核对',closed:'已取消',expired:'号码到期',void:'已作废',refunded:'已退回次数',declined:'未取到号',charged:'已扣次未通过',cost:'失败支出',to_refund:'换号待退号'}

export const TOOL_KINDS={'2fa':'开启 2FA',change2fa:'更换 2FA',email:'换绑邮箱',login:'邮箱转换格式'}
export const toolKindLabel=k=>TOOL_KINDS[k]||TOOL_KINDS['2fa']
export const JOB_STATES={pending:'待处理',running:'处理中',done:'已完成',failed:'失败',cancelled:'已取消'}
export const EXPORT_EXT={txt:'.txt',sub2api:'-sub2api.json',cpa:'-cpa.zip','cpa-text':'-cpa.jsonl',cockpit:'-cockpit.json'}

// Public job receipts deliberately omit identity, phone, messages and free-form logs.
// Keep an explicit allowlist so future store fields are private by default.
const rowStates=new Set(['pending','processing','need_code','confirm','done','failed','skipped'])
const jobStates=new Set(['pending','running','done','failed','cancelled'])
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null

// Fixed Chinese failure reasons. Raw provider/worker messages may contain emails, secrets or
// upstream text, so only whitelisted labels ever leave the server.
const reasonRules=[
  [/等待新邮箱验证码超时|新邮箱验证码.*超时/, '等待新邮箱验证码超时'],
  [/等待.*验证码超时|验证码超时/, '等待验证码超时'],
  [/验证码有误|验证码错误|验证码不正确/, '验证码有误'],
  [/已收到验证码但.*验证失败/, '收到验证码但验证未通过'],
  [/已经开启 2FA|已开启 2FA，请填写 2FA 密钥/, '该账号已开启 2FA'],
  [/尚未开启 2FA/, '该账号尚未开启 2FA'],
  [/需要密码登录|未提供登录密码/, '缺少登录密码'],
  [/需要 2FA 动态码|未提供可用的 2FA 密钥/, '需要 2FA 密钥'],
  [/需要手机号验证/, '需要手机号验证'],
  [/未提供新邮箱接码地址/, '未提供新邮箱接码地址'],
  [/未提供接码地址/, '未提供接码地址'],
  [/需要再次输入验证码/, '需要再次输入验证码'],
  [/密码验证失败|密码错误/, '账号或密码错误'],
  [/提交邮箱失败/, '提交邮箱失败或账号不存在'],
  [/2FA 验证失败|MFA challenge 失败/, '2FA 动态码错误'],
  [/邮箱验证码提交失败/, '邮箱验证码错误'],
  [/换取令牌失败|刷新令牌失败/, '换取令牌失败'],
  [/手机号|phone/i, '手机号验证未完成'],
  [/封禁|停用|deactivated|suspended|ban/i, '账号已封禁或停用'],
  [/challenge|风控|重定向次数过多|SO token|requirements|未生成/, '触发安全验证'],
  [/代理节点异常/, '代理节点异常'],
  [/次数不足/, '次数不足'],
  [/结算未完成/, '结算未完成，请联系商家核对'],
  [/服务重启|服务中断/, '服务中断，请重新提交'],
  [/整单已取消/, '整单已取消'],
  [/已取消/, '已取消'],
  [/缺少登录方式/, '缺少登录方式'],
  [/超时/, '等待超时'],
  [/登录.*失败|登录失败|失败 HTTP/, '登录失败'],
  [/失败/, '任务失败']
]
const REASON_FALLBACK='任务失败，请查看结果或联系商家'
const reasonLabels=new Set([...reasonRules.map(([,label])=>label),REASON_FALLBACK])
export function publicReason(raw){
  const text=String(raw||'')
  if(!text)return ''
  for(const [re,label] of reasonRules)if(re.test(text))return label
  return ''
}
export function publicFailureReason(raw){
  return publicReason(raw)||REASON_FALLBACK
}
// Only fixed stage names are returned; raw worker step text stays private.
const stageLabels=new Set(['login','register','activate','cleanup','apply','newcode','verify','token','done',''])
export function publicToolStage(step,status){
  if(status==='done')return 'done'
  const s=String(step||'')
  if(/提交换绑申请|重新登录原账号/.test(s))return 'apply'
  if(/等待新邮箱验证码/.test(s))return 'newcode'
  if(/验证新邮箱|新邮箱重新登录/.test(s))return 'verify'
  if(/注册.*2FA|注册 TOTP/.test(s))return 'register'
  if(/激活/.test(s))return 'activate'
  if(/移除旧的 2FA/.test(s))return 'cleanup'
  if(/换取令牌/.test(s))return 'token'
  if(/登录|提交邮箱|提交密码|提交 2FA|等待邮箱验证码|提交邮箱验证码|手机号|打开 GPT|刷新令牌/.test(s))return 'login'
  return ''
}
// Fixed stage names for auto accounts: where the record currently is or where it stopped.
const autoStageLabels=new Set(['process','code','confirm','deliver',''])
export function publicAutoStage(status,result){
  if(status==='done')return 'deliver'
  if(status==='confirm')return 'confirm'
  if(status==='need_code')return 'code'
  const s=String(result||'')
  if(status==='failed'){
    if(/验证码有误|邮箱验证码|等待.*验证码/.test(s))return 'code'
    if(/已收到验证码|GPT 验证失败/.test(s))return 'confirm'
    return 'process'
  }
  return 'process'
}
function autoStageOf(row){
  if(row.stage!==undefined)return autoStageLabels.has(row.stage)?row.stage:''
  return publicAutoStage(row.status,row.result)
}
function reasonOf(row){
  if(row.status!=='failed')return ''
  if(row.reason!==undefined)return reasonLabels.has(row.reason)?row.reason:REASON_FALLBACK
  return publicFailureReason(row.result)
}
function stageOf(row){
  if(row.stage!==undefined)return stageLabels.has(row.stage)?row.stage:''
  return publicToolStage(row.step,row.status)
}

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
      need_code:row.need_code===true,billing:publicBilling(row.billing),
      stage:autoStageOf(row),
      reason:reasonOf(row)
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
      code_label:row.need_code===true&&codeLabels.has(row.code_label)?row.code_label:'',
      stage:stageOf(row),
      reason:reasonOf(row)
    }))
  }
}

export function publicTaskBalance(card){
  return {...publicToolBalance(card),expires:count(card.expires),mode:card.mode==='auto'?'auto':'manual'}
}

export function publicToolBalance(card){
  return {total:count(card.total),used:count(card.used),inflight:count(card.inflight)}
}

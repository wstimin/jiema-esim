// 账号工具协议（chatgpt.com 网页会话）：开启 2FA(TOTP) 与 邮箱换绑。
// 流程参考 E:\gpt注册 的 core/account_export.py(setup_2fa) 与 core/email_change_service.py。
import {
  createSession, req, follow, commonHeaders, authHeaders, navHeaders, totp,
  pageType, continueUrl, factorId, isMfaStep, isEmailOtpStep,
  passwordVerify, mfaIssue, mfaVerify, tryParse
} from './gpt.js'

const CHAT = 'https://chatgpt.com'
const AUTH = 'https://auth.openai.com'
const sleep = ms => new Promise(r => setTimeout(r, ms))

function parseBody(r) { return tryParse(r.body) || {} }
function describeError(r) {
  const d = parseBody(r)
  const e = d && d.error
  if (typeof e === 'string' && e) return e
  if (e && typeof e === 'object') return String(e.message || e.code || e.type || '')
  if (d && typeof d.message === 'string') return d.message
  return String((r && r.body) || '').slice(0, 200)
}
function httpError(label, r) {
  const err = new Error(label + '失败 HTTP ' + r.status + ': ' + describeError(r))
  err.status = r.status
  err.body = String((r && r.body) || '')
  return err
}

// ---------- headers ----------
function nextauthHeaders(referer = CHAT + '/auth/login') {
  return {
    ...commonHeaders(), accept: 'application/json', 'content-type': 'application/json',
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
    referer, priority: 'u=1, i'
  }
}
function apiHeaders(s, token) {
  return {
    ...commonHeaders(), accept: '*/*', 'content-type': 'application/json',
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
    referer: CHAT + '/', origin: CHAT, priority: 'u=1, i',
    authorization: 'Bearer ' + token, 'oai-device-id': s.deviceId, 'oai-language': 'en-US'
  }
}

// ---------- 接码地址读取邮箱验证码 ----------
// 每次调用返回一个尚未使用过的 6 位验证码；同一 URL 上已用过的旧码会被跳过。
function otpReader(smsUrl, { timeoutMs = 180000 } = {}) {
  const used = new Set()
  return async function read(label = '邮箱验证码') {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      try {
        const res = await fetch(smsUrl, { signal: AbortSignal.timeout(15000) })
        const text = await res.text()
        const found = [...text.matchAll(/(?<!\d)(\d{6})(?!\d)/g)].map(m => m[1]).filter(c => !used.has(c))
        if (found.length) {
          const code = found[found.length - 1]
          used.add(code)
          return code
        }
      } catch {}
      if (Date.now() >= deadline) throw new Error('等待' + label + '超时')
      await sleep(3000)
    }
  }
}

// ---------- chatgpt.com 网页会话 ----------
async function getCsrf(s) {
  const r = await req(s, CHAT + '/api/auth/csrf', { headers: nextauthHeaders(CHAT + '/auth/login') })
  const d = parseBody(r)
  if (r.status !== 200 || !d.csrfToken) throw httpError('获取登录令牌', r)
  return d.csrfToken
}

async function signin(s, email, { reauth = false, callbackUrl = '/' } = {}) {
  const csrfToken = await getCsrf(s)
  const q = {
    prompt: 'login', 'ext-oai-did': s.deviceId, auth_session_logging_id: s.loggingId,
    screen_hint: 'login_or_signup', login_hint: email
  }
  if (reauth) Object.assign(q, { connection: 'password', reauth: 'password', max_age: '0' })
  const url = CHAT + '/api/auth/signin/openai?' + new URLSearchParams(q).toString()
  const body = new URLSearchParams({ callbackUrl, csrfToken, json: 'true' }).toString()
  const headers = { ...nextauthHeaders(CHAT + '/auth/login'), 'content-type': 'application/x-www-form-urlencoded', origin: CHAT }
  const r = await req(s, url, { method: 'POST', headers, body })
  const d = parseBody(r)
  if (r.status >= 400 || !d.url) throw httpError('发起登录', r)
  const target = String(d.url)
  if (!/^https:\/\/auth\.openai\.com\//i.test(target)) throw new Error('登录响应未指向授权域名')
  return target
}

async function fetchSession(s) {
  const r = await req(s, CHAT + '/api/auth/session', { headers: nextauthHeaders(CHAT + '/') })
  const d = parseBody(r)
  if (r.status !== 200 || !d.accessToken) throw httpError('读取登录会话', r)
  return d
}

async function sendEmailOtp(s) {
  const headers = { ...navHeaders(AUTH + '/email-verification'), 'sec-fetch-site': 'same-origin', 'sec-fetch-user': '?1' }
  const r = await req(s, AUTH + '/api/accounts/email-otp/send', { headers })
  if (r.status >= 400) throw httpError('发送邮箱验证码', r)
}

async function validateEmailOtp(s, code) {
  const headers = { ...authHeaders(AUTH + '/email-verification') }
  delete headers.origin
  const r = await req(s, AUTH + '/api/accounts/email-otp/validate', { method: 'POST', headers, body: JSON.stringify({ code }) })
  if (r.status !== 200) throw httpError('提交邮箱验证码', r)
  return parseBody(r)
}

async function followContinue(s, cont, referer = AUTH + '/email-verification') {
  const url = String(cont || '')
  if (!url) throw new Error('响应缺少 continue_url')
  const headers = url.startsWith(CHAT) ? navHeaders(referer, true, CHAT) : navHeaders(referer, false, AUTH)
  const r = await follow(s, url, { headers })
  if (r.status >= 400) throw httpError('完成登录回调', r)
  return r
}

// 密码登录（含 MFA / 邮箱 OTP），返回网页会话的 access_token
async function loginSession(s, { email, password, totpSecret = '', getCode, step }) {
  step('打开登录')
  const authorizeUrl = await signin(s, email)
  const nav = await follow(s, authorizeUrl, { headers: navHeaders(CHAT + '/', false) })
  if (nav.status >= 400) throw httpError('打开登录页', nav)
  step('提交密码')
  let data = await passwordVerify(s, password)
  for (let i = 0; i < 6; i++) {
    const cont = continueUrl(data)
    if (isMfaStep(data, cont)) {
      if (!totpSecret) throw new Error('该账号已开启 2FA，请填写 2FA 密钥')
      const fid = factorId(data, cont)
      if (!fid) throw new Error('未获取到 MFA factor_id')
      step('提交 2FA 动态码')
      await mfaIssue(s, fid)
      data = await mfaVerify(s, fid, totp(totpSecret))
      continue
    }
    if (isEmailOtpStep(data) || /email[-_]?verification|email_otp/i.test(pageType(data) + ' ' + cont)) {
      data = await submitEmailOtpWithRetry(s, getCode, step)
      continue
    }
    break
  }
  const cont = continueUrl(data)
  if (cont) await followContinue(s, cont)
  const sess = await fetchSession(s)
  return sess.accessToken
}

async function submitEmailOtpWithRetry(s, getCode, step) {
  let lastErr = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) { try { await sendEmailOtp(s) } catch {} }
    step('等待邮箱验证码')
    const code = await getCode()
    step('提交邮箱验证码')
    try { return await validateEmailOtp(s, code) }
    catch (e) {
      lastErr = e
      if (![400, 401, 422].includes(e.status)) throw e
      step('验证码无效，重新发送')
      await sleep(1000)
    }
  }
  throw lastErr || new Error('邮箱验证码验证失败')
}

// 2FA 重认证链：signin(reauth=password, max_age=0) → 邮箱 OTP → 新 access_token
async function reauthForTotp(s, email, getCode, step) {
  step('重新验证登录状态')
  const authorizeUrl = await signin(s, email, { reauth: true, callbackUrl: CHAT + '/?action=enable&factor=totp' })
  const nav = await follow(s, authorizeUrl, { headers: navHeaders(CHAT + '/', false) })
  if (nav.status >= 400) throw httpError('重认证跳转', nav)
  await sendEmailOtp(s)
  let lastErr = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    step('等待邮箱验证码')
    const code = await getCode()
    step('提交邮箱验证码')
    try {
      const data = await validateEmailOtp(s, code)
      const cont = continueUrl(data)
      if (!cont) throw new Error('重认证响应缺少 continue_url')
      await followContinue(s, cont)
      const sess = await fetchSession(s)
      return sess.accessToken
    } catch (e) {
      lastErr = e
      if (![400, 401, 422].includes(e.status)) throw e
      step('验证码无效，重新发送')
      await sleep(1000)
      await sendEmailOtp(s)
    }
  }
  throw lastErr || new Error('重认证邮箱验证码失败')
}

// ---------- 2FA(TOTP) ----------
function totpEnabled(info) {
  if (!info || typeof info !== 'object') return false
  if (info.mfa_enabled) return true
  const f = info.factors
  return !!(f && typeof f === 'object' && f.totp)
}
async function mfaInfo(s, token) {
  const r = await req(s, CHAT + '/backend-api/accounts/mfa_info', { headers: apiHeaders(s, token) })
  if (r.status !== 200) throw httpError('读取 2FA 状态', r)
  return parseBody(r)
}
async function enrollTotp(s, token) {
  const r = await req(s, CHAT + '/backend-api/accounts/mfa/enroll', { method: 'POST', headers: apiHeaders(s, token), body: JSON.stringify({ factor_type: 'totp' }) })
  const d = parseBody(r)
  if (r.status !== 200 || !d.secret || !d.session_id) throw httpError('注册 TOTP', r)
  return d
}
async function activateTotp(s, token, secret, sessionId) {
  const r = await req(s, CHAT + '/backend-api/accounts/mfa/user/activate_enrollment', {
    method: 'POST', headers: apiHeaders(s, token),
    body: JSON.stringify({ code: totp(secret), factor_type: 'totp', session_id: sessionId })
  })
  const d = parseBody(r)
  if (r.status !== 200 || d.success === false) throw httpError('激活 TOTP', r)
  return d
}

// 开启 2FA：登录 → 重认证拿新鲜 AT → enroll → activate。返回 {secret}
export async function enable2FA({ email, password, smsUrl, proxy = null, onStep = () => {}, timeoutMs = 180000 }) {
  const step = onStep
  const getCode = otpReader(smsUrl, { timeoutMs })
  const s = createSession(proxy)
  step('登录账号')
  let token = await loginSession(s, { email, password, getCode, step })
  const info = await mfaInfo(s, token)
  if (totpEnabled(info)) throw new Error('该账号已经开启 2FA，无需重复开启')
  token = await reauthForTotp(s, email, getCode, step)
  step('注册 2FA')
  const enrolled = await enrollTotp(s, token)
  step('激活 2FA')
  await activateTotp(s, token, enrolled.secret, enrolled.session_id)
  let verified = null
  try { verified = await mfaInfo(s, token) } catch {}
  return { secret: enrolled.secret, mfaEnabled: verified ? totpEnabled(verified) : null }
}

// ---------- 邮箱换绑 ----------
async function changeBegin(s, token, newEmail) {
  const r = await req(s, CHAT + '/backend-api/accounts/change_email/begin', { method: 'POST', headers: apiHeaders(s, token), body: JSON.stringify({ email: newEmail }) })
  const d = parseBody(r)
  if (r.status !== 200 || d.success === false || d.error) throw httpError('提交邮箱换绑', r)
  return d
}
async function changeVerify(s, token, newEmail, code) {
  const r = await req(s, CHAT + '/backend-api/accounts/change_email/verify', { method: 'POST', headers: apiHeaders(s, token), body: JSON.stringify({ email: newEmail, code }) })
  const d = parseBody(r)
  if (r.status !== 200 || d.success === false || d.error) throw httpError('验证新邮箱', r)
  return d
}
const REAUTH = /reauth_required|recent login required/i

// 换绑邮箱：登录旧账号 → begin(需要时重新登录) → 新邮箱 OTP → verify → 新邮箱重新登录
export async function changeEmail({ email, password, totpSecret = '', smsUrl, newEmail, newSmsUrl, proxy = null, onStep = () => {}, timeoutMs = 180000 }) {
  const step = onStep
  const oldCode = otpReader(smsUrl, { timeoutMs })
  const newCode = otpReader(newSmsUrl, { timeoutMs })
  const getOld = () => oldCode('邮箱验证码')
  const getNew = () => newCode('新邮箱验证码')
  const s = createSession(proxy)
  step('登录原账号')
  let token = await loginSession(s, { email, password, totpSecret, getCode: getOld, step })
  step('提交换绑申请')
  try { await changeBegin(s, token, newEmail) }
  catch (e) {
    if (!REAUTH.test(String(e.message || ''))) throw e
    step('重新登录原账号')
    token = await loginSession(s, { email, password, totpSecret, getCode: getOld, step })
    await changeBegin(s, token, newEmail)
  }
  step('等待新邮箱验证码')
  const code = await getNew()
  step('验证新邮箱')
  await changeVerify(s, token, newEmail, code)
  step('新邮箱重新登录')
  await loginSession(s, { email: newEmail, password, totpSecret, getCode: getNew, step })
  return { email: newEmail }
}
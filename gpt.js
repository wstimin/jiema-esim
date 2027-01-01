// GPT 协议登录（auth.openai.com）：邮箱 -> 密码 -> 2FA(TOTP) -> 邮箱验证码(从接码地址读取) -> 换取令牌
// 所有 OpenAI 侧请求走 settings.auto_proxy（如已开启），读取接码地址由调用方直连完成。
import {request as httpRequest} from 'node:http'
import {request as httpsRequest} from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import {createHash, createHmac, randomBytes, randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {dirname, join} from 'node:path'
import zlib from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
const RUNNER = join(HERE, 'sentinel-runner.js')
const SDK = join(HERE, 'sentinel-sdk.js')

const AUTH = 'https://auth.openai.com'
const SENTINEL = 'https://sentinel.openai.com'
const SENTINEL_SV = '20260810913b'
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const REDIRECT = 'http://localhost:1455/auth/callback'
const SCOPE = 'openid email profile offline_access'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const PROFILE = {
  user_agent: UA, screen_width: 1920, screen_height: 1080,
  language: 'en-US', languages: ['en-US', 'en'], platform: 'Win32', vendor: 'Google Inc.',
  hardware_concurrency: 8, device_memory: 8, max_touch_points: 0, device_pixel_ratio: 1, timezone: 'UTC'
}

const tryParse = s => { try { return JSON.parse(s) } catch { return null } }
const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

// ---------- Cookie jar ----------
class Jar {
  constructor() { this.cookies = [] }
  seed(domain, name, value) { this._set({ name, value, domain, path: '/' }) }
  setFrom(host, list) {
    for (const line of list || []) {
      const [pair, ...attrs] = String(line).split(';')
      const i = pair.indexOf('='); if (i < 0) continue
      const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim()
      let domain = host.toLowerCase(), path = '/'
      for (const a of attrs) {
        const j = a.indexOf('='); if (j < 0) continue
        const k = a.slice(0, j).trim().toLowerCase(), v = a.slice(j + 1).trim()
        if (k === 'domain' && v) domain = v.replace(/^\./, '').toLowerCase()
        if (k === 'path' && v) path = v
      }
      // 只接受属于当前主机的 Cookie（域名必须是主机本身或上级域），忽略其他域的 Set-Cookie
      const h = host.toLowerCase()
      if (domain !== h && !h.endsWith('.' + domain)) continue
      this._set({ name, value, domain, path })
    }
  }
  _set(c) {
    this.cookies = this.cookies.filter(x => !(x.name === c.name && x.domain === c.domain && x.path === c.path))
    this.cookies.push(c)
  }
  header(host) {
    host = host.toLowerCase()
    return this.cookies.filter(c => host === c.domain || host.endsWith('.' + c.domain)).map(c => c.name + '=' + c.value).join('; ')
  }
}

// ---------- HTTP ----------
// SOCKS5 隧道（支持无认证与用户名/密码认证），返回已连到目标 host:port 的原始 socket
function socks5Tunnel(proxy, host, port, timeout) {
  return new Promise((resolve, reject) => {
    const p = new URL(proxy)
    const sock = net.connect({ host: p.hostname, port: Number(p.port || 1080) })
    const username = decodeURIComponent(p.username || '')
    const password = decodeURIComponent(p.password || '')
    let stage = 0, buf = Buffer.alloc(0), done = false
    const fail = e => { if (!done) { done = true; sock.destroy(); reject(e) } }
    sock.setTimeout(timeout, () => fail(new Error('proxy timeout')))
    sock.on('error', fail)
    sock.on('close', () => { if (!done) fail(new Error('代理连接已断开')) })
    sock.on('connect', () => {
      sock.write(Buffer.from(username ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]))
    })
    const sendConnect = () => {
      const hostBuf = Buffer.from(host)
      const portBuf = Buffer.alloc(2); portBuf.writeUInt16BE(Number(port))
      sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]))
    }
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk])
      if (stage === 0) {
        if (buf.length < 2) return
        if (buf[0] !== 0x05) return fail(new Error('SOCKS5 代理响应异常'))
        const method = buf[1]
        buf = buf.subarray(2)
        if (method === 0x00) { stage = 2; sendConnect() }
        else if (method === 0x02) {
          stage = 1
          const u = Buffer.from(username), pw = Buffer.from(password)
          sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([pw.length]), pw]))
        } else return fail(new Error('SOCKS5 代理不支持此认证方式'))
      }
      if (stage === 1) {
        if (buf.length < 2) return
        if (buf[1] !== 0x00) return fail(new Error('SOCKS5 用户名密码认证失败'))
        buf = buf.subarray(2)
        stage = 2
        sendConnect()
      }
      if (stage === 2) {
        if (buf.length < 4) return
        if (buf[0] !== 0x05) return fail(new Error('SOCKS5 代理响应异常'))
        if (buf[1] !== 0x00) return fail(new Error('SOCKS5 代理连接被拒: ' + buf[1]))
        const atyp = buf[3]
        let len
        if (atyp === 0x01) len = 4
        else if (atyp === 0x03) { if (buf.length < 5) return; len = 1 + buf[4] }
        else if (atyp === 0x04) len = 16
        else return fail(new Error('SOCKS5 代理响应异常'))
        if (buf.length < 4 + len + 2) return
        done = true
        sock.removeAllListeners('data')
        sock.removeAllListeners('timeout')
        sock.removeAllListeners('close')
        sock.setTimeout(0)
        resolve(sock)
      }
    })
  })
}

function rawRequestOnce(url, { method = 'GET', headers = {}, body = null, proxy = null, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const isHttps = u.protocol === 'https:'
    const mod = isHttps ? httpsRequest : httpRequest
    const payload = body == null ? null : Buffer.from(body)
    const h = { ...headers, host: u.host }
    if (payload && !Object.keys(h).some(k => k.toLowerCase() === 'content-length')) h['content-length'] = String(payload.length)
    let done = false, tunneled = false
    // 只有代理隧道尚未建立时的失败才可重拨：此时请求还没发出，重发不会造成重复提交
    const fail = e => {
      if (done) return
      done = true
      if (proxy && !tunneled) {
        const err = e instanceof Error ? e : new Error(String(e))
        err.proxyConnect = true
        return reject(err)
      }
      reject(e)
    }
    const respond = res => {
      const chunks = []
      let size = 0
      res.on('data', c => {
        size += c.length
        if (size > 16 * 1024 * 1024) { res.destroy(); fail(new Error('响应过大')); return }
        chunks.push(c)
      })
      res.on('end', () => {
        if (done) return
        done = true
        let buf = Buffer.concat(chunks)
        try {
          const enc = String(res.headers['content-encoding'] || '').toLowerCase()
          if (enc === 'gzip') buf = zlib.gunzipSync(buf)
          else if (enc === 'deflate') buf = zlib.inflateSync(buf)
          else if (enc === 'br') buf = zlib.brotliDecompressSync(buf)
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body: buf.toString('utf8') })
      })
      res.on('error', fail)
      // 响应传到一半连接断开时立即报错，不必干等套接字超时
      res.on('close', () => {
        if (!res.complete) {
          const err = new Error('响应中断')
          err.code = 'ECONNRESET'
          fail(err)
        }
      })
    }
    const send = socket => mod({
      hostname: u.hostname, port: Number(u.port || (isHttps ? 443 : 80)),
      path: u.pathname + u.search, method, headers: h, agent: false,
      ...(socket ? { socket } : {}), ...(isHttps ? { servername: u.hostname } : {})
    }, respond)
    if (proxy && /^socks/i.test(String(proxy).trim())) {
      socks5Tunnel(proxy, u.hostname, Number(u.port || (isHttps ? 443 : 80)), timeout).then(socket => {
        tunneled = true
        const req = send(socket)
        req.setTimeout(timeout, () => req.destroy(new Error('timeout')))
        req.on('error', fail)
        req.end(payload || undefined)
      }).catch(fail)
    } else if (proxy && isHttps) {
      const p = new URL(proxy)
      const auth = p.username ? 'Basic ' + Buffer.from(decodeURIComponent(p.username) + ':' + decodeURIComponent(p.password)).toString('base64') : null
      const tunnel = httpRequest({
        host: p.hostname, port: Number(p.port || 80), method: 'CONNECT',
        path: u.hostname + ':' + (u.port || 443),
        headers: auth ? { 'Proxy-Authorization': auth } : {}
      })
      tunnel.setTimeout(timeout, () => tunnel.destroy(new Error('proxy timeout')))
      tunnel.on('connect', (res, socket) => {
        if (res.statusCode !== 200) { socket.destroy(); fail(new Error('代理连接失败 ' + res.statusCode)); return }
        tunneled = true
        const req = send(socket)
        req.setTimeout(timeout, () => req.destroy(new Error('timeout')))
        req.on('error', fail)
        req.end(payload || undefined)
      })
      tunnel.on('error', fail)
      tunnel.end()
    } else {
      const req = send(null)
      req.setTimeout(timeout, () => req.destroy(new Error('timeout')))
      req.on('error', fail)
      req.end(payload || undefined)
    }
  })
}

const PROXY_RETRY_DELAYS = [500, 1500]

// 走代理的请求在代理连接阶段失败时自动重拨（最多 2 次）；直连请求保持单次
async function rawRequest(url, opts = {}) {
  const delays = opts.proxy ? PROXY_RETRY_DELAYS : []
  for (let attempt = 0; ; attempt++) {
    try {
      return await rawRequestOnce(url, opts)
    } catch (e) {
      if (!e || !e.proxyConnect || attempt >= delays.length) throw e
      await new Promise(r => setTimeout(r, delays[attempt]))
    }
  }
}

function createSession(proxy) {
  const s = { proxy: proxy || null, jar: new Jar(), deviceId: randomUUID(), sentinelSid: randomUUID(), loggingId: randomUUID(), navId: randomUUID(), frameLoaded: false }
  for (const d of ['chatgpt.com', 'auth.openai.com', 'sentinel.openai.com']) {
    s.jar.seed(d, 'oai-did', s.deviceId)
    s.jar.seed(d, 'oai-locale', 'en-US')
  }
  return s
}

async function req(s, url, { method = 'GET', headers = {}, body = null, timeout = 30000 } = {}) {
  const u = new URL(url)
  const h = { ...headers }
  const c = s.jar.header(u.hostname)
  if (c) h.cookie = h.cookie ? h.cookie + '; ' + c : c
  const r = await rawRequest(url, { method, headers: h, body, proxy: s.proxy, timeout })
  if (r.headers['set-cookie']) s.jar.setFrom(u.hostname, r.headers['set-cookie'])
  try {
    const d = tryParse(r.body)
    const meta = d && (d['oai-client-auth-session'] || d.auth_session || d.authSession)
    if (meta) s.authSession = meta
  } catch {}
  return r
}

const isCallback = u => {
  try {
    const x = new URL(u)
    return (x.hostname === 'localhost' || x.hostname === '127.0.0.1') && x.port === '1455' && x.pathname === '/auth/callback'
  } catch { return false }
}

async function follow(s, url, { headers = {}, method = 'GET', max = 15, stopAt = null } = {}) {
  let cur = url
  for (let i = 0; i < max; i++) {
    if (stopAt && stopAt(cur)) return { url: cur, stopped: true, status: 0, headers: {}, body: '' }
    const r = await req(s, cur, { method, headers })
    const loc = r.headers.location
    if (r.status >= 300 && r.status < 400 && loc) {
      let next
      try { next = new URL(loc, cur).href } catch { return { ...r, url: cur } }
      if (stopAt && stopAt(next)) return { ...r, url: next, stopped: true }
      if ([301, 302, 303].includes(r.status)) { method = 'GET' }
      cur = next
      continue
    }
    return { ...r, url: cur }
  }
  throw new Error('重定向次数过多')
}

// ---------- headers ----------
function commonHeaders() {
  return {
    'user-agent': UA,
    'accept-language': 'en-US,en;q=0.9',
    'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'accept-encoding': 'gzip, deflate, br'
  }
}
function authHeaders(referer) {
  const h = {
    ...commonHeaders(), accept: 'application/json', 'content-type': 'application/json',
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
    priority: 'u=1, i', origin: AUTH
  }
  if (referer) h.referer = referer
  return h
}
function navHeaders(referer = '', userInitiated = true, target = AUTH) {
  let site = 'none'
  if (referer) site = referer.startsWith(target) ? 'same-origin' : (referer.startsWith('https://chatgpt.com') || referer.startsWith('https://auth.openai.com') || referer.startsWith('https://sentinel.openai.com') ? 'cross-site' : 'none')
  const h = {
    ...commonHeaders(),
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
    'sec-fetch-site': site, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document',
    priority: 'u=0, i', 'upgrade-insecure-requests': '1'
  }
  if (referer) h.referer = referer
  if (userInitiated) h['sec-fetch-user'] = '?1'
  return h
}
function sentinelReqHeaders() {
  return {
    ...commonHeaders(), accept: '*/*', 'content-type': 'text/plain;charset=UTF-8',
    origin: SENTINEL, referer: `${SENTINEL}/backend-api/sentinel/frame.html?sv=${SENTINEL_SV}`,
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', priority: 'u=1, i'
  }
}
function sentinelFrameHeaders() {
  return {
    ...commonHeaders(),
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
    referer: AUTH + '/', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe',
    priority: 'u=0, i', 'upgrade-insecure-requests': '1'
  }
}

// ---------- Sentinel ----------
function runSentinel(payload) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [RUNNER], {
      // 子进程只给最小环境变量，不把 DATA_KEY / ADMIN_PASSWORD 等主进程密钥传进去
      env: { PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '', OPENAI_SENTINEL_SDK_FILE: SDK, TZ: PROFILE.timezone },
      cwd: HERE, timeout: 90000, maxBuffer: 8 * 1024 * 1024
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error('sentinel 运行失败: ' + String(stderr || err.message).slice(0, 200)))
      const out = tryParse(stdout)
      if (!out) return reject(new Error('sentinel 输出无效'))
      resolve(out)
    })
    if (typeof child.stdin.on === 'function') child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(payload))
  })
}

function formatSo(value, challenge, deviceId, flow) {
  const v = String(value || '').trim()
  if (!v) return ''
  if (v.startsWith('{')) {
    const data = tryParse(v) || {}
    if (!data || typeof data.so !== 'string' || !data.so.trim()) throw new Error('SO token 无效')
    data.c = challenge; data.id = deviceId; data.flow = flow
    return JSON.stringify(data)
  }
  return JSON.stringify({ so: v, c: challenge, id: deviceId, flow })
}

async function sentinelHeaders(s, flow) {
  if (!s.frameLoaded) {
    s.frameLoaded = true
    try { await follow(s, `${SENTINEL}/backend-api/sentinel/frame.html?sv=${SENTINEL_SV}`, { headers: sentinelFrameHeaders() }) } catch {}
  }
  const cookie = `oai-did=${s.deviceId}; oai-locale=en-US`
  const base = { flow, device_id: s.deviceId, ...PROFILE, cookie, sentinel_sid: s.sentinelSid }
  const pre = await runSentinel({ ...base, action: 'requirements', challenge: {}, request_p: '' })
  const p = pre.request_p
  if (!p) throw new Error('未生成 requirements')
  const r = await req(s, `${SENTINEL}/backend-api/sentinel/req`, { method: 'POST', headers: sentinelReqHeaders(), body: JSON.stringify({ p, id: s.deviceId, flow }) })
  const data = tryParse(r.body)
  if (!data || !data.token) throw new Error('challenge 异常 HTTP ' + r.status)
  const solved = await runSentinel({ ...base, action: 'solve', challenge: data, request_p: p, behavior_duration_ms: 4200 })
  const token = solved.token
  if (!token) throw new Error('未生成 token')
  const parsed = typeof token === 'string' ? (tryParse(token) || {}) : token
  const headers = { 'openai-sentinel-token': typeof token === 'string' ? token : JSON.stringify(token) }
  if (solved.so_token) headers['openai-sentinel-so-token'] = formatSo(solved.so_token, parsed.c || data.token, s.deviceId, flow)
  return headers
}

// ---------- TOTP ----------
function base32Decode(str) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0, value = 0
  const out = []
  for (const ch of String(str).toUpperCase().replace(/=+$/, '').replace(/[\s-]/g, '')) {
    const idx = alphabet.indexOf(ch); if (idx < 0) continue
    value = (value << 5) | idx; bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8 }
  }
  return Buffer.from(out)
}
export function totp(secret, now = Date.now()) {
  let s = String(secret || '').trim()
  if (s.toLowerCase().startsWith('otpauth://')) {
    const m = s.match(/[?&]secret=([^&]+)/i); s = m ? decodeURIComponent(m[1]) : ''
  }
  const key = base32Decode(s)
  const counter = Math.floor(now / 1000 / 30)
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter))
  const mac = createHmac('sha1', key).update(buf).digest()
  const off = mac[mac.length - 1] & 0x0f
  return ((mac.readUInt32BE(off) & 0x7fffffff) % 1000000).toString().padStart(6, '0')
}

// ---------- response helpers ----------
const lower = d => JSON.stringify(d || {}).toLowerCase()
const resText = d => lower(d)
function pageType(d) { return String(d?.page?.type || '').trim() }
function continueUrl(d) {
  if (!d) return ''
  const p = d.page || {}
  return String(d.continue_url || d.external_url || d.redirect_url || d.url || p.continue_url || p.external_url || p.redirect_url || p.url || '')
}
function factorId(d, cont) {
  const p = d?.page?.payload || {}
  const v = d?.factor_id || d?.id || p.factor_id || p.id || (String(cont).includes('/mfa-challenge/') ? String(cont).replace(/\/+$/, '').split('/').pop() : '')
  return String(v || '')
}
const isPasswordStep = d => ['log-in/password', 'login/password', 'password_verify', '"page":"password"', '"type":"password"', '"type":"login_password"'].some(x => resText(d).includes(x))
const isEmailOtpStep = d => ['email-verification', 'email_otp', 'email-otp', 'email_otp_send'].some(x => resText(d).includes(x))
const isMfaStep = (d, cont = '') => String(cont).toLowerCase().includes('/mfa-challenge/') || ['mfa-challenge', 'mfa_challenge', 'totp', '"type":"mfa"'].some(x => resText(d).includes(x))
const isPhoneStep = d => ['add-phone', 'add_phone', 'phone-verification', 'phone_verification', 'phone_otp'].some(x => resText(d).includes(x))

export class PhoneRejectedError extends Error {
  constructor(order, status, body) {
    super('手机验证码验证失败 HTTP ' + status)
    this.name = 'PhoneRejectedError'
    this.order = order
    this.status = status
    this.body = String(body || '').slice(0, 200)
  }
}

function expectJson(r, label) {
  const data = tryParse(r.body)
  if (r.status < 200 || r.status >= 300 || !data || data.error || data.success === false) {
    let msg = ''
    if (data && data.error) msg = typeof data.error === 'string' ? data.error : (data.error.message || data.error.code || JSON.stringify(data.error))
    if (!msg) msg = String(r.body || '').slice(0, 200)
    throw new Error(label + '失败 HTTP ' + r.status + ': ' + msg)
  }
  return data
}

// ---------- auth steps ----------
async function submitEmail(s, email) {
  const headers = { ...authHeaders(AUTH + '/log-in'), ...(await sentinelHeaders(s, 'authorize_continue')) }
  const r = await req(s, AUTH + '/api/accounts/authorize/continue', { method: 'POST', headers, body: JSON.stringify({ username: { kind: 'email', value: email } }) })
  if (r.status !== 200 && r.status !== 204) {
    const d = tryParse(r.body)
    throw new Error('提交邮箱失败 HTTP ' + r.status + ': ' + String(d ? (d.error?.message || d.error || r.body) : r.body).slice(0, 200))
  }
  return tryParse(r.body) || {}
}
async function passwordVerify(s, password) {
  const headers = { ...authHeaders(AUTH + '/log-in/password'), ...(await sentinelHeaders(s, 'password_verify')) }
  const r = await req(s, AUTH + '/api/accounts/password/verify', { method: 'POST', headers, body: JSON.stringify({ password }) })
  if (r.status !== 200) {
    const d = tryParse(r.body)
    throw new Error('密码验证失败 HTTP ' + r.status + ': ' + String(d ? (d.error?.message || d.error || r.body) : r.body).slice(0, 200))
  }
  return tryParse(r.body) || {}
}
async function mfaIssue(s, factor) {
  const r = await req(s, AUTH + '/api/accounts/mfa/issue_challenge', { method: 'POST', headers: authHeaders(AUTH + '/mfa-challenge'), body: JSON.stringify({ id: factor, type: 'totp', force_fresh_challenge: false }) })
  if (r.status !== 200) throw new Error('MFA challenge 失败 HTTP ' + r.status)
  return tryParse(r.body) || {}
}
async function mfaVerify(s, factor, code) {
  const r = await req(s, AUTH + '/api/accounts/mfa/verify', { method: 'POST', headers: authHeaders(AUTH + '/mfa-challenge/' + factor), body: JSON.stringify({ id: factor, type: 'totp', code }) })
  if (r.status !== 200) throw new Error('2FA 验证失败 HTTP ' + r.status + ': ' + String(r.body).slice(0, 200))
  return tryParse(r.body) || {}
}
async function emailOtpValidate(s, code) {
  const headers = { ...authHeaders(AUTH + '/email-verification'), ...(await sentinelHeaders(s, 'email_otp_validate')) }
  const r = await req(s, AUTH + '/api/accounts/email-otp/validate', { method: 'POST', headers, body: JSON.stringify({ code }) })
  if (r.status !== 200) {
    const d = tryParse(r.body)
    const code2 = d?.error?.code || d?.error?.type || ''
    throw new Error('邮箱验证码提交失败 HTTP ' + r.status + (code2 ? ' (' + code2 + ')' : '') + ': ' + String(r.body).slice(0, 160))
  }
  return tryParse(r.body) || {}
}

function decodeMeta(value) {
  if (value && typeof value === 'object') return value
  if (typeof value !== 'string' || !value) return {}
  try {
    const seg = value.split('.')[0]
    const pad = '='.repeat((4 - seg.length % 4) % 4)
    return JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8'))
  } catch { return {} }
}
function workspaceId(s, data) {
  const pick = p => { for (const w of p?.workspaces || []) if (w && w.id) return String(w.id); return '' }
  for (const c of s.jar.cookies) if (c.name === 'oai-client-auth-session') { const id = pick(decodeMeta(c.value)); if (id) return id }
  return pick(decodeMeta(data?.['oai-client-auth-session'] || data?.auth_session || data?.authSession || s.authSession))
}

async function selectWorkspace(s, data) {
  const wid = workspaceId(s, data)
  if (!wid) return null
  const r = await req(s, AUTH + '/api/accounts/workspace/select', { method: 'POST', headers: authHeaders(AUTH + '/sign-in-with-chatgpt/codex/consent'), body: JSON.stringify({ workspace_id: wid }) })
  const loc = r.headers.location
  let locUrl = null
  if (loc) { try { locUrl = new URL(loc, AUTH).href } catch {} }
  if (locUrl && isCallback(locUrl)) return locUrl
  const j = tryParse(r.body) || {}
  let next = j.redirect_url || j.continue_url || j.url || j.next || j.location || loc || ''
  if (!next) return null
  next = new URL(next, AUTH).href
  const f = await follow(s, next, { headers: navHeaders(AUTH + '/', false), stopAt: isCallback })
  return f.stopped ? f.url : (isCallback(f.url) ? f.url : null)
}

async function exchangeCode(s, code, verifier) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: CLIENT_ID, code, redirect_uri: REDIRECT, code_verifier: verifier }).toString()
  const r = await req(s, AUTH + '/oauth/token', { method: 'POST', headers: { ...commonHeaders(), accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body })
  const tok = tryParse(r.body) || {}
  if (r.status !== 200 || !tok.access_token) throw new Error('换取令牌失败 HTTP ' + r.status + ': ' + String(r.body).slice(0, 200))
  return tok
}

async function refreshFlow(proxy, refreshToken) {
  const s = createSession(proxy)
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: CLIENT_ID }).toString()
  const r = await req(s, AUTH + '/oauth/token', { method: 'POST', headers: { ...commonHeaders(), accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body })
  const tok = tryParse(r.body) || {}
  if (r.status !== 200 || !tok.access_token) throw new Error('刷新令牌失败 HTTP ' + r.status + ': ' + String(r.body).slice(0, 200))
  return tok
}

// ---------- main login flow ----------
async function phoneVerify(s, data, phone, step) {
  const start = Number(phone.start) || 0
  for (let i = start; i < phone.max; i++) {
    step('购买手机号 ' + (i + 1) + '/' + phone.max)
    let num
    try { num = await phone.buy(i) } catch (e) { throw new Error('购买手机号失败: ' + (e?.message || e)) }
    const digits = String(num.phone || '').replace(/[^\d]/g, '')
    if (!digits) { await phone.fail(num.id, '号码无效'); continue }
    step('提交手机号')
    const send = await req(s, AUTH + '/api/accounts/add-phone/send', {
      method: 'POST', headers: authHeaders(AUTH + '/add-phone'),
      body: JSON.stringify({ phone_number: '+' + digits, channel: 'sms' })
    })
    if (send.status !== 200 && send.status !== 204) {
      await phone.fail(num.id, 'add-phone/send HTTP ' + send.status + ': ' + String(send.body || '').slice(0, 100))
      // 账号级错误（登录失效、限流、上游异常）继续换号只会白买，直接结束
      if (send.status === 401 || send.status === 403 || send.status === 429 || send.status >= 500) throw new Error('提交手机号失败 HTTP ' + send.status + ': ' + String(send.body || '').slice(0, 120))
      continue
    }
    step('等待手机验证码')
    const code = await phone.waitCode(num)
    if (!code) { await phone.fail(num.id, '未收到手机验证码'); continue }
    step('提交手机验证码')
    const val = await req(s, AUTH + '/api/accounts/phone-otp/validate', {
      method: 'POST', headers: authHeaders(AUTH + '/phone-verification'),
      body: JSON.stringify({ code })
    })
    if (val.status !== 200) {
      await phone.fail(num.id, '验证码验证失败 HTTP ' + val.status + ': ' + String(val.body || '').slice(0, 100))
      // 只有号码/验证码类拒绝才算 PhoneRejectedError（会扣次）；账号级错误直接抛出，不算验证码被拒
      if (val.status === 401 || val.status === 403 || val.status === 429 || val.status >= 500) throw new Error('提交手机验证码失败 HTTP ' + val.status + ': ' + String(val.body || '').slice(0, 120))
      throw new PhoneRejectedError(num, val.status, val.body)
    }
    await phone.done(num.id, code)
    return tryParse(val.body) || {}
  }
  throw new Error('手机号未收到验证码已退还次数')
}

async function loginFlow({ email, password, totpSecret, proxy, getCode, step, phone }) {
  const s = createSession(proxy)
  const verifier = b64url(randomBytes(64))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const state = b64url(randomBytes(32))
  const qs = new URLSearchParams({
    client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPE, state,
    code_challenge: challenge, code_challenge_method: 'S256', prompt: 'login',
    id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true',
    'ext-oai-did': s.deviceId, auth_session_logging_id: s.loggingId, screen_hint: 'login_or_signup'
  })
  await follow(s, `${AUTH}/oauth/authorize?${qs}`, { headers: navHeaders('', true) })

  step('提交邮箱')
  let data = await submitEmail(s, email)
  let pwdDone = false, mfaDone = false, otpDone = false
  for (let i = 0; i < 8; i++) {
    const cont = continueUrl(data)
    if (isPasswordStep(data) && !pwdDone) {
      if (!password) throw new Error('该账号需要密码登录，但未提供登录密码')
      pwdDone = true; step('提交密码')
      data = await passwordVerify(s, password)
      continue
    }
    if (isMfaStep(data, cont) && !mfaDone) {
      if (!totpSecret) throw new Error('该账号需要 2FA 动态码，但未提供可用的 2FA 密钥')
      mfaDone = true; step('提交 2FA 动态码')
      const fid = factorId(data, cont)
      if (!fid) throw new Error('未获取到 MFA factor_id')
      await mfaIssue(s, fid)
      data = await mfaVerify(s, fid, totp(totpSecret))
      continue
    }
    if (isEmailOtpStep(data) && !otpDone) {
      otpDone = true
      step('等待邮箱验证码')
      const code = await getCode()
      step('提交邮箱验证码')
      data = await emailOtpValidate(s, code)
      continue
    }
    break
  }
  if (isPhoneStep(data)) {
    if (!phone) throw new Error('该账号需要手机号验证，但未配置手机号验证')
    step('手机号验证')
    data = await phoneVerify(s, data, phone, step)
  }

  let callback = null
  const cont = continueUrl(data)
  if (cont) {
    const r = await follow(s, new URL(cont, AUTH).href, { headers: navHeaders(AUTH + '/', false), stopAt: isCallback })
    callback = r.stopped ? r.url : (isCallback(r.url) ? r.url : null)
  }
  if (!callback) callback = await selectWorkspace(s, data)
  if (!callback) throw new Error('登录流程结束但未获取到授权回调')

  const cu = new URL(callback)
  const gerr = cu.searchParams.get('error')
  if (gerr) throw new Error('授权服务器返回错误: ' + gerr + ' ' + (cu.searchParams.get('error_description') || ''))
  const code = cu.searchParams.get('code')
  if (!code) throw new Error('授权回调缺少 code')
  const st = cu.searchParams.get('state')
  if (st !== state) throw new Error('state 不匹配或缺失')

  step('换取令牌')
  const tokens = await exchangeCode(s, code, verifier)
  return { tokens, code }
}

export async function gptLogin({ email, password, secret, proxy, getCode, onStep, phone }) {
  const step = typeof onStep === 'function' ? onStep : () => {}
  const rawSecret = String(secret || '').trim()
  const clean = rawSecret.replace(/\s/g, '')
  const totpLike = /^[A-Z2-7]{16,64}$/i.test(clean)
  if (rawSecret && !totpLike) {
    // 第三段是 RefreshToken：先尝试直接刷新令牌
    step('刷新令牌')
    try {
      const tokens = await refreshFlow(proxy, rawSecret)
      return { tokens, mode: 'refresh' }
    } catch (e) {
      // 刷新失败：继续按邮箱验证码登录尝试（需要密码时会另行报错）
    }
  }
  step('打开 GPT 登录')
  const out = await loginFlow({ email, password, totpSecret: totpLike ? clean : '', proxy, getCode, step, phone })
  return { tokens: out.tokens, code: out.code, mode: 'login' }
}

// 代理连通性检测：经代理连到 chatgpt.com:443 并完成 TLS 握手，返回耗时或失败原因
export function proxyProbe(proxy,{host='chatgpt.com',port=443,timeout=10000}={}){
  return new Promise(resolve=>{
    const started=Date.now()
    let done=false,socket=null
    const finish=(ok,error)=>{
      if(done)return
      done=true
      clearTimeout(timer)
      try{socket&&socket.destroy()}catch{}
      resolve({ok,ms:Date.now()-started,...(error?{error:String(error.message||error).slice(0,120)}:{})})
    }
    const timer=setTimeout(()=>finish(false,new Error('timeout')),timeout)
    const handshake=tun=>{
      socket=tun
      const t=tls.connect({socket:tun,servername:host},()=>finish(true))
      socket=t
      t.on('error',e=>finish(false,e))
    }
    try{
      if(/^socks/i.test(String(proxy).trim())){
        socks5Tunnel(proxy,host,port,timeout).then(handshake,e=>finish(false,e))
      }else{
        const p=new URL(proxy)
        const auth=p.username?'Basic '+Buffer.from(decodeURIComponent(p.username)+':'+decodeURIComponent(p.password)).toString('base64'):null
        const tunnel=httpRequest({host:p.hostname,port:Number(p.port||80),method:'CONNECT',path:host+':'+port,headers:auth?{'Proxy-Authorization':auth}:{}})
        tunnel.setTimeout(timeout,()=>{tunnel.destroy();finish(false,new Error('proxy timeout'))})
        tunnel.on('connect',(res,tun)=>{
          if(res.statusCode!==200){tun.destroy();finish(false,new Error('代理连接失败 '+res.statusCode));return}
          handshake(tun)
        })
        tunnel.on('error',e=>finish(false,e))
        tunnel.end()
      }
    }catch(e){finish(false,e)}
  })
}

// 供账号工具（tools.js）复用的底层会话与认证步骤
export {
  createSession, req, rawRequest, follow, commonHeaders, authHeaders, navHeaders, sentinelHeaders,
  pageType, continueUrl, factorId, isPasswordStep, isEmailOtpStep, isMfaStep, isPhoneStep,
  submitEmail, passwordVerify, mfaIssue, mfaVerify, emailOtpValidate, tryParse
}

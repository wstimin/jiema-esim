import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import childProcess from 'node:child_process'
import module from 'node:module'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {pathToFileURL} from 'node:url'

// Stub OpenAI HTTPS + sentinel child process so the real store -> tools.js -> changeEmail path runs offline.
let verifyStatus = 200
let oldNeedsCode = false
let loginEmail = ''
let sessionN = 0
function route(host, path) {
  if (host === 'chatgpt.com' && path === '/api/auth/csrf') return [200, {}, JSON.stringify({csrfToken: 'csrf'})]
  if (host === 'chatgpt.com' && path.startsWith('/api/auth/signin/openai')) {
    loginEmail = new URLSearchParams(path.split('?')[1]).get('login_hint') || ''
    return [200, {}, JSON.stringify({url: 'https://auth.openai.com/authorize?x=1'})]
  }
  if (host === 'auth.openai.com' && path.startsWith('/authorize')) return [200, {}, '<html>ok</html>']
  if (host === 'auth.openai.com' && path === '/api/accounts/password/verify') {
    if (loginEmail === 'new@b.com' || (oldNeedsCode && loginEmail === 'old@b.com')) return [200, {}, JSON.stringify({page: {type: 'email_verification'}, continue_url: 'https://auth.openai.com/email-verification'})]
    return [200, {}, JSON.stringify({continue_url: 'https://chatgpt.com/'})]
  }
  if (host === 'sentinel.openai.com' && path.startsWith('/backend-api/sentinel/frame.html')) return [200, {}, '<html></html>']
  if (host === 'sentinel.openai.com' && path === '/backend-api/sentinel/req') return [200, {}, JSON.stringify({token: 'challenge'})]
  if (host === 'auth.openai.com' && path === '/api/accounts/email-otp/validate') return [200, {}, JSON.stringify({continue_url: 'https://chatgpt.com/'})]
  if (host === 'chatgpt.com' && path === '/api/auth/session') return [200, {}, JSON.stringify({accessToken: 'at-' + (++sessionN)})]
  if (host === 'chatgpt.com' && path === '/backend-api/accounts/change_email/begin') return [200, {}, JSON.stringify({success: true})]
  if (host === 'chatgpt.com' && path === '/backend-api/accounts/change_email/verify') {
    if (verifyStatus !== 200) return [verifyStatus, {}, JSON.stringify({error: {message: 'invalid code'}})]
    return [200, {}, JSON.stringify({success: true})]
  }
  if (host === 'chatgpt.com' && (path === '/' || path.startsWith('/?'))) return [200, {}, '<html></html>']
  throw new Error('unmocked ' + host + path)
}
https.request = (opts, cb) => {
  let body = ''
  return {
    setTimeout() {}, on() {}, destroy() {},
    end(payload) {
      if (payload) body += payload.toString()
      setImmediate(() => {
        let status, headers, text
        try { [status, headers, text] = route(opts.hostname, opts.path) }
        catch (e) { status = 500; headers = {}; text = JSON.stringify({error: String(e.message)}) }
        const listeners = {}
        const res = {statusCode: status, headers, on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); return res }}
        cb(res)
        setImmediate(() => { for (const fn of listeners.data || []) fn(Buffer.from(text)); for (const fn of listeners.end || []) fn() })
      })
    }
  }
}
childProcess.execFile = (cmd, args, opts, cb) => ({stdin: {end(s) {
  const p = JSON.parse(s)
  const out = p.action === 'requirements' ? {request_p: 'p'} : {token: 'sentinel-token'}
  setImmediate(() => cb(null, JSON.stringify(out), ''))
}}})
module.syncBuiltinESMExports()

const root = new URL('../', import.meta.url)
const {openStore} = await import(new URL('store.js', root).href)
const {createApp} = await import(new URL('server.js', root).href)

const sleep = ms => new Promise(r => setTimeout(r, ms))
async function waitJob(state, label, ms = 5000) {
  const end = Date.now() + ms
  for (;;) {
    const job = await state()
    if (job && job.accounts[0].need_code || job && ['done', 'failed'].includes(job.accounts[0].status)) return job
    if (Date.now() > end) throw new Error('timeout ' + label + ' ' + job?.accounts?.[0]?.status + ' ' + job?.accounts?.[0]?.step)
    await sleep(10)
  }
}
async function boot(t) {
  const s = openStore(':memory:', randomBytes(32))
  t.after(() => s.close())
  s.admin('toolsSettings', {enabled: 'on', price: '0'})
  const server = createApp(s, randomBytes(16).toString('hex'))
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const post = async (path, body) => {
    const r = await fetch(base + path, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})
    let json = null; try { json = await r.json() } catch {}
    return {status: r.status, json}
  }
  return {s, base, post}
}

test('email change manual code: one prompt, one code, then done', async t => {
  verifyStatus = 200
  const {s, base, post} = await boot(t)
  const out = await post('/api/tools/submit', {kind: 'email', accounts: [{email: 'old@b.com', password: 'pw', sms_url: 'http://x', new_email: 'new@b.com', new_sms_url: ''}]})
  assert.equal(out.status, 200)
  const jobId = out.json.job_id, token = out.json.token
  const state = async () => (await (await fetch(base + '/api/tools/job/' + jobId + '?token=' + token)).json())
  await s.tick()
  let job = await waitJob(state, 'waiting')
  const acc = job.accounts[0]
  assert.equal(acc.status, 'processing'); assert.ok(!Object.hasOwn(acc, 'step')); assert.equal(acc.need_code, true)
  // wrong length is rejected
  assert.equal((await post('/api/tools/code', {job_id: jobId, token, account_id: acc.id, code: '12'})).status, 400)
  // submit the single code
  const c = await post('/api/tools/code', {job_id: jobId, token, account_id: acc.id, code: '123456'})
  assert.equal(c.status, 200); assert.equal(c.json.ok, true)
  // wait for completion: no second need_code prompt
  const end = Date.now() + 5000
  for (;;) {
    job = await state()
    if (['done', 'failed'].includes(job.accounts[0].status)) break
    assert.equal(job.accounts[0].need_code, false)
    if (Date.now() > end) throw new Error('timeout final ' + job.accounts[0].status + ' ' + job.accounts[0].step)
    await sleep(10)
  }
  const a = job.accounts[0]
  assert.equal(a.status, 'done'); assert.ok(!Object.hasOwn(a, 'step')); assert.equal(a.need_code, false)
  assert.ok(!Object.hasOwn(a, 'result'))
})

test('email change manual code: wrong code fails with 验证码有误', async t => {
  verifyStatus = 400
  const {s, base, post} = await boot(t)
  const out = await post('/api/tools/submit', {kind: 'email', accounts: [{email: 'old@b.com', password: 'pw', sms_url: 'http://x', new_email: 'new@b.com', new_sms_url: ''}]})
  const jobId = out.json.job_id, token = out.json.token
  const state = async () => (await (await fetch(base + '/api/tools/job/' + jobId + '?token=' + token)).json())
  await s.tick()
  let job = await waitJob(state, 'waiting')
  const acc = job.accounts[0]
  assert.equal(acc.need_code, true)
  const c = await post('/api/tools/code', {job_id: jobId, token, account_id: acc.id, code: '000000'})
  assert.equal(c.status, 200)
  const end = Date.now() + 5000
  for (;;) {
    job = await state()
    if (['done', 'failed'].includes(job.accounts[0].status)) break
    if (Date.now() > end) throw new Error('timeout final ' + job.accounts[0].status + ' ' + job.accounts[0].step)
    await sleep(10)
  }
  const a = job.accounts[0]
  assert.equal(a.status, 'failed'); assert.ok(!Object.hasOwn(a, 'result')); assert.equal(a.need_code, false)
})

test('email change without any URL: old-mail code then new-mail code both prompt manually', async t => {
  verifyStatus = 200
  oldNeedsCode = true
  t.after(() => { oldNeedsCode = false })
  const {s, base, post} = await boot(t)
  const out = await post('/api/tools/submit', {kind: 'email', accounts: [{email: 'old@b.com', password: 'pw', sms_url: '', new_email: 'new@b.com', new_sms_url: ''}]})
  assert.equal(out.status, 200)
  const jobId = out.json.job_id, token = out.json.token
  const state = async () => (await (await fetch(base + '/api/tools/job/' + jobId + '?token=' + token)).json())
  const waitFor = async (pred, label) => {
    const end = Date.now() + 5000
    for (;;) {
      const job = await state()
      if (pred(job)) return job
      if (Date.now() > end) throw new Error('timeout ' + label + ' ' + job.accounts[0].status + ' ' + job.accounts[0].step + ' ' + job.accounts[0].result)
      await sleep(10)
    }
  }
  await s.tick()
  let job = await waitFor(j => j.accounts[0].need_code, 'old mail code')
  assert.equal(job.accounts[0].code_label, '邮箱验证码')
  // 4 位数字也可以提交
  let c = await post('/api/tools/code', {job_id: jobId, token, account_id: job.accounts[0].id, code: '1234'})
  assert.equal(c.status, 200)
  job = await waitFor(j => j.accounts[0].need_code && j.accounts[0].code_label === '新邮箱验证码', 'new mail code')
  c = await post('/api/tools/code', {job_id: jobId, token, account_id: job.accounts[0].id, code: '12345678'})
  assert.equal(c.status, 200)
  job = await waitFor(j => ['done', 'failed'].includes(j.accounts[0].status), 'final')
  assert.equal(job.accounts[0].status, 'done')
  assert.ok(!Object.hasOwn(job.accounts[0], 'result'))
})

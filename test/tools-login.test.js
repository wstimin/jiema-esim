import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {openStore} from '../store.js'
import {createApp} from '../server.js'

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = o => 'h.' + b64(o) + '.s'
const idToken = jwt({email: 'a@b.com', 'https://api.openai.com/auth': {chatgpt_account_id: 'acc-1', chatgpt_user_id: 'user-1', chatgpt_plan_type: 'plus', organizations: [{id: 'org-1', is_default: true}]}})
const accessToken = jwt({exp: Math.floor(Date.now() / 1000) + 3600, 'https://api.openai.com/auth': {chatgpt_account_id: 'acc-1', chatgpt_user_id: 'user-1', chatgpt_plan_type: 'plus'}})
const tokens = {access_token: accessToken, refresh_token: 'rt-1', id_token: idToken}

const sleep = ms => new Promise(r => setTimeout(r, ms))
async function waitDone(s, jobId, token, ms = 4000) {
  const end = Date.now() + ms
  for (;;) {
    const job = s.toolsJob(jobId, token)
    if (job && ['done', 'failed'].includes(job.accounts[0].status)) return job
    if (Date.now() > end) throw new Error('timeout ' + job?.accounts?.[0]?.status + ' ' + job?.accounts?.[0]?.result)
    await sleep(10)
  }
}

test('tools login kind stores Codex tokens and exports sub2api / cpa formats', async t => {
  let seen = null
  const s = openStore(':memory:', randomBytes(32), undefined, async args => { seen = args; return {tokens, code: 'ok'} })
  t.after(() => s.close())
  s.admin('toolsSettings', {enabled: 'on', price: '0'})
  assert.equal('login' in s.catalog().tools, false)
  const out = await s.toolsSubmit({kind: 'login', accounts: [{email: 'a@b.com', password: 'pw', secret: '', sms_url: 'http://x/code'}]})
  await s.tick()
  const job = await waitDone(s, out.job_id, out.token)
  const a = job.accounts[0]
  assert.equal(job.kind, 'login')
  assert.equal(a.status, 'done')
  assert.equal(a.step, '完成')
  assert.equal(a.result, 'a@b.com----pw--------http://x/code')
  assert.equal('tokens' in a, false)
  assert.equal(seen.email, 'a@b.com'); assert.equal(seen.password, 'pw'); assert.equal(seen.secret, '')
  assert.equal(seen.phone, null); assert.equal(typeof seen.getCode, 'function')

  const sub = await s.toolsExport(out.job_id, out.token, 'sub2api')
  assert.equal(sub.filename, 'tools-job-' + out.job_id + '-sub2api.json')
  const data = JSON.parse(sub.body)
  assert.equal(data.type, 'sub2api-data'); assert.equal(data.accounts.length, 1)
  const c = data.accounts[0].credentials
  assert.equal(c.access_token, accessToken); assert.equal(c.refresh_token, 'rt-1'); assert.equal(c.id_token, idToken)
  assert.equal(c.chatgpt_account_id, 'acc-1'); assert.equal(c.chatgpt_user_id, 'user-1'); assert.equal(c.plan_type, 'plus')
  assert.equal(c.email, 'a@b.com'); assert.equal(c.organization_id, 'org-1')

  const cpa = await s.toolsExport(out.job_id, out.token, 'cpa')
  assert.equal(cpa.filename, 'tools-job-' + out.job_id + '-cpa.zip')
  assert.equal(cpa.type, 'application/zip'); assert(Buffer.isBuffer(cpa.body)); assert.equal(cpa.body.subarray(0, 2).toString(), 'PK')

  const line = await s.toolsExport(out.job_id, out.token, 'cpa-text')
  assert.equal(line.filename, 'tools-job-' + out.job_id + '-cpa.jsonl')
  const f = JSON.parse(line.body.trim())
  assert.equal(f.type, 'codex'); assert.equal(f.access_token, accessToken); assert.equal(f.refresh_token, 'rt-1')
  assert.equal(f.account_id, 'acc-1'); assert.equal(f.email, 'a@b.com'); assert.equal(f.plan_type, 'plus')

  await assert.rejects(s.toolsExport(out.job_id, out.token, 'csv'), /不支持的导出格式/)
  assert.match(await s.toolsExport(out.job_id, out.token, 'txt'), /a@b\.com----pw/)
  assert.match(await s.toolsExport(out.job_id, out.token), /a@b\.com----pw/, '默认导出 TXT')
  const ck = await s.toolsExport(out.job_id, out.token, 'cockpit')
  assert.equal(ck.filename, 'tools-job-' + out.job_id + '-cockpit.json')
  const ckArr = JSON.parse(ck.body)
  assert.equal(ckArr.length, 1); assert.equal(ckArr[0].email, 'a@b.com'); assert.equal(ckArr[0].auth_mode, 'oauth')
  assert.equal(ckArr[0].account_id, 'acc-1'); assert.equal(ckArr[0].tokens.access_token, accessToken)
  assert.equal(ckArr[0].tokens.refresh_token, 'rt-1')

  // HTTP download route returns the binary zip and JSON
  const server = createApp(s, randomBytes(16).toString('hex'))
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const q = 'job_id=' + out.job_id + '&token=' + out.token
  const zip = await fetch(base + '/api/tools/export?' + q + '&format=cpa')
  assert.equal(zip.status, 200); assert.match(zip.headers.get('content-type'), /application\/zip/)
  assert.match(zip.headers.get('content-disposition'), /tools-job-\d+-cpa\.zip/)
  assert.equal(Buffer.from(await zip.arrayBuffer()).subarray(0, 2).toString(), 'PK')
  const json = await fetch(base + '/api/tools/export?' + q + '&format=sub2api')
  assert.equal(json.status, 200); assert.match(json.headers.get('content-type'), /application\/json/)
  assert.equal((await json.json()).accounts[0].credentials.access_token, accessToken)

  // /api/v1 export exposes the same formats to API-key clients
  const key = s.admin('apiKey', {name: '工具方', kind: 'client'})
  const hdr = {authorization: 'Bearer ' + key.key}
  const v1sub = await (await fetch(base + '/api/v1/tools/jobs/' + out.job_id + '/export?token=' + out.token + '&format=sub2api', {headers: hdr})).json()
  assert.equal(v1sub.ok, true); assert.equal(v1sub.data.encoding, 'utf8')
  assert.equal(JSON.parse(v1sub.data.content).accounts[0].credentials.access_token, accessToken)
  const v1cpa = await (await fetch(base + '/api/v1/tools/jobs/' + out.job_id + '/export?token=' + out.token + '&format=cpa', {headers: hdr})).json()
  assert.equal(v1cpa.ok, true); assert.equal(v1cpa.data.encoding, 'base64')
  assert.equal(Buffer.from(v1cpa.data.content, 'base64').subarray(0, 2).toString(), 'PK')
})

test('tools login kind shares the account-tools enable and CDK switch', async t => {
  const s = openStore(':memory:', randomBytes(32), undefined, async () => ({tokens, code: 'ok'}))
  t.after(() => s.close())
  const acc = [{email: 'a@b.com', password: 'pw', secret: '', sms_url: 'http://x/code'}]
  // board closed → login is closed too
  await assert.rejects(s.toolsSubmit({kind: 'login', accounts: acc}), /账号工具暂未开放/)
  // CDK on → login needs a TK code and charges 1 use on success
  s.admin('toolsSettings', {enabled: 'on', cdk: 'on', price: '9.9'})
  assert.equal(s.catalog().tools.cdk, true)
  await assert.rejects(s.toolsSubmit({kind: 'login', accounts: acc}), /请检查必填字段|兑换码无效/)
  const code = s.admin('toolsIssue', {name: '账号工具卡', uses: 1, price: '9.9', count: 1}).codes[0]
  const out = await s.toolsSubmit({kind: 'login', code, accounts: acc})
  await s.tick()
  const job = await waitDone(s, out.job_id, out.token)
  assert.equal(job.accounts[0].status, 'done')
  const card = s.admin('overview', {}).toolsCards.find(c => code.endsWith(c.tail))
  assert.equal(card.used, 1)
  await assert.rejects(s.toolsSubmit({kind: 'login', code, accounts: acc}), /剩余次数不足|次数已用完/)
  // CDK off → login is free again
  s.admin('toolsSettings', {enabled: 'on', cdk: '', price: '0'})
  const free = await s.toolsSubmit({kind: 'login', accounts: acc})
  assert.equal(free.total, 1)
})

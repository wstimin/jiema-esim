import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {once} from 'node:events'
import {openStore} from '../store.js'
import {createApp} from '../server.js'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,ms=3000){
  const end=Date.now()+ms
  for(;;){const v=fn();if(v)return v;if(Date.now()>end)throw new Error('等待状态超时');await sleep(5)}
}
const b64u=o=>Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt=payload=>b64u({alg:'RS256',typ:'JWT'})+'.'+b64u(payload)+'.sig'
const ACCESS_EXP=1799316799
function sampleTokens(email='a@b.com',accountId='acc-1'){
  const auth={chatgpt_account_id:accountId,chatgpt_user_id:'user-1',chatgpt_plan_type:'plus',user_id:'u-1'}
  return {
    access_token:jwt({email,exp:ACCESS_EXP,'https://api.openai.com/auth':{...auth,poid:'org-1'}}),
    id_token:jwt({email,exp:1798456399,'https://api.openai.com/auth':{...auth,organizations:[{id:'org-1',is_default:true}]}}),
    refresh_token:'rt-'+accountId,expires_in:3600,token_type:'Bearer',scope:'openid email profile offline_access'
  }
}
async function setup(t,tokens){
  const s=openStore(':memory:',randomBytes(32),undefined,async()=>({tokens,code:'ok'}))
  t.after(()=>s.close())
  const g=s.admin('plan',{name:'自动卡',uses:5,price:100,currency:'USD',cap:0.5,scope:'all',mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  const job=await s.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw',sms_url:'http://example.com/sms'}]})
  await s.tick()
  await until(()=>s.autoJob(job.job_id,job.token).accounts[0].status==='done')
  return {s,job}
}

test('auto export: sub2api data bundle',async t=>{
  const tokens=sampleTokens()
  const {s,job}=await setup(t,tokens)
  const sub=await s.autoExport(job.job_id,job.token,'sub2api')
  assert.equal(sub.filename,'auto-job-'+job.job_id+'-sub2api.json')
  assert.match(sub.type,/application\/json/)
  const payload=JSON.parse(sub.body)
  assert.equal(payload.type,'sub2api-data');assert.equal(payload.version,1)
  assert.deepEqual(payload.proxies,[])
  assert.equal(payload.accounts.length,1)
  const acc=payload.accounts[0]
  assert.equal(acc.name,'a@b.com');assert.equal(acc.platform,'openai');assert.equal(acc.type,'oauth')
  assert.equal(acc.credentials.access_token,tokens.access_token)
  assert.equal(acc.credentials.refresh_token,'rt-acc-1')
  assert.equal(acc.credentials.id_token,tokens.id_token)
  assert.equal(acc.credentials.email,'a@b.com')
  assert.equal(acc.credentials.chatgpt_account_id,'acc-1')
  assert.equal(acc.credentials.chatgpt_user_id,'user-1')
  assert.equal(acc.credentials.organization_id,'org-1')
  assert.equal(acc.credentials.plan_type,'plus')
  assert.equal(acc.credentials.expires_at,'2027-01-07T10:13:19Z')
  assert.equal(acc.credentials.client_id,'app_EMoamEEZ73f0CkXaXp7hrann')
  assert.equal(acc.concurrency,0);assert.equal(acc.priority,0)
})

test('auto export: CLIProxyAPI zip and text',async t=>{
  const tokens=sampleTokens()
  const {s,job}=await setup(t,tokens)
  const hash=createHash('sha256').update('acc-1').digest('hex').slice(0,8)
  const expectedName='codex-'+hash+'-a@b.com-plus.json'
  const cpa=await s.autoExport(job.job_id,job.token,'cpa')
  assert.equal(cpa.type,'application/zip')
  const buf=cpa.body
  assert.equal(buf.readUInt32LE(0),0x04034b50)
  const nameLen=buf.readUInt16LE(26),size=buf.readUInt32LE(18)
  assert.equal(buf.subarray(30,30+nameLen).toString('utf8'),expectedName)
  const obj=JSON.parse(buf.subarray(30+nameLen,30+nameLen+size).toString('utf8'))
  assert.equal(obj.type,'codex');assert.equal(obj.account_id,'acc-1');assert.equal(obj.email,'a@b.com')
  assert.equal(obj.access_token,tokens.access_token);assert.equal(obj.id_token,tokens.id_token);assert.equal(obj.refresh_token,'rt-acc-1')
  assert.equal(obj.expired,'2027-01-07T10:13:19Z');assert.equal(obj.plan_type,'plus')
  assert.equal(buf.readUInt32LE(buf.length-22),0x06054b50)
  assert.equal(buf.readUInt16LE(buf.length-22+10),1)
  const text=await s.autoExport(job.job_id,job.token,'cpa-text')
  const lines=text.body.trim().split('\n')
  assert.equal(lines.length,1)
  const line=JSON.parse(lines[0])
  assert.equal(line.type,'codex');assert.equal(line.account_id,'acc-1');assert.equal(line.refresh_token,'rt-acc-1')
})

test('auto export: cockpit-tools CodexAccount array',async t=>{
  const tokens=sampleTokens()
  const {s,job}=await setup(t,tokens)
  const ck=await s.autoExport(job.job_id,job.token,'cockpit')
  const arr=JSON.parse(ck.body)
  assert.equal(arr.length,1)
  const a=arr[0]
  assert.equal(a.id,'codex_'+createHash('md5').update('a@b.com|acc-1|org-1').digest('hex'))
  assert.equal(a.email,'a@b.com');assert.equal(a.auth_mode,'oauth')
  assert.equal(a.user_id,'user-1');assert.equal(a.plan_type,'plus');assert.equal(a.account_id,'acc-1');assert.equal(a.organization_id,'org-1')
  assert.equal(a.tokens.access_token,tokens.access_token);assert.equal(a.tokens.id_token,tokens.id_token);assert.equal(a.tokens.refresh_token,'rt-acc-1')
  assert.equal(typeof a.created_at,'number');assert.equal(a.created_at,a.last_used)
  await assert.rejects(s.autoExport(job.job_id,job.token,'nope'),/不支持的导出格式/)
})

test('auto export: http routes for user and admin',async t=>{
  const tokens=sampleTokens()
  const {s,job}=await setup(t,tokens)
  const password=randomBytes(16).toString('hex')
  const server=createApp(s,password)
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port
  const q='job_id='+job.job_id+'&token='+job.token
  const r1=await fetch(base+'/api/auto/export?'+q+'&format=sub2api')
  assert.equal(r1.status,200);assert.match(r1.headers.get('content-type'),/application\/json/)
  assert.equal(JSON.parse(await r1.text()).accounts.length,1)
  const r2=await fetch(base+'/api/auto/export?'+q+'&format=cpa')
  assert.equal(r2.status,200);assert.match(r2.headers.get('content-type'),/application\/zip/)
  assert.equal((await r2.arrayBuffer()).byteLength>30,true)
  const r3=await fetch(base+'/api/auto/export?'+q+'&format=cpa-text')
  assert.equal(r3.status,200);assert.match(r3.headers.get('content-type'),/ndjson/)
  const r4=await fetch(base+'/api/auto/export?'+q+'&format=nope')
  assert.equal(r4.status,400)
  const noAuth=await fetch(base+'/api/admin/autoExport?job_id='+job.job_id+'&format=cockpit')
  assert.equal(noAuth.status,401)
  const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})})
  assert.equal(login.status,200)
  const cookie=login.headers.get('set-cookie').split(';')[0]
  const r6=await fetch(base+'/api/admin/autoExport?job_id='+job.job_id+'&format=cockpit',{headers:{cookie}})
  assert.equal(r6.status,200);assert.match(r6.headers.get('content-type'),/application\/json/)
  assert.equal(JSON.parse(await r6.text())[0].account_id,'acc-1')
  const r7=await fetch(base+'/api/admin/autoExport?job_id='+job.job_id+'&format=csv',{headers:{cookie}})
  assert.equal(r7.status,400,'CSV 导出已去掉')
  const r8=await fetch(base+'/api/admin/autoExport?job_id='+job.job_id+'&format=txt',{headers:{cookie}})
  assert.equal(r8.status,200);assert.match(r8.headers.get('content-type'),/text\/plain/)
  const admin=await s.adminAutoExport(job.job_id,'txt')
  assert.equal(admin.body,'a@b.com----pw----http://example.com/sms\n')
  await assert.rejects(s.autoExport(job.job_id,job.token,'csv'),/不支持的导出格式/)
  const def=await s.autoExport(job.job_id,job.token)
  assert.equal(def.filename,'auto-job-'+job.job_id+'.txt')
})
test('auto export: txt lines in original submission format',async t=>{
  const tokens=sampleTokens()
  const {s,job}=await setup(t,tokens)
  const txt=await s.autoExport(job.job_id,job.token,'txt')
  assert.equal(txt.filename,'auto-job-'+job.job_id+'.txt')
  assert.match(txt.type,/text\/plain/)
  assert.equal(txt.body,'a@b.com----pw----http://example.com/sms\n')
})

test('tools export: txt default, csv removed, conversion formats only for login',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-tools-export-'))
  const file=join(dir,'t.sqlite')
  const s=openStore(file,randomBytes(32))
  t.after(()=>{try{s.close()}catch{};try{rmSync(dir,{recursive:true,force:true})}catch{}})
  s.admin('toolsSettings',{enabled:'on',price:'0'})
  const out=await s.toolsSubmit({kind:'2fa',accounts:[{email:'a@b.com',password:'pw',sms_url:'http://example.com/code'}]})
  const db=new DatabaseSync(file)
  db.prepare("UPDATE tools_accounts SET status='done', result=? WHERE job_id=?").run('a@b.com----pw----NEWSECRET----http://example.com/code',out.job_id)
  db.close()
  const txt=await s.toolsExport(out.job_id,out.token,'txt')
  assert.equal(txt,'a@b.com----pw----NEWSECRET----http://example.com/code\n')
  assert.equal(await s.toolsExport(out.job_id,out.token),txt,'默认格式为 TXT')
  await assert.rejects(s.toolsExport(out.job_id,out.token,'csv'),/不支持的导出格式/)
  await assert.rejects(s.toolsExport(out.job_id,out.token,'nope'),/不支持的导出格式/)
  // 开启2FA / 更换2FA / 换绑邮箱 不支持转换格式
  await assert.rejects(s.toolsExport(out.job_id,out.token,'sub2api'),/仅邮箱转换格式任务支持该格式/)
  await assert.rejects(s.toolsExport(out.job_id,out.token,'cpa'),/仅邮箱转换格式任务支持该格式/)
  await assert.rejects(s.toolsExport(out.job_id,out.token,'cpa-text'),/仅邮箱转换格式任务支持该格式/)
  await assert.rejects(s.toolsExport(out.job_id,out.token,'cockpit'),/仅邮箱转换格式任务支持该格式/)
})

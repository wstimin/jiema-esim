import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import http from 'node:http'
import {randomBytes} from 'node:crypto'
import {mkdtempSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {rawRequest} from '../gpt.js'
import {adapter,grizzly} from '../providers.js'
import {openStore} from '../store.js'

const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,ms=3000){
  const end=Date.now()+ms
  for(;;){
    const v=fn()
    if(v)return v
    if(Date.now()>end)throw new Error('等待状态超时')
    await sleep(5)
  }
}

// ---------- 代理连接重试 ----------
function connectProxy(onConnect){
  let count=0
  const server=net.createServer(sock=>{
    count++
    let buf=''
    sock.on('error',()=>{})
    sock.on('data',d=>{buf+=d.toString('latin1');if(buf.includes('\r\n\r\n')){sock.removeAllListeners('data');onConnect(sock)}})
  })
  return new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve({port:server.address().port,count:()=>count,close:()=>new Promise(r=>server.close(r))})))
}

test('走代理的请求：代理没接通自动重拨 2 次，隧道建立后断流不重拨',async t=>{
  const p502=await connectProxy(sock=>sock.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'))
  t.after(()=>p502.close())
  const started=Date.now()
  await assert.rejects(()=>rawRequest('https://auth.openai.com/',{proxy:`http://127.0.0.1:${p502.port}`,timeout:5000}),/代理连接失败 502/)
  assert.equal(p502.count(),3)
  assert.ok(Date.now()-started>=1900,'重拨之间应有退避')

  const pReset=await connectProxy(sock=>{sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');setTimeout(()=>sock.destroy(),40)})
  t.after(()=>pReset.close())
  await assert.rejects(()=>rawRequest('https://auth.openai.com/',{proxy:`http://127.0.0.1:${pReset.port}`,timeout:5000}))
  assert.equal(pReset.count(),1,'隧道已建立后的断流不重拨')
})

test('响应传到一半断开时立即报错，不用等超时',async t=>{
  const srv=http.createServer((req,res)=>{
    res.writeHead(200,{'content-length':'1000'})
    res.write('partial')
    setTimeout(()=>res.socket.destroy(),30)
  })
  await new Promise(r=>srv.listen(0,'127.0.0.1',r))
  t.after(()=>new Promise(r=>srv.close(r)))
  const started=Date.now()
  await assert.rejects(()=>rawRequest(`http://127.0.0.1:${srv.address().port}/`,{timeout:20000}))
  assert.ok(Date.now()-started<2000)
})

// ---------- 上游供应商重试 ----------
test('上游网络异常自动再问一次，买号不重发只放宽等待',async()=>{
  const calls=[]
  let fail=true
  const a=adapter({kind:'grizzly',url:grizzly,secret:'k'},async (u,timeout)=>{
    const act=u.searchParams.get('action')
    calls.push({act,timeout})
    if(act==='getPrices'){
      if(fail){fail=false;const e=new Error('timeout');e.name='TimeoutError';throw e}
      return '{"12":{"chat":{"count":"5","cost":"0.2"}}}'
    }
    if(act==='getNumberV2'){const e=new Error('timeout');e.name='TimeoutError';throw e}
    return 'STATUS_WAIT'
  })
  const rows=await a.prices('chat')
  assert.equal(rows.length,1)
  assert.deepEqual(calls.map(c=>c.act),['getPrices','getPrices'])
  assert.equal(calls[0].timeout,12000)

  calls.length=0
  await assert.rejects(()=>a.buy({service:'chat',country:'12',cap:500000}),/供应商连接异常/)
  assert.deepEqual(calls.map(c=>c.act),['getNumberV2'],'买号超时不能重发')
  assert.equal(calls[0].timeout,25000)
})

test('上游响应类错误不重试',async()=>{
  let n=0
  const a=adapter({kind:'grizzly',url:grizzly,secret:'k'},async()=>{n++;throw new Error('status')})
  await assert.rejects(()=>a.poll('1'),/供应商连接异常/)
  assert.equal(n,1)
})

// ---------- 重启清扫 ----------
function vendor(){
  return {
    directory:async()=>({services:[],countries:[]}),
    prices:async()=>[{service:'chat',country:'12',stock:50,cost:300000}],
    buy:async()=>({ref:'R1',phone:'+12025550100',cost:300000,ttl:600000,cancelDelay:0}),
    poll:async()=>({state:'waiting'}),
    cancel:async()=>({state:'refunded'}),
    balance:async()=>100,
    quote:async()=>({stock:10,cost:300000})
  }
}
function prep(s){
  s.admin('source',{name:'测试通道',kind:'grizzly',secret:'Test-secret-12345678'})
  s.admin('settings',{section:'phone',phone_verify:true,phone_service:'chat',phone_cap:'0.5',phone_wait:10,phone_max:5})
  const g=s.admin('plan',{name:'自动卡',uses:2,price:100,currency:'USD',cap:0.5,scope:'all',mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})
  return s.admin('issue',{id:g.id,count:1}).codes[0]
}
const account=()=>({account:'a@b.com',password:'pw',sms_url:'http://example.com/sms'})
const hang=()=>new Promise(()=>{})

test('重启收尾：带等待中号码的账号判失败并转退款记成本，不带号码的回到队列继续跑',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-res-'))
  const file=join(dir,'t.sqlite'),key=randomBytes(32)
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  const make=()=>vendor()
  let s=openStore(file,key,make,async({phone})=>{await phone.buy(0);return hang()})
  const code=prep(s)
  await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>db.prepare("SELECT 1 x FROM auto_accounts WHERE status='processing'").get()&&db.prepare("SELECT 1 x FROM phone_orders WHERE state='waiting'").get())
  s.close()

  const s2=openStore(file,key,make,async()=>{throw new Error('不应再跑')})
  t.after(()=>{try{s2.close()}catch{}})
  const acc=db.prepare('SELECT status,result,finished FROM auto_accounts WHERE id=1').get()
  assert.equal(acc.status,'failed')
  assert.equal(acc.result,'服务重启中断，号码转退款')
  assert.ok(acc.finished)
  assert.equal(db.prepare('SELECT state FROM phone_orders WHERE id=1').get().state,'to_refund')
  const cost=db.prepare("SELECT state,revenue,spend FROM orders WHERE state='cost'").get()
  assert.deepEqual([cost.state,cost.revenue,cost.spend],['cost',0,216])
  await s2.tick()
  await until(()=>db.prepare('SELECT status FROM auto_jobs WHERE id=1').get().status==='done')
  assert.equal(db.prepare('SELECT fail FROM auto_jobs WHERE id=1').get().fail,1)
})

test('重启收尾：没买号的账号回到队列，重启后重新跑成功',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-res-'))
  const file=join(dir,'t.sqlite'),key=randomBytes(32)
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  const make=()=>vendor()
  let s=openStore(file,key,make,async()=>hang())
  const code=prep(s)
  await s.autoSubmit({code,accounts:[account()]})
  await s.tick()
  await until(()=>db.prepare("SELECT 1 x FROM auto_accounts WHERE status='processing'").get())
  s.close()

  const s2=openStore(file,key,make,async()=>({tokens:{t:1},code:'ok'}))
  t.after(()=>{try{s2.close()}catch{}})
  let acc=db.prepare('SELECT status,result FROM auto_accounts WHERE id=1').get()
  assert.equal(acc.status,'pending')
  assert.equal(acc.result,'服务重启后重新排队')
  await s2.tick()
  await until(()=>db.prepare('SELECT status FROM auto_accounts WHERE id=1').get().status==='done')
  await until(async()=>{await s2.tick();return db.prepare('SELECT status FROM auto_jobs WHERE id=1').get().status==='done'})
  const job=db.prepare('SELECT status,success,fail FROM auto_jobs WHERE id=1').get()
  assert.deepEqual([job.status,job.success,job.fail],['done',1,0])
})

test('重启收尾：账号工具处理中的账号直接判失败，作业正常收尾',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-res-'))
  const file=join(dir,'t.sqlite'),key=randomBytes(32)
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  const make=()=>vendor()
  let s=openStore(file,key,make,async()=>hang())
  s.close()
  const now=Date.now()
  db.prepare("INSERT INTO tools_jobs(id,hash,token,cdk_hash,cdk_tail,kind,status,total,success,fail,created) VALUES(1,'h','tok',NULL,NULL,'login','running',1,0,0,?)").run(now)
  db.prepare("INSERT INTO tools_accounts(job_id,kind,email,password,secret,sms_url,status,step,created) VALUES(1,'login','x@y.com','pw','','','processing','提交密码',?)").run(now)
  const s2=openStore(file,key,make,async()=>hang())
  t.after(()=>{try{s2.close()}catch{}})
  const acc=db.prepare('SELECT status,step,result,finished FROM tools_accounts WHERE id=1').get()
  assert.equal(acc.status,'failed')
  assert.equal(acc.step,'失败')
  assert.equal(acc.result,'服务重启中断，请重新提交')
  assert.ok(acc.finished)
  await s2.tick()
  await until(()=>db.prepare('SELECT status FROM tools_jobs WHERE id=1').get().status==='done')
  assert.equal(db.prepare('SELECT fail FROM tools_jobs WHERE id=1').get().fail,1)
})


// ---------- 手填邮箱验证码 ----------
test('自动接码没填接码地址：挂起等用户输入验证码，提交后跑完',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-res-'))
  const file=join(dir,'t.sqlite'),key=randomBytes(32)
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  const make=()=>vendor()
  let got=''
  const s=openStore(file,key,make,async({getCode,onStep})=>{onStep('等待邮箱验证码');got=await getCode();return {tokens:{t:1},code:got}})
  t.after(()=>{try{s.close()}catch{}})
  const code=prep(s)
  const r=await s.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw'}]})
  await s.tick()
  await until(()=>db.prepare("SELECT status FROM auto_accounts WHERE id=1").get().status==='need_code')
  const job=s.autoJob(r.job_id,r.token)
  assert.equal(job.accounts[0].need_code,true)
  assert.equal(job.accounts[0].status,'need_code')
  assert.throws(()=>s.autoCode({job_id:r.job_id,token:r.token,account_id:1,code:'12'}),/4 至 10 位/)
  assert.throws(()=>s.autoCode({job_id:r.job_id,token:'bad',account_id:1,code:'123456'}),/作业不存在/)
  assert.equal((await s.autoCode({job_id:r.job_id,token:r.token,account_id:1,code:'123456'})).ok,true)
  await until(()=>db.prepare("SELECT status FROM auto_accounts WHERE id=1").get().status==='done')
  assert.equal(got,'123456')
  assert.equal(s.autoJob(r.job_id,r.token).accounts[0].need_code,false)
  for(let i=0;i<50;i++){await s.tick();if(db.prepare('SELECT status FROM auto_jobs WHERE id=?').get(r.job_id).status==='done')break;await sleep(10)}
  const done=s.autoJob(r.job_id,r.token)
  assert.deepEqual([done.status,done.success,done.fail],['done',1,0])
})

test('自动接码手填验证码填错：回到队列重新等输入，填对后成功',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-res-'))
  const file=join(dir,'t.sqlite'),key=randomBytes(32)
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  const make=()=>vendor()
  let calls=0
  const s=openStore(file,key,make,async({getCode})=>{
    const c=await getCode();calls++
    if(c!=='654321')throw new Error('邮箱验证码提交失败 HTTP 400 (invalid_code)')
    return {tokens:{t:1},code:c}
  })
  t.after(()=>{try{s.close()}catch{}})
  const code=prep(s)
  const r=await s.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw'}]})
  await s.tick()
  await until(()=>db.prepare("SELECT status FROM auto_accounts WHERE id=1").get().status==='need_code')
  await s.autoCode({job_id:r.job_id,token:r.token,account_id:1,code:'1111'})
  await until(()=>{const a=db.prepare('SELECT status,result,code_tries FROM auto_accounts WHERE id=1').get();return a.status==='pending'&&a.code_tries===1?a:null})
  assert.equal(db.prepare('SELECT result FROM auto_accounts WHERE id=1').get().result,'验证码有误，请重新输入')
  await s.tick()
  await until(()=>db.prepare("SELECT status FROM auto_accounts WHERE id=1").get().status==='need_code')
  assert.equal(s.autoJob(r.job_id,r.token).accounts[0].need_code,true)
  await s.autoCode({job_id:r.job_id,token:r.token,account_id:1,code:'654321'})
  await until(()=>db.prepare("SELECT status FROM auto_accounts WHERE id=1").get().status==='done')
  assert.equal(calls,2)
})

test('自动接码等待验证码时可以取消作业，账号收尾不悬挂',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-res-'))
  const file=join(dir,'t.sqlite'),key=randomBytes(32)
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  const make=()=>vendor()
  const s=openStore(file,key,make,async({getCode})=>{const c=await getCode();return {tokens:{t:1},code:c}})
  t.after(()=>{try{s.close()}catch{}})
  const code=prep(s)
  const r=await s.autoSubmit({code,accounts:[{account:'a@b.com',password:'pw'}]})
  await s.tick()
  await until(()=>db.prepare("SELECT status FROM auto_accounts WHERE id=1").get().status==='need_code')
  await s.autoCancel({job_id:r.job_id,token:r.token})
  await until(()=>db.prepare('SELECT status FROM auto_jobs WHERE id=?').get(r.job_id).status==='cancelled')
  await until(()=>db.prepare("SELECT status FROM auto_accounts WHERE id=1").get().status==='failed')
  assert.equal(s.autoJob(r.job_id,r.token).accounts[0].need_code,false)
})

test('账号工具的接码地址改为可选',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-res-'))
  const file=join(dir,'t.sqlite'),key=randomBytes(32)
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{}try{rmSync(dir,{recursive:true,force:true})}catch{}})
  const make=()=>vendor()
  const s=openStore(file,key,make,async()=>({tokens:{t:1},code:'ok'}))
  t.after(()=>{try{s.close()}catch{}})
  s.admin('toolsSettings',{enabled:'on',price:'0'})
  assert.equal((await s.toolsSubmit({kind:'2fa',accounts:[{email:'a@b.com',password:'pw'}]})).total,1)
  assert.equal((await s.toolsSubmit({kind:'change2fa',accounts:[{email:'a@b.com',password:'pw',secret:'ABCDEFGHIJK234567'}]})).total,1)
  assert.equal((await s.toolsSubmit({kind:'login',accounts:[{email:'a@b.com',password:'pw'}]})).total,1)
  assert.equal((await s.toolsSubmit({kind:'email',accounts:[{email:'a@b.com',password:'pw',new_email:'n@b.com'}]})).total,1)
  await assert.rejects(async()=>s.toolsSubmit({kind:'change2fa',accounts:[{email:'a@b.com',password:'pw'}]}),/旧 2FA 密钥/)
})

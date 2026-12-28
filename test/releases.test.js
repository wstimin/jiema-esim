import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {mkdtempSync,existsSync,readFileSync,readdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {spawn} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {compare,latest,stage,allowed,updater,version} from '../updates.js'
import {openStore} from '../store.js'

test('login slug is private, persistent and rejects reserved routes',t=>{
  const store=openStore(':memory:',randomBytes(32))
  t.after(()=>store.close())
  assert.equal(store.slug(),'admin')
  for(const slug of ['api','health','admin.html','//admin','../abc','ab','admin?x','abc#abc'])assert.throws(()=>store.admin('entrance',{slug}))
  store.admin('entrance',{slug:'/my-admin_7'})
  assert.equal(store.slug(),'my-admin_7')
  assert.equal('defaultLogin' in store.catalog(),false)
  assert(!JSON.stringify(store.catalog()).includes('my-admin_7'))
})
test('only verified newer releases can be activated and only without live orders',async()=>{
  const sha='a'.repeat(64)
  const target={version:'9.9.9',sha}
  assert.equal(compare('1.1.10','1.1.9'),1)
  assert.throws(()=>latest({tag_name:'v9.9.9',assets:[]}))
  await assert.rejects(stage('.',target,()=>{},async()=>Buffer.from('bad')),/校验失败/)
  const u=updater({activate:()=>{},active:()=>true,check:async()=>target})
  await u.inspect()
  assert.throws(()=>u.start({...target,sha:'b'.repeat(64)}),/变化/)
  assert.throws(()=>u.start(target),/订单/)
  assert.equal(u.running(),false)
  assert(!allowed('../server.js'))
  assert(!allowed('launcher.js'))
  assert(!allowed('public/../bad'))
})

function bundle(v,broken){
  const files={}
  for(const path of [...readdirSync('.'),...readdirSync('public').map(n=>'public/'+n)]){
    if(allowed(path))files[path]=readFileSync(path).toString('base64')
  }
  if(broken)files['server.js']=Buffer.from('process.exit(1)').toString('base64')
  const pkg=JSON.parse(readFileSync('package.json'))
  files['package.json']=Buffer.from(JSON.stringify({...pkg,version:v})).toString('base64')
  return JSON.stringify({format:1,version:v,files})
}
async function waitFor(fn){
  for(let i=0;i<100;i++){
    try{const r=await fn();if(r)return r}catch{}
    await delay(100)
  }
  throw Error('Service failed to reach expected state')
}

test('supervisor switches version, persists sessions, backs up SQLite and rolls back a broken build', {timeout:45000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'mayu-update-'))
  const fixture=join(root,'release.json')
  const password=randomBytes(20).toString('hex')
  const portFinder=createServer().listen(0,'127.0.0.1')
  await once(portFinder,'listening')
  const port=portFinder.address().port
  portFinder.close()
  const url='http://127.0.0.1:'+port
  let child
  t.after(async()=>{
    if(child&&child.exitCode===null&&child.signalCode===null){
      const end=once(child,'exit')
      child.kill()
      await end
    }
    assert(resolve(root).startsWith(resolve(tmpdir(),'mayu-update-')))
    rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:200})
  })
  function boot(){
    child=spawn(process.execPath,['--import',pathToFileURL(resolve('test/fake-release.mjs')).href,'launcher.js'],{
      env:{...process.env,PORT:String(port),DATA_KEY:'a'.repeat(64),ADMIN_PASSWORD:password,DATA_DIR:root,RELEASE_DIR:join(root,'versions'),FIXTURE:fixture},
      stdio:'inherit'
    })
  }
  let cookie=''
  async function post(key,data={}){
    const res=await fetch(url+'/api/'+key,{method:'POST',body:JSON.stringify(data),headers:{cookie,'Content-Type':'application/json'}})
    if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0]
    return res.json()
  }
  async function upgrade(v,broken){
    const data=bundle(v,broken)
    const sha=createHash('sha256').update(data).digest('hex')
    writeFileSync(fixture,JSON.stringify({v,sha,data}))
    assert.equal((await post('admin/check',{force:true})).latest,v)
    assert.equal((await post('admin/update',{version:v,sha})).job.state,'running')
    await waitFor(async()=>{
      const s=await post('admin/version')
      return s.job?.version===v&&s.job?.state===(broken?'failed':'done')
    })
  }
  boot()
  await waitFor(async()=>(await (await fetch(url+'/health')).json()).version===version)
  assert((await post('login',{password})).ok)
  assert.equal((await post('admin/entrance',{slug:'hidden-test'})).slug,'hidden-test')
  assert.equal((await fetch(url+'/admin.html')).status,404)
  assert.equal((await fetch(url+'/admin')).status,404)
  assert.equal((await post('login',{password})).ok,undefined)
  await upgrade('8.1.1',false)
  assert.equal((await post('admin/version')).current,'8.1.1')
  assert.equal((await post('admin/overview')).slug,'hidden-test')
  assert(existsSync(join(root,'mayu.sqlite.before-update')))
  await upgrade('8.1.2',true)
  assert.equal((await post('admin/version')).current,'8.1.1')
  assert.equal((await post('admin/overview')).slug,'hidden-test')
})

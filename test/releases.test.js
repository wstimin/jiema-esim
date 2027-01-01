import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {mkdtempSync,existsSync,readFileSync,readdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {spawn,spawnSync} from 'node:child_process'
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
  if(broken)files['server.js']=Buffer.from(`
    import {DatabaseSync} from 'node:sqlite'
    import {join} from 'node:path'
    import {writeFileSync} from 'node:fs'
    const db=new DatabaseSync(join(process.env.DATA_DIR,'mayu.sqlite'))
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE failed_migration(id INTEGER); UPDATE entrance SET slug='candidate'; UPDATE expenses SET amount=0")
    process.on('message',m=>{
      if(m.type==='serve')writeFileSync(join(process.env.DATA_DIR,'served-early'),'unexpected')
    })
    if(${JSON.stringify(broken)}==='late'){
      process.send({type:'ready',version:${JSON.stringify(v)}})
      setTimeout(()=>process.exit(1),250)
    }else process.exit(1)
  `).toString('base64')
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
  const day=new Date(Date.now()+28800000).toISOString().slice(0,10)
  await post('admin/expense',{amount:'1.23',day,note:'fixture'})
  for(const [v,when] of [['8.1.2','early'],['8.1.3','late']]){
    await upgrade(v,when)
    assert.equal((await post('admin/version')).current,'8.1.1')
    assert.equal((await post('admin/overview')).slug,'hidden-test')
    assert.equal((await post('admin/overview',{view:'finance'})).reconcile.total.expense,123)
    assert.equal(existsSync(join(root,'served-early')),false)
    const db=new DatabaseSync(join(root,'mayu.sqlite'),{readOnly:true})
    try{
      assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='failed_migration'").get(),undefined)
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    }finally{db.close()}
  }
  assert.equal(readdirSync(root).filter(x=>x.startsWith('.failed-upgrade-')).length,2)
})

test('supervisor recovers interrupted migrations and refuses a mismatched checkpoint',t=>{
  const data=mkdtempSync(join(tmpdir(),'mayu-interrupted-'))
  t.after(()=>rmSync(data,{recursive:true,force:true,maxRetries:4}))
  const file=join(data,'mayu.sqlite'),checkpoint=file+'.before-update'
  const db=new DatabaseSync(checkpoint)
  db.exec('CREATE TABLE totals(n INTEGER); INSERT INTO totals VALUES(123)')
  db.close()
  const candidate=new DatabaseSync(file)
  candidate.exec('CREATE TABLE totals(n INTEGER); INSERT INTO totals VALUES(0)')
  candidate.close()
  const state=join(data,'state.json')
  const boot=rollback=>{
    writeFileSync(state,JSON.stringify({job:{version:'9.0.0',state:'running'},rollback}))
    // An absent DATA_KEY prevents the worker from opening the fixture or serving requests.
    return spawnSync(process.execPath,['launcher.js'],{timeout:10000,encoding:'utf8',
      env:{...process.env,DATA_DIR:data,RELEASE_DIR:data,DATA_KEY:''}})
  }
  const read=()=>{
    const db=new DatabaseSync(file,{readOnly:true})
    try{return db.prepare('SELECT n FROM totals').get().n}finally{db.close()}
  }
  const bad=boot('f'.repeat(64))
  assert.match(bad.stderr,/Upgrade copy mismatch/)
  assert.equal(read(),0)
  assert.equal(JSON.parse(readFileSync(state)).job.state,'running')
  const good=boot(createHash('sha256').update(readFileSync(checkpoint)).digest('hex'))
  assert.match(good.stderr,/DATA_KEY/)
  assert.equal(read(),123)
  const saved=JSON.parse(readFileSync(state))
  assert.equal(saved.job.state,'failed')
  assert.equal(saved.rollback,undefined)
})


test('missing maintenance and accounting modules are refused before any staging write',async t=>{
  const root=mkdtempSync(join(tmpdir(),'mayu-package-check-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const missing of ['backup-check.js','maintenance.js','accounting.js','settings-audit.js']){
    const data=JSON.parse(bundle('9.0.0',false))
    delete data.files[missing]
    const raw=Buffer.from(JSON.stringify(data))
    const sha=createHash('sha256').update(raw).digest('hex')
    await assert.rejects(stage(root,{version:data.version,sha},()=>{},async()=>raw),/清单/)
    assert.deepEqual(readdirSync(root),[])
  }
})

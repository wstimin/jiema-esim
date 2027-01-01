import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,readFileSync,writeFileSync,readdirSync,existsSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {recoverCopy} from '../maintenance.js'
import {updater} from '../updates.js'

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'mayu-backup-')),path=join(dir,'test.sqlite'),key=randomBytes(32)
  const store=openStore(path,key),m=store.maintenance,root=path+'.backups'
  t.after(async()=>{
    await m.settled()
    store.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:3})
  })
  return {dir,path,root,key,store,m,file:id=>join(root,id+'.mayu')}
}

test('backup reads WAL, authenticates a fresh SQLite copy, locks maintenance and audits without leaking content',async t=>{
  const {dir,root,store,m,file,key}=setup(t)
  const slug='isolated_test_only'
  store.admin('entrance',{slug})
  const busy=store.auditAs('admin',()=>m.create())
  assert.equal(m.overview().busy,true)
  assert.throws(()=>m.create(),/正在备份/)
  assert.throws(()=>m.preflight(),/正在备份/)
  assert.throws(()=>m.configure({}),/正在备份/)
  const {id}=await busy
  assert.deepEqual(readdirSync(root),[id+'.mayu'])
  const archive=readFileSync(file(id))
  assert.equal(archive.subarray(0,4).toString(),'MYB1')
  assert(!archive.includes(slug)&&!archive.includes(key)&&!archive.includes('SQLite format'))
  store.admin('entrance',{slug:'changed_after_copy'})
  await store.auditAs('admin',()=>m.verify(id))
  assert.equal(store.slug(),'changed_after_copy')
  const view=store.admin('overview',{view:'maintenance'})
  assert.deepEqual(Object.keys(view).sort(),['active','brand','maintenance','sources'])
  assert.equal(view.maintenance.list[0].valid,1)
  const events=store.admin('overview',{view:'audit'}).events.filter(r=>r.category.startsWith('backup'))
  assert.deepEqual(events.map(r=>[r.category,r.actor]),[['backupVerified','admin'],['backupManual','admin']])
  const data=JSON.stringify({events,view})
  for(const s of [slug,key.toString('hex'),dir,'changed_after_copy','proof'])assert(!data.includes(s))
  m.preflight()
})

test('a standalone archive restores into a new directory without sessions, old plans or live writes',async t=>{
  const {store,m,key,file,dir,path}=setup(t)
  store.admin('entrance',{slug:'before_backup'})
  m.configure({revision:1,enabled:true,retain:1})
  const data=new DatabaseSync(path)
  try{data.exec("INSERT INTO sessions(hash,expires) VALUES('test',1000)")}finally{data.close()}
  await m.create()
  const {id}=await m.create()
  store.admin('entrance',{slug:'after_backup'})
  const archive=join(dir,id+'.mayu')
  renameSync(file(id),archive)
  await assert.rejects(recoverCopy(archive,randomBytes(32),dir))
  assert(!readdirSync(dir).some(n=>n.startsWith('mayu-recovery-')))
  const copy=await recoverCopy(archive,key,dir)
  const restored=new DatabaseSync(join(copy,'mayu.sqlite'),{readOnly:true})
  try{
    assert.equal(restored.prepare('SELECT slug FROM entrance').get().slug,'before_backup')
    assert.equal(restored.prepare('SELECT enabled FROM backup_policy').get().enabled,0)
    for(const table of ['sessions','member_sessions','backup_files'])
      assert.equal(restored.prepare('SELECT count(*) n FROM '+table).get().n,0)
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  }finally{restored.close()}
  assert.equal(store.slug(),'after_backup')
  assert.equal(m.overview().policy.enabled,1)
})

test('tamper, substitution, missing files and arbitrary paths never reach the live DB',async t=>{
  const {root,store,m,file}=setup(t)
  for(const id of [undefined,null,123,'../test.sqlite','../','a'.repeat(32)+'\n'])assert.throws(()=>m.verify(id),/编号/)
  await assert.rejects(m.verify('1'.repeat(32)),/未找到/)
  const {id}=await m.create(),original=readFileSync(file(id))
  const changed=Buffer.from(original)
  changed[83]^=1
  writeFileSync(file(id),changed)
  await assert.rejects(m.verify(id),/隔离验证失败/)
  assert.equal(m.overview().list[0].valid,0)
  const other=await m.create()
  writeFileSync(file(id),readFileSync(file(other.id)))
  await assert.rejects(m.verify(id),/隔离验证失败/)
  writeFileSync(file(id),original)
  await m.verify(id)
  assert.equal(m.overview().list.find(r=>r.id===id).valid,1)
  rmSync(file(id))
  assert.equal(m.overview().list.find(r=>r.id===id).valid,0)
  await assert.rejects(m.verify(id),/隔离验证失败/)
  assert.deepEqual(readdirSync(root),[other.id+'.mayu'])
  assert.equal(store.slug(),'admin')
})

test('schedule is opt-in, revision checked, durable and prunes only after verified success',async t=>{
  const {store,root,m,file,path,key}=setup(t)
  assert.equal(m.scheduled(),undefined)
  const config={enabled:true,retain:1,revision:1}
  for(const retain of [0,1.5,31,'7'])assert.throws(()=>m.configure({...config,retain}),/整数/)
  m.configure(config)
  assert.throws(()=>m.configure(config),/刷新/)
  const manual=await m.create()
  const old=await store.auditAs('系统计划',()=>m.scheduled())
  const due=m.overview().policy.due
  assert.equal(m.scheduled(due-1),undefined)
  renameSync(root,root+'-parked')
  writeFileSync(root,'blocked')
  await assert.rejects(m.scheduled(due),/备份未完成/)
  assert(m.overview().policy.failed)
  assert(m.overview().unavailable)
  rmSync(root)
  renameSync(root+'-parked',root)
  assert(existsSync(file(old.id)))
  const next=await m.scheduled(m.overview().policy.due)
  assert(!existsSync(file(old.id)))
  assert(existsSync(file(manual.id))&&existsSync(file(next.id)))
  assert.equal(m.overview().policy.failed,null)
  m.configure({...config,enabled:false,revision:2})
  assert.equal(m.scheduled(Date.now()+864000000),undefined)
  const fresh=openStore(path,key)
  try{
    assert.equal(fresh.maintenance.overview().policy.enabled,0)
    await fresh.maintenance.verify(manual.id)
  }finally{fresh.close()}
})

test('structural checks reject inconsistent foreign keys without publishing or pruning a backup',async t=>{
  const {path,m,file,root}=setup(t)
  m.configure({enabled:true,retain:1,revision:1})
  const old=await m.scheduled()
  const fixture=new DatabaseSync(path)
  try{fixture.exec('PRAGMA foreign_keys=OFF; CREATE TABLE orphan(id INTEGER REFERENCES cards(id)); INSERT INTO orphan VALUES(999)')}
  finally{fixture.close()}
  await assert.rejects(m.scheduled(m.overview().policy.due),/备份未完成/)
  assert.deepEqual(readdirSync(root),[old.id+'.mayu'])
  assert(existsSync(file(old.id)))
})

test('owner API binds actor to session, refuses anonymous requests and omits filesystem paths',async t=>{
  const {store,dir}=setup(t),password=randomBytes(20).toString('hex')
  const server=createApp(store,password,false)
  server.listen(0,'127.0.0.1');await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port+'/api/'
  let cookie=''
  const post=(action,b={})=>fetch(base+action,{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify(b)})
  try{
    assert.equal((await post('admin/backupCreate')).status,401)
    cookie=(await post('login',{password})).headers.get('set-cookie').split(';')[0]
    const r=await post('admin/backupCreate',{actor:'bogus'})
    assert.equal(r.status,200)
    const {id}=await r.json()
    assert.equal((await post('admin/backupVerify',{id})).status,200)
    assert.equal((await post('admin/backupVerify',{id:'../'})).status,400)
    assert.equal((await post('admin/backupPolicy',{revision:1,enabled:false,retain:10})).status,200)
    const events=store.admin('overview',{view:'audit'}).events
    assert(events.every(r=>r.actor==='admin'))
    assert(!JSON.stringify(events).includes(dir))
  }finally{await new Promise(resolve=>server.close(resolve))}
})

test('update checks storage and active tasks again after staging, before switching',async()=>{
  const target={version:'9.9.9',sha:'9'.repeat(64)}
  for(const reason of ['active','disk']){
    let staged=false,activated=false,checks=0
    const u=updater({active:()=>staged&&reason==='active',check:async()=>target,
      preflight:()=>{checks++;if(staged&&reason==='disk')throw Error('disk')},
      prepare:async()=>{staged=true},activate:()=>{activated=true}})
    await u.inspect()
    u.start(target)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(u.status().job.state,'failed')
    assert.equal(activated,false)
    assert.equal(checks,reason==='active'?1:2)
  }
})

test('missing recovery tables or policy cannot be labelled as a verified backup',async t=>{
  const {path,m,root}=setup(t)
  const {id}=await m.create()
  const db=new DatabaseSync(path)
  try{
    db.exec("ALTER TABLE member_sessions RENAME TO missing_member_sessions")
    await assert.rejects(m.create(),/备份未完成/)
    db.exec("ALTER TABLE missing_member_sessions RENAME TO member_sessions; DELETE FROM backup_policy")
    await assert.rejects(m.create(),/备份未完成/)
    assert.deepEqual(readdirSync(root),[id+'.mayu'])
    await m.verify(id)
  }finally{db.close()}
})

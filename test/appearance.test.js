import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {allowed} from '../updates.js'

function setup(t){
  const db=openStore(':memory:',randomBytes(32))
  t.after(()=>db.close())
  return db
}
const read=db=>db.admin('siteConfig',{})
const save=(db,{revision,values},patch)=>db.admin('saveSite',{revision,values:{...values,...patch}})

test('site migration keeps basic settings, stores unpublished text privately, persists and restores independently of FX',t=>{
  const root=mkdtempSync(join(tmpdir(),'mayu-appearance-')),path=join(root,'test.sqlite'),key=randomBytes(32)
  let db=openStore(path,key)
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true})})
  db.admin('settings',{section:'basic',brand:'旧名称',fx:'7.2',notice:'价格说明',contact:'客服',buy_url:'',api_doc:''})
  const old=read(db)
  assert.equal(old.values.api_doc,false)
  const v=save(db,old,{brand:'新名称',theme:'pine',announcement:'未发布的消息',particles:false})
  assert.equal(db.catalog().announcement,'')
  assert.equal(db.catalog().notice,'价格说明')
  assert.equal(db.catalog().theme,'pine')
  assert.equal(db.catalog().particles,false)
  db.close()
  db=openStore(path,key)
  assert.deepEqual(read(db),v)
  db.admin('exchangeRate',{fx:'7.5',previous:7.2})
  assert.throws(()=>db.admin('exchangeRate',{fx:'7.3',previous:7.2}),/变更/)
  const restored=save(db,v,v.history[1].values)
  assert.deepEqual(restored.values,old.values)
  assert.equal(db.admin('overview',{view:'business'}).fx,7.5)
  assert.equal(db.catalog().brand,'旧名称')
  assert.ok(restored.revision>v.revision)
})

test('settings are validated atomically and concurrent drafts never overwrite a newer version',t=>{
  const db=setup(t),old=read(db)
  for(const patch of [{theme:'unavailable'},{brand:'  '},{buy_url:'javascript:alert(1)'},{buy_url:'http://u:p@localhost/'},{announce:true},{fx:1},{particles:'off'},{title:'X'.repeat(49)}])
    assert.throws(()=>save(db,old,{brand:'编辑中',...patch}))
  assert.deepEqual(read(db),old)
  db.admin('settings',{section:'apiDoc',api_doc:''})
  assert.throws(()=>save(db,old,{brand:'冲突'}),/刷新/)
  const v=save(db,read(db),{announce:true,announcement:'公告',loadPanel:true})
  assert.equal(db.catalog().announcement,'公告')
  assert.deepEqual(save(db,v,{}),v)
  for(let i=0;i<32;i++)save(db,read(db),{title:'标题'+i})
  assert.equal(read(db).history.length,30)
  assert.equal(db.catalog().apiDoc,false)
  const view=db.admin('overview',{view:'settings'})
  assert.deepEqual(Object.keys(view).sort(),['brand','site','slug','sources'])
  assert.deepEqual(view.sources,[])
})

test('public data and versioned settings remain separate, summary is opt-in, no per-job data',async t=>{
  const db=setup(t),server=createApp(db,randomBytes(16).toString('hex'))
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>server.close())
  const get=(p,opts)=>fetch('http://127.0.0.1:'+server.address().port+'/api/'+p,opts)
  for(const action of ['siteConfig','saveSite','exchangeRate']){
    const r=await get('admin/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
    assert.equal(r.status,401)
  }
  const before=await get('catalog'),etag=before.headers.get('etag')
  assert.deepEqual(await (await get('site-load')).json(),{enabled:false})
  const v=save(db,read(db),{title:'示例',loadPanel:true,announcement:'不对外展示'})
  const r=await get('catalog',{headers:{'if-none-match':etag}})
  assert.equal(r.status,200)
  const cat=await r.json()
  assert.equal(cat.title,'示例')
  assert.doesNotMatch(JSON.stringify(cat),/不对外展示|history|revision|proxy|slug/)
  const load=await (await get('site-load')).json()
  assert.deepEqual(Object.keys(load).sort(),['at','auto','capacity','confirm','enabled','free','queued','tools','used','waiting'])
  assert.equal(load.capacity,load.free);assert.equal(load.used,0)
  assert.equal(load.auto.capacity+load.tools.capacity,load.capacity)
  save(db,v,{loadPanel:false})
  assert.deepEqual(await (await get('site-load')).json(),{enabled:false})
  for(const path of ['appearance.js','settings-audit.js','public/site-settings.js','public/site-frame.js','public/sky.js'])assert.ok(allowed(path))
})
test('audit events commit with changes, omit private values and never record rejected writes',t=>{
  const db=setup(t)
  const events=()=>db.admin('overview',{view:'audit'}).events
  assert.deepEqual(events(),[])
  const base=read(db)
  assert.throws(()=>save(db,base,{brand:''}))
  assert.deepEqual(events(),[])
  db.admin('entrance',{slug:'a-private-route'})
  const v=save(db,base,{contact:'a-private-contact'})
  save(db,v,{})
  db.admin('exchangeRate',{previous:7.2,fx:7.4})
  assert.deepEqual(events().map(e=>e.category),['fx','site','entrance'])
  assert.equal(events()[1].ref,v.revision)
  assert.doesNotMatch(JSON.stringify(events()),/private|contact|slug/)
  assert.equal(db.resourceSummary().enabled,false)
  assert.equal(db.admin('overview',{view:'home'}).resources.used,0)
})

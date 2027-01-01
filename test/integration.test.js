import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {api} from '../public/common.js'
import {publicTaskBalance} from '../public-receipt.js'
import {readFileSync} from 'node:fs'
import {chinaDay} from '../market.js'

function fixture(t,adapter=()=>{throw Error('offline only')}){
  const dir=mkdtempSync(join(tmpdir(),'mayu-audit-')),file=join(dir,'fixture.sqlite')
  const store=openStore(file,randomBytes(32),adapter)
  const db=new DatabaseSync(file)
  t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true,maxRetries:3})})
  const request=(action,body={})=>store.auditAs('admin',()=>store.adminRequest(action,body))
  const view=view=>request('overview',{view})
  return {db,store,request,view}
}

test('summary, delegated finance, line pages and daily export share the same accounting version',t=>{
  const {store,request,view,db}=fixture(t)
  const day=chinaDay(Date.now())
  const first=view('finance')
  const query={from:first.from,to:first.to,snapshot:first.snapshot}
  assert.ok(first.snapshot)
  assert.equal(store.limitedOverview({view:'finance'}).snapshot,first.snapshot)
  assert.deepEqual(request('financeLines',{...query,checkOnly:true}),{current:true})
  assert.equal(request('financeLines',query).total,0)
  const site=view('settings').site
  request('saveSite',{revision:site.revision,values:{...site.values,brand:'测试品牌'}})
  assert.equal(view('finance').snapshot,first.snapshot)
  request('expense',{amount:'3.75',day,note:'PRIVATE_NOTE'})
  for(const kind of ['all','order','tool','expense','reduction','refund'])
    assert.deepEqual(request('financeLines',{...query,kind}),{stale:true})
  assert.deepEqual(request('financeLines',{...query,checkOnly:true}),{stale:true})
  const next=store.limitedOverview({view:'finance'})
  assert.notEqual(next.snapshot,first.snapshot)
  assert.equal(next.reconcile.total.expense,375)
  const lines=request('financeLines',{...query,snapshot:next.snapshot})
  assert.equal(lines.rows[0].expense,375)
  assert.doesNotMatch(JSON.stringify([next,lines]),/PRIVATE_NOTE/)
  db.exec('BEGIN; UPDATE expenses SET amount=999; ROLLBACK')
  assert.equal(view('finance').snapshot,next.snapshot)
  db.exec('UPDATE expenses SET amount=999')
  assert.deepEqual(request('financeLines',{...query,snapshot:next.snapshot}),{stale:true})
  assert.equal(view('finance').reconcile.total.expense,999)
})

test('invalid posting dates agree across the finance, overview and exception screens',t=>{
  const {db,view,request}=fixture(t)
  db.exec("INSERT INTO orders(state,day,revenue,spend) VALUES('done','2026-02-29',99,1),('cost',NULL,NULL,6)")
  db.exec("INSERT INTO cost_changes(order_id,at,day,previous,current) VALUES(1,1,'2026-02-29',20,10)")
  const q={from:'2026-02-01',to:'2026-03-02'}
  const f=request('overview',{...q,view:'finance'})
  assert.equal(f.reconcile.undated,2)
  assert.equal(f.reconcile.total.sales,0)
  assert.equal(f.reductions.n,0)
  assert.equal(request('financeLines',{...q,kind:'reduction'}).total,0)
  assert.equal(view('exceptions').desk.counts.incomplete,2)
  assert.equal(view('home').resources.exceptions.incomplete,2)
})

test('private receipt data cannot bypass the public resource setting or return retired fields',async t=>{
  const {store,db}=fixture(t)
  const card={total:9,used:1,inflight:2,mode:'auto',expires:null,tail:'PRIVATE',price:99,name:'PRIVATE',stats:{resources:20}}
  assert.deepEqual(publicTaskBalance(card),{total:9,used:1,inflight:2,mode:'auto',expires:null})
  assert.deepEqual(store.resourceSummary(),{enabled:false})
  db.exec("INSERT INTO auto_jobs(id,status,total,success,fail,token,cdk_hash) VALUES(1,'done',1,0,1,'fixture','unused')")
  db.exec("INSERT INTO auto_accounts(id,job_id,status,account,result) VALUES(1,1,'failed','PRIVATE','PRIVATE')")
  const receipt=store.autoJob(1,'fixture',{receipt:true})
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE|resources|stats|fixture/)
  assert.equal(receipt.billing.failed,1)
  assert.equal(store.autoList,undefined)
  const server=createApp(store,randomBytes(24).toString('hex'),false)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
    const base='http://127.0.0.1:'+server.address().port
    const legacy=await fetch(base+'/api/auto/list')
    assert.equal(legacy.status,410)
    assert.equal(legacy.headers.get('cache-control'),'no-store')
    assert.doesNotMatch(await legacy.text(),/token|fixture|PRIVATE/)
    const r=await fetch(base+'/api/auto/job/1?token=fixture')
    assert.doesNotMatch(await r.text(),/PRIVATE|resources|stats|fixture/)
  }finally{server.close()}
})

test('the public catalog request propagates its timeout even without a POST body',async t=>{
  const signal=AbortSignal.abort()
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'/api/catalog')
    assert.equal(options.signal,signal)
    options.signal.throwIfAborted()
  })
  await assert.rejects(api('catalog',null,signal),{name:'AbortError'})
})

test('retired progress renderers and private counters have no surviving page dependencies',()=>{
  const read=name=>readFileSync(new URL('../public/'+name,import.meta.url),'utf8')
  for(const name of ['auto.html','auto.js','tools.html','tools.js','style.css'])
    assert.doesNotMatch(read(name),/ms-labels|ms-node|ms-track|ms-fill|poolStats|auto\/list/)
})

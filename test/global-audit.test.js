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
import {permitted} from '../team.js'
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

test('reserved route edits leave the login address, sessions and audit log intact',t=>{
  const {store,request,view}=fixture(t)
  const before=store.slug(),events=view('audit').events.length
  store.sessions.set('fixture',Date.now()+60_000)
  for(const slug of ['api','health','/auto','TOOLS','api-doc'])
    assert.throws(()=>request('entrance',{slug}),/入口|不能/)
  assert.equal(store.slug(),before)
  assert.ok(store.sessions.get('fixture'))
  assert.equal(view('audit').events.length,events)
})

test('disabled documentation is not delivered on either URL, including compressed responses',async t=>{
  const {store,view,request}=fixture(t)
  const server=createApp(store,randomBytes(24).toString('hex'),false)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
    const base='http://127.0.0.1:'+server.address().port
    for(const enabled of [true,false,true]){
      const {values,revision}=view('settings').site
      request('saveSite',{revision,values:{...values,api_doc:enabled}})
      for(const path of ['/api-doc','/apidoc.html']){
        const r=await fetch(base+path,{headers:{'accept-encoding':path==='/api-doc'?'gzip':'identity'}})
        assert.equal(r.headers.get('cache-control'),'no-store')
        const html=await r.text()
        assert.equal(html.includes('id="doc"'),enabled)
        if(!enabled){
          assert.match(html,/id="closed">/)
          assert.doesNotMatch(html,/apiBase|\/api\/v1\//)
        }
      }
    }
  }finally{server.close()}
})

test('balance snapshots from before a configuration edit cannot overwrite a cleared balance',async t=>{
  let resolve
  const {request,view}=fixture(t,()=>({balance:()=>new Promise(ok=>{resolve=ok})}))
  const original={name:'离线样例',kind:'grizzly',secret:'placeholder'}
  const {id}=request('source',original)
  const revision=view('sources').sources[0].revision
  const pending=request('balance',{id})
  request('source',{...original,id,revision,secret:'changed-placeholder'})
  resolve(101)
  await assert.rejects(pending,/配置已变更/)
  const source=view('sources').sources[0]
  assert.equal(source.balance,null)
  assert.equal(source.checked,null)
})

test('delegated permission matrix is closed by default and audit projections exclude extra columns',t=>{
  const {db,store}=fixture(t)
  for(const role of ['operations','finance','support','viewer','unassigned']){
    const user={role,changeRequired:false}
    for(const action of ['balance','source','sourceImpact','toggleMany','settings','toolsSettings','expense','member','entrance','reconcile','version','backupCreate'])
      assert.equal(permitted(user,action,{}),false)
    for(const action of ['financeLines','saveSite']){
      assert.equal(permitted(user,action,{}),action==='financeLines'?role==='finance':role==='operations')
      assert.equal(permitted({...user,changeRequired:true},action,{}),false)
    }
  }
  db.exec("ALTER TABLE settings_events ADD COLUMN extra TEXT; INSERT INTO settings_events(at,category,extra) VALUES(1,'site','PRIVATE')")
  assert.doesNotMatch(JSON.stringify(store.limitedOverview({view:'audit'})),/PRIVATE|extra/)
})

test('invalid dates and fractional cents are rejected without any accounting or audit write',t=>{
  const {request,db,view}=fixture(t)
  const before=view('audit').events.length
  for(const [day,amount] of [['2024-02-30','2'],['2024-13-04','1'],['2024-01-01','1.005'],['2024-01-01',[3]]])
    assert.throws(()=>request('expense',{day,amount,note:'fixture'}),/日期|支出|金额/)
  assert.equal(db.prepare('SELECT count(*) n FROM expenses').get().n,0)
  assert.equal(view('audit').events.length,before)
})

test('card usage, prorated revenue and unattached postings are checked independently of sales totals',t=>{
  const {db,view,store}=fixture(t)
  const day=chinaDay(Date.now())
  db.exec("INSERT INTO tools_cards(id,used,total,price) VALUES (1,1,3,100),(2,2,3,100),(3,1,3,100)")
  const post=db.prepare('INSERT INTO tools_orders(card_id,revenue,day) VALUES(?,?,?)')
  post.run(1,33,day);post.run(2,33,day);post.run(3,34,day);post.run(99,1,day)
  const q={from:day,to:day}
  const first=view('finance').reconcile
  assert.deepEqual(first.toolAudit,{cards:2,unlinked:1})
  assert.deepEqual(store.limitedOverview({view:'finance'}).reconcile.toolAudit,first.toolAudit)
  assert.equal(store.admin('overview',q).totals.sales,101)
  post.run(2,34,day)
  db.exec('UPDATE tools_orders SET revenue=33 WHERE card_id=3')
  assert.deepEqual(view('finance').reconcile.toolAudit,{cards:0,unlinked:1})
})

test('invalid accounting dates never enter period totals or line items',t=>{
  const {db,store}=fixture(t)
  db.exec("INSERT INTO expenses(day,amount) VALUES('2025-02-29',99),('2025-02-28',42),('2025-02-28',NULL)")
  const q={view:'finance',from:'2025-02-01',to:'2025-03-01'}
  const r=store.admin('overview',q)
  assert.equal(r.reconcile.undated,1)
  assert.equal(r.reconcile.missing,1)
  assert.equal(r.reconcile.total.expense,42)
  assert.equal(r.periods.all.expense,42)
  assert.equal(r.expenses.length,2)
  assert.equal(store.admin('financeLines',q).total,2)
})
test('an incomplete form cannot implicitly switch a paid service to free or change the price',t=>{
  const {request,view}=fixture(t)
  const revision=view('tools').versions.toolsSettings
  const saved=request('toolsSettings',{enabled:true,cdk:true,price:'12.10',revision})
  const before=view('tools')
  for(const invalid of [
    {enabled:true,price:'12'}, {cdk:false,price:'1'},
    {enabled:true,cdk:false,price:['1']},{enabled:1,cdk:'false',price:3}
  ])assert.throws(()=>request('toolsSettings',{...invalid,revision:saved.revision}),/开关|价格/)
  assert.deepEqual(view('tools'),before)
  const after=request('toolsSettings',{enabled:false,cdk:false,price:0,revision:saved.revision})
  assert.equal(after.enabled,false)
  assert.equal(after.cdk,false)
})

test('a delayed admin read does not disclose data after its session has been revoked',async t=>{
  const {store}=fixture(t)
  const key=randomBytes(20).toString('hex')
  const started=Promise.withResolvers(),response=Promise.withResolvers()
  const server=createApp({...store,adminRequest(){started.resolve();return response.promise}},key,false)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
    const base='http://127.0.0.1:'+server.address().port+'/api/'
    const post=(action,cookie,body={})=>fetch(base+action,{method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify(body)})
    const login=await post('login','',{password:key})
    const cookie=login.headers.get('set-cookie').split(';')[0]
    const pending=post('admin/overview',cookie,{view:'business'})
    await started.promise
    assert.equal((await post('logout',cookie)).status,200)
    response.resolve({data:'PRIVATE'})
    const r=await pending
    assert.equal(r.status,401)
    assert.doesNotMatch(await r.text(),/PRIVATE/)
  }finally{response.resolve({});server.close()}
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openStore} from '../store.js'
import {openAccounting} from '../accounting.js'
import {chinaDay} from '../market.js'
import {resourceState} from '../public/resource-state.js'
import {allowed} from '../updates.js'

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'mayu-ledger-')),file=join(dir,'test.sqlite')
  const s=openStore(file,randomBytes(32)),db=new DatabaseSync(file)
  t.after(()=>{db.close();s.close();rmSync(dir,{recursive:true,force:true})})
  const one=(sql,...params)=>db.prepare(sql).get(...params)
  const all=(sql,...params)=>db.prepare(sql).all(...params)
  const run=(sql,...params)=>db.prepare(sql).run(...params)
  openAccounting({db,one,all,settings:()=>({})})
  const today=chinaDay(Date.now()),yesterday=chinaDay(Date.now()-86400000)
  const order=(state,day,revenue,spend)=>Number(run(`INSERT INTO orders(state,started,provider,project,day,revenue,spend,note)
      VALUES(?,?,'示例供应商','测试项目',?,?,?,'private order note')`,state,Date.now(),day,revenue,spend).lastInsertRowid)
  return {s,one,run,order,today,yesterday}
}

test('posted figures reconcile across dates, settings, owner and delegated read views',t=>{
  const {s,run,order,today,yesterday}=setup(t)
  order('done',today,550,100)
  order('charged',today,200,35)
  order('cost',today,null,60)
  order('done',yesterday,2000,1100)
  order('refunded',today,111,111)
  run("INSERT INTO tools_orders(day,revenue) VALUES(?,150),(?,500)",today,yesterday)
  s.admin('expense',{day:today,amount:'1.25',note:'internal notes'})
  const q={view:'finance',from:today,to:today}
  const v=s.admin('overview',q)
  assert.deepEqual(v.reconcile.total,{count:3,sales:900,spend:195,expense:125,profit:580})
  assert.equal(v.reconcile.matched,true)
  assert.equal(v.periods.yesterday.profit,1400)
  assert.equal(v.periods.all.profit,1980)
  assert.equal(s.admin('overview',{view:'home'}).summary[0].profit,580)
  assert.deepEqual(s.limitedOverview(q).reconcile,v.reconcile)
  assert.doesNotMatch(JSON.stringify(s.limitedOverview(q)),/internal notes|private order note|proxy|slug/)
  s.admin('toolsSettings',{enabled:true,cdk:true,price:'10'})
  assert.deepEqual(s.admin('overview',{from:today,to:today}).totals,{count:3,sales:900,spend:195})
  s.admin('toolsSettings',{enabled:true,cdk:false,price:'7'})
  assert.deepEqual(s.admin('overview',q).summary,v.summary)
  const rows=s.admin('financeLines',q)
  assert.equal(rows.total,5)
  assert.equal(rows.rows.reduce((n,r)=>n+r.sales-r.spend-r.expense,0),580)
  assert.doesNotMatch(JSON.stringify(rows),/internal notes|private order note|password|phone|token/)
  assert.equal(s.admin('financeLines',{...q,kind:'tool'}).total,1)
})

test('cost reductions are linked to original posting day, never double counted or recorded on rollback',t=>{
  const {s,order,run,yesterday}=setup(t)
  const id=order('cost',yesterday,null,310)
  const q={from:yesterday,to:yesterday,view:'finance'}
  run('UPDATE orders SET spend=210 WHERE id=?',id)
  run('BEGIN');run('UPDATE orders SET spend=0 WHERE id=?',id);run('ROLLBACK')
  const f=s.admin('overview',q)
  assert.equal(f.reconcile.total.profit,-210)
  assert.equal(f.reductions.amount,100)
  const lines=s.admin('financeLines',{...q,kind:'reduction'})
  assert.equal(lines.total,1)
  assert.equal(lines.rows[0].order_id,id)
  assert.equal(lines.rows[0].previous,310)
  assert.equal(lines.rows[0].current,210)
})

test('review notes preserve original amounts, reject stale and resolved records, distinguish sources',t=>{
  const {s,one,order,run,today}=setup(t)
  const id=order('review',null,null,null)
  run("INSERT INTO phone_orders(id,created,state,note) VALUES(?,?,'to_refund','internal note')",id,Date.now())
  order('done',today,150,null)
  const totals=s.admin('overview',{view:'finance'}).reconcile
  assert.equal(totals.missing,1)
  assert.equal(totals.undated,0)
  assert.equal(s.admin('financeLines',{}).rows[0].missingSpend,1)
  const read=()=>s.admin('overview',{view:'exceptions'}).desk
  assert.deepEqual(read().counts,{review:1,to_refund:1,incomplete:1})
  assert.deepEqual(s.admin('resourceStatus',{}).exceptions,read().counts)
  assert.doesNotMatch(JSON.stringify(read()),/internal note|private order note|phone|token/)
  const detail=()=>s.admin('reviewDetail',{kind:'order',id})
  const before=one('SELECT * FROM orders WHERE id=?',id)
  const item=detail().item
  assert.throws(()=>s.admin('reviewRecord',{...item,reason:'   '}))
  const record={...item,stage:'noted',reason:'已核对，等待上游确认',actor:'bogus'}
  s.auditAs('admin',()=>s.admin('reviewRecord',record))
  assert.throws(()=>s.admin('reviewRecord',record),/变化/)
  assert.deepEqual(one('SELECT * FROM orders WHERE id=?',id),before)
  assert.equal(detail().history[0].actor,'admin')
  assert.equal(read().total,3)
  assert.equal(s.admin('reviewDetail',{kind:'purchase',id}).history.length,0)
  const current=detail().item
  run("UPDATE orders SET state='refunded' WHERE id=?",id)
  assert.throws(()=>s.admin('reviewRecord',{...current,reason:'已变化'}),/变化/)
  assert.equal(detail().item,null)
  assert.equal(detail().history.length,1)
  assert.equal(read().total,2)
  run('UPDATE orders SET finished=? WHERE id=?',Date.now(),id)
  run("UPDATE phone_orders SET state='refunded',finished=? WHERE id=?",Date.now(),id)
  const returns=s.admin('financeLines',{kind:'refund'})
  assert.deepEqual(returns.rows.map(r=>r.kind),['order','purchase'])
  assert.doesNotMatch(JSON.stringify(returns),/private|note|phone/)
  assert.equal(s.admin('financeLines',{}).total,1)
  assert.equal(s.admin('overview',{view:'exceptions',filter:'history'}).desk.total,1)
})

test('ledger pagination, date checks and update manifest are bounded',t=>{
  const {s,order,today}=setup(t)
  for(let i=0;i<23;i++)order('done',today,10,2)
  const a=s.admin('financeLines',{}),b=s.admin('financeLines',{page:2})
  assert.equal(a.rows.length,20);assert.equal(b.rows.length,3)
  assert.equal(new Set(a.rows.concat(b.rows).map(x=>x.id)).size,23)
  for(const patch of [{from:'2026-02-30'},{from:'2022-12-01',to:'2027-01-01'},{kind:'other'},{page:0}])
    assert.throws(()=>s.admin('financeLines',patch))
  for(const path of ['accounting.js','review-desk.js','public/accounts.js'])assert.ok(allowed(path))
})
test('public and admin resource cards share the same measurements and status rules',t=>{
  const {s}=setup(t),v=s.admin('siteConfig',{})
  s.admin('saveSite',{revision:v.revision,values:{...v.values,loadPanel:true}})
  const {at,...measures}=s.resourceSummary()
  const {at:timestamp,exceptions,...admin}=s.admin('resourceStatus',{})
  assert.deepEqual(admin,measures)
  const data={at,...measures}
  assert.equal(resourceState(data),'有空闲资源')
  assert.equal(resourceState({...data,capacity:0,free:0}),'暂无容量')
  assert.equal(resourceState({...data,free:0,used:data.capacity}),'资源繁忙')
  assert.equal(resourceState({...data,queued:1}),'正在排队')
  assert.equal(resourceState({...data,used:-1}),'数据异常')
  assert.equal(resourceState(data,true),'更新维护中')
  assert.ok(allowed('public/resource-state.js'))
})
test('product attribution survives renames without duplicating a posting for multiple channel links',t=>{
  const {s,run,today}=setup(t)
  run("INSERT INTO goods(id,name) VALUES(40,'历史商品')")
  run("INSERT INTO cards(id,gid,hash) VALUES(42,40,'fixture')")
  run('INSERT INTO reseller_cards(key_id,card_id) VALUES(31,42),(31,42)')
  run("INSERT INTO orders(cid,state,day,revenue,spend) VALUES(42,'done',?,150,20)",today)
  run("UPDATE goods SET name='新版商品' WHERE id=40")
  run('UPDATE orders SET cid=NULL WHERE cid=42')
  const q={view:'finance'}
  const rows=s.admin('overview',q).origins
  assert.equal(rows.length,1)
  assert.equal(rows[0].name,'历史商品')
  assert.equal(rows[0].channel,31)
  assert.equal(rows[0].sales,150)
  assert.deepEqual(rows,s.limitedOverview(q).origins)
})

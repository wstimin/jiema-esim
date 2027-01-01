import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../store.js'
import {openMaintenance,recoverCopy} from '../maintenance.js'
import {openAccounting} from '../accounting.js'
import {openReviewDesk} from '../review-desk.js'
import {openTeam,permitted} from '../team.js'
import {openAppearance} from '../appearance.js'
import {installSettingsAudit} from '../settings-audit.js'
import {publicToolReceipt,publicTaskReceipt} from '../public-receipt.js'
import {scrubSession} from '../public/auto-receipt.js'
import {toolBalance,toolBill} from '../public/tool-receipt.js'

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'mayu-local-'))
  const path=join(root,'sample.sqlite'),key=randomBytes(32)
  const offline=()=>{throw Error('offline test only')}
  openStore(path,key,offline,offline).close()
  const db=new DatabaseSync(path)
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true,maxRetries:3})})
  const sql={db,key,path,
    one:(q,...p)=>db.prepare(q).get(...p),
    all:(q,...p)=>db.prepare(q).all(...p),
    run:(q,...p)=>db.prepare(q).run(...p),
    transaction:fn=>{
      db.exec('BEGIN IMMEDIATE')
      try{const result=fn();db.exec('COMMIT');return result}
      catch(e){db.exec('ROLLBACK');throw e}
    }
  }
  const site=openAppearance(sql)
  openTeam(sql)
  const audit=installSettingsAudit(db)
  return {...sql,root,site,audit,finance:openAccounting(sql),desk:openReviewDesk(sql),backup:openMaintenance(sql)}
}
const day='2026-01-02'
const range={from:day,to:day}

test('财务报表与流水检测跨窗口数据变更',t=>{
  const {finance,run}=fixture(t)
  run("INSERT INTO orders(state,day,revenue,spend) VALUES ('done',?,325,98)",day)
  const first=finance.report(range,'finance')
  assert.equal(first.reconcile.total.profit,227)
  run('INSERT INTO expenses(day,amount) VALUES(?,25)',day)
  assert.deepEqual(finance.lines({...range,snapshot:first.snapshot}),{stale:true})
  const next=finance.report(range,'finance')
  assert.equal(next.reconcile.total.profit,202)
  assert.equal(finance.lines({...range,snapshot:next.snapshot}).total,2)
})

test('无效日期归入异常列表，不计入利润',t=>{
  const {finance,run,desk}=fixture(t)
  run("INSERT INTO orders(state,day,revenue,spend) VALUES ('done','2026-02-29',450,28)")
  const report=finance.report({from:'2026-02-01',to:'2026-03-01'},'finance')
  assert.equal(report.reconcile.undated,1)
  assert.equal(report.reconcile.total.profit,0)
  assert.equal(desk.counts().incomplete,1)
})

test('备份验证、错误密钥拒绝和恢复副本隔离',async t=>{
  const {backup,root,path,key,run,one}=fixture(t)
  run("INSERT INTO sessions(hash,expires) VALUES('sample',9999999999999)")
  run('INSERT INTO expenses(day,amount) VALUES(?,25)',day)
  backup.configure({enabled:true,retain:3,revision:1})
  const {id}=await backup.create()
  await backup.verify(id)
  const file=join(path+'.backups',id+'.mayu')
  run('UPDATE expenses SET amount=40')
  await assert.rejects(recoverCopy(file,randomBytes(32),root))
  const folder=await recoverCopy(file,key,root)
  const copy=new DatabaseSync(join(folder,'mayu.sqlite'),{readOnly:true})
  try{
    assert.equal(copy.prepare('SELECT amount FROM expenses').get().amount,25)
    assert.equal(copy.prepare('SELECT count(*) n FROM sessions').get().n,0)
    assert.equal(copy.prepare('SELECT enabled FROM backup_policy').get().enabled,0)
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.equal(copy.prepare('PRAGMA foreign_key_check').all().length,0)
    assert.equal(one('SELECT amount FROM expenses').amount,40)
    assert.equal(one('SELECT count(*) n FROM sessions').n,1)
  }finally{copy.close()}
})

test('站点版本冲突与审计字段隔离',t=>{
  const {site,audit,one,transaction}=fixture(t)
  const {revision,values}=site.manage()
  const draft={revision,values:{...values,brand:'离线样例',announcement:'PRIVATE',announce:false}}
  audit('example',()=>transaction(()=>site.save(draft)))
  assert.throws(()=>transaction(()=>site.save(draft)))
  assert.equal(site.catalog().brand,'离线样例')
  assert.doesNotMatch(JSON.stringify(site.catalog()),/PRIVATE/)
  const log=one("SELECT * FROM settings_events WHERE category='site'")
  assert.equal(log.actor,'example')
  assert.doesNotMatch(JSON.stringify(log),/PRIVATE/)
})

test('权限按角色限制，首次改密前禁止业务访问',()=>{
  for(const role of ['operations','finance','support','viewer','unknown']){
    const user={role,changeRequired:false}
    assert.equal(permitted(user,'financeLines',{}),role==='finance')
    assert.equal(permitted(user,'saveSite',{}),role==='operations')
    for(const action of ['backupCreate','backupVerify','expense','member'])
      assert.equal(permitted(user,action,{}),false)
    assert.equal(permitted({...user,changeRequired:true},'financeLines',{}),false)
  }
})

test('网页账单脱敏、旧会话清理与费用缺失提示',()=>{
  const row={id:1,status:'failed',email:'PRIVATE',result:'PRIVATE',code:'PRIVATE'}
  const job={...row,stats:{resources:10},token:'PRIVATE',accounts:[row]}
  for(const project of [publicTaskReceipt,publicToolReceipt])
    assert.doesNotMatch(JSON.stringify(project(job)),/PRIVATE|resources|stats/)
  let saved=JSON.stringify({jobId:1,token:'fixture',code:'PRIVATE'})
  scrubSession({getItem:()=>saved,setItem:(_,v)=>{saved=v},removeItem:()=>{saved=null}},'sample')
  assert.deepEqual(JSON.parse(saved),{jobId:1,token:'fixture'})
  assert.match(toolBalance({total:5,used:4,inflight:2}),/待核对/)
  assert.match(toolBill('unknown').title,/待核对/)
})

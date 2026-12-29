import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../store.js'

function fresh(t){
  const dir=mkdtempSync(join(tmpdir(),'mayu-cardadmin-'))
  const file=join(dir,'t.sqlite')
  const s=openStore(file,randomBytes(32))
  const db=new DatabaseSync(file)
  t.after(()=>{try{db.close()}catch{};try{s.close()}catch{};try{rmSync(dir,{recursive:true,force:true})}catch{}})
  return {s,db}
}
const plan=(s,name='自动卡')=>s.admin('plan',{name,uses:5,price:100,currency:'USD',cap:0.5,scope:'all',mode:'auto',validity:'forever',allServices:true,allCountries:true,services:[],countries:[],manual:false})

test('card code can be revealed and exported as txt; legacy cards cannot',async t=>{
  const {s,db}=fresh(t)
  const g=plan(s)
  const [code]=s.admin('issue',{id:g.id,count:1}).codes
  const card=s.admin('overview',{}).cards[0]
  assert.equal(s.admin('cardCode',{id:card.id}).code,code)
  const ex=s.admin('exportCodes',{})
  assert.equal(ex.count,1); assert.equal(ex.skipped,0); assert.equal(ex.txt,code+'\n')
  // 旧卡（升级前生成，没有 code_enc）无法还原
  const legacy=db.prepare('INSERT INTO cards(hash,tail,gid,created,sale,mode) VALUES(?,?,?,?,?,?)').run('legacy-hash','LEGACY',g.id,Date.now(),100,'auto').lastInsertRowid
  assert.throws(()=>s.admin('cardCode',{id:Number(legacy)}),/旧卡无法还原/)
  const ex2=s.admin('exportCodes',{})
  assert.equal(ex2.count,1); assert.equal(ex2.skipped,1)
})

test('void cards can be deleted without losing the ledger',async t=>{
  const {s,db}=fresh(t)
  const g=plan(s)
  s.admin('issue',{id:g.id,count:1})
  const card=s.admin('overview',{}).cards[0]
  const day='2026-12-29'
  db.prepare("UPDATE cards SET used=1,state='done',revision=1 WHERE id=?").run(card.id)
  db.prepare('INSERT INTO orders(cid,state,project,region,started,finished,revenue,spend,day) VALUES(?,?,?,?,?,?,?,?,?)').run(card.id,'done','自动卡','US',Date.now(),Date.now(),5000,0,day)
  // 未作废且已核销：仍然拦住
  let r=s.admin('deleteCards',{ids:[card.id]})
  assert.equal(r.deleted,0); assert.match(r.blocked[0].reason,/已有核销记录/)
  // 作废后可以删
  s.admin('voidCards',{ids:[card.id]})
  r=s.admin('deleteCards',{ids:[card.id]})
  assert.equal(r.deleted,1); assert.equal(r.blocked.length,0)
  const o=db.prepare('SELECT cid,card_tail,state,revenue FROM orders').get()
  assert.equal(o.cid,null); assert.equal(o.card_tail,card.tail); assert.equal(o.state,'done'); assert.equal(o.revenue,5000)
  assert.equal(db.prepare('SELECT count(*) n FROM cards').get().n,0)
  // 报表/汇总仍然统计到这笔
  const ov=s.admin('overview',{from:day,to:day})
  assert.equal(ov.totals.count,1); assert.equal(ov.totals.sales,5000)
  assert.equal(ov.ledger.length,1); assert.equal(ov.ledger[0].tail,card.tail)
})

test('goods can be deleted only when disabled and without cards',async t=>{
  const {s}=fresh(t)
  const g=plan(s)
  // 已上架 → 先下架
  let r=s.admin('deleteGoods',{ids:[g.id]})
  assert.equal(r.deleted,0); assert.match(r.blocked[0].reason,/请先下架/)
  s.admin('issue',{id:g.id,count:1})
  s.admin('toggle',{type:'goods',id:g.id})   // 下架
  // 名下还有 CDK → 拦住
  r=s.admin('deleteGoods',{ids:[g.id]})
  assert.equal(r.deleted,0); assert.match(r.blocked[0].reason,/仍有 1 张 CDK/)
  // 删掉那张卡后可以删卡种
  const card=s.admin('overview',{}).cards[0]
  s.admin('deleteCards',{ids:[card.id]})
  r=s.admin('deleteGoods',{ids:[g.id]})
  assert.equal(r.deleted,1); assert.equal(r.blocked.length,0)
  assert.equal(s.admin('overview',{}).goods.length,0)
})
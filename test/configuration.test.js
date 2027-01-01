import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../store.js'

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'mayu-settings-')),path=join(dir,'fixture.sqlite')
  const key=randomBytes(32),db=openStore(path,key),sql=new DatabaseSync(path)
  t.after(()=>{sql.close();db.close();rmSync(dir,{recursive:true,force:true,maxRetries:3})})
  const send=(action,b)=>db.auditAs('admin',()=>db.adminRequest(action,b))
  const view=view=>send('overview',{view})
  return {db,sql,send,view,path,key}
}
function suppliers(t){
  const ctx=setup(t),{send,sql,view}=ctx
  for(const name of ['甲','乙','丙'])send('source',{kind:'grizzly',name,secret:'private-test-only'})
  sql.exec(`INSERT INTO projects(id,code,name,enabled) VALUES(1,'a','共同项目',1),(2,'b','下架项目',0);
    INSERT INTO project_links(pid,local,project,active) VALUES(1,'a',1,1),(2,'b',1,1),(3,'c',1,0),(1,'d',2,1);
    INSERT INTO links(pid,local,kind,listed) VALUES(1,'a','services',1),(2,'b','services',1),(3,'c','services',1),(1,'d','services',1);
    INSERT INTO goods(id,pid,name,price,fx,enabled,bind) VALUES(1,1,'固定',200,7.1,1,NULL),
      (2,NULL,'渠道绑定',250,7.3,1,'2:abc'),(3,NULL,'其他',250,7,1,'12:abc'),(4,1,'双重',200,7.1,1,'2');
    INSERT INTO orders(pid,provider,state,fx,revenue,spend) VALUES(1,'甲','done',7.1,230,120);
    INSERT INTO phone_orders(pid,state,fx) VALUES(1,'done',7.1);`)
  const plan=(ids,enabled=false)=>{
    const versions=Object.fromEntries(view('sources').sources.map(s=>[s.id,s.revision]))
    const data={ids,versions,enabled,type:'sources'}
    return {...data,...send('sourceImpact',data)}
  }
  return {...ctx,plan}
}

test('business readback, section versions, validation, ABA updates and restart persistence',t=>{
  const {send,view,db,path,key}=setup(t)
  const v=view('business').versions
  const a={section:'concurrency',auto_concurrency:2,tools_concurrency:3,revision:v.concurrency}
  for(const n of [null,0,'',true,1.4,21])assert.throws(()=>send('settings',{...a,tools_concurrency:n}),/整数范围/)
  assert.throws(()=>send('settings',{section:'basic',brand:'x'}),/新版/)
  const result=send('settings',a)
  assert.equal(result.business.effective.auto,2)
  assert.equal(result.business.effective.tools,3)
  assert.equal(result.revision,v.concurrency+1)
  assert.throws(()=>send('settings',a),/刷新/)
  send('exchangeRate',{fx:7.5,previous:7.2,revision:v.exchangeRate})
  send('exchangeRate',{fx:7.2,previous:7.5,revision:v.exchangeRate+1})
  assert.throws(()=>send('exchangeRate',{fx:8,previous:7.2,revision:v.exchangeRate}),/刷新/)
  assert.equal(view('business').fx,7.2)
  assert.equal(db.catalog().brand,view('business').brand)
  const reopened=openStore(path,key)
  try{assert.deepEqual(reopened.adminRequest('overview',{view:'business'}).versions,view('business').versions)}
  finally{reopened.close()}
})

test('sensitive input is write-only, blank retains it and explicit clear is audited',t=>{
  const {send,view,db}=setup(t)
  const b={section:'proxy',auto_proxy_type:'dynamic',auto_proxy:'http://private:placeholder@127.0.0.1:1',revision:1}
  const saved=send('settings',b)
  assert.equal(saved.business.effective.networkCount,1)
  const blank={...b,auto_proxy:'',revision:saved.revision}
  send('settings',blank)
  assert.equal(db.admin('overview',{}).auto_proxy,b.auto_proxy)
  assert.throws(()=>send('settings',{...blank,clearNetwork:'on',auto_proxy:b.auto_proxy}),/清空/)
  assert.equal(send('settings',{...blank,clearNetwork:'on'}).business.effective.networkCount,0)
  assert.throws(()=>send('settings',{...blank,revision:3,auto_proxy_enabled:'on'}),/空配置/)
  assert.doesNotMatch(JSON.stringify([saved,view('audit')]),/placeholder|127\.0\.0\.1|private/)
})

test('combined impact includes only the last active route and counts bound cards once',t=>{
  const {plan,send,view}=suppliers(t)
  assert.equal(plan([1]).projects.length,0)
  const batch=plan([1,2])
  assert.deepEqual(batch.projects.map(s=>s.name),['共同项目'])
  assert.deepEqual(batch.goods.map(s=>s.id),[1,2,4])
  assert.throws(()=>send('toggle',{id:1,type:'sources'}))
  assert.throws(()=>send('toggleMany',{...batch,review:undefined}),/重新查看/)
  assert.equal(send('toggleMany',batch).done,2)
  assert.throws(()=>send('toggleMany',batch),/刷新/)
  assert.deepEqual(view('sources').sources.map(s=>s.enabled),[0,0,1])
  assert.equal(send('toggleMany',plan([1,2,3],true)).done,2)
  assert.deepEqual(view('sources').sources.map(s=>s.enabled),[1,1,1])
})

test('pending-state changes and edited suppliers invalidate a preview with no partial write',t=>{
  const {sql,send,view,plan}=suppliers(t)
  const batch=plan([1,2])
  sql.exec("INSERT INTO phone_orders(pid,state) VALUES(2,'waiting')")
  assert.throws(()=>send('toggleMany',batch),/重新查看/)
  const next=plan([1,2])
  sql.exec('UPDATE project_links SET active=1 WHERE pid=3')
  assert.throws(()=>send('toggleMany',next),/重新查看/)
  const last=plan([1,2])
  send('source',{id:2,revision:1,name:'新名称',kind:'grizzly'})
  assert.throws(()=>send('toggleMany',last),/刷新/)
  assert.throws(()=>send('source',{id:2,revision:1,name:'过期',kind:'grizzly'}),/刷新/)
  assert(view('sources').sources.every(s=>s.enabled))
  assert.throws(()=>send('sourceImpact',{ids:[1,1],versions:{1:1},enabled:false}))
})

test('pending supplier work blocks key changes and leaves historic supplier names, FX and postings intact',t=>{
  const {sql,send,view}=suppliers(t)
  const edit={id:1,revision:1,name:'后续名称',kind:'grizzly'}
  for(const table of ['orders','phone_orders']){
    for(const state of ['buying','waiting','review','to_refund']){
      const id=sql.prepare('INSERT INTO '+table+'(pid,state) VALUES(1,?)').run(state).lastInsertRowid
      assert.throws(()=>send('source',{...edit,secret:'changed-value'}),/订单|手机号/)
      assert.equal(view('sources').sources[0].name,'甲')
      sql.prepare('DELETE FROM '+table+' WHERE id=?').run(id)
    }
  }
  send('source',edit)
  send('source',{...edit,name:'再次更名',revision:2})
  send('exchangeRate',{fx:8.1,previous:7.2,revision:1})
  assert.equal(send('phones',{})[0].provider,'甲')
  assert.deepEqual({...sql.prepare('SELECT provider,fx,revenue,spend FROM orders').get()},{provider:'甲',fx:7.1,revenue:230,spend:120})
  assert.equal(sql.prepare('SELECT fx FROM goods WHERE id=1').get().fx,7.1)
  assert.equal(view('sources').sources[0].name,'再次更名')
  assert.doesNotMatch(JSON.stringify(view('audit')),/private-test|changed-value/)
})

test('strategy and tool billing changes are versioned, reflected and attributed',t=>{
  const {send,view,db}=setup(t)
  const b={revision:1,strategy:'priority'}
  send('strategy',b)
  assert.equal(view('sources').strategy,'priority')
  assert.throws(()=>send('strategy',b),/刷新/)
  const item={enabled:false,cdk:true,price:'3.01',revision:1}
  assert.throws(()=>send('toolsSettings',{...item,price:'3.006'}))
  send('toolsSettings',item)
  assert.equal(db.catalog().tools.cdk,true)
  assert.equal(view('tools').tools_price,301)
  assert.throws(()=>send('toolsSettings',item),/刷新/)
  assert.deepEqual(view('audit').events.map(r=>[r.category,r.actor]),[['tools','admin'],['strategy','admin']])
})

test('supplier inventory and secrets never appear in HTTP views or logs, and omission retains inventory',t=>{
  const {send,view,db}=setup(t)
  const fields={kind:'haha',name:'库存测试',url:'https://example.com/api',priority:80}
  const base={cost:'0.1',threshold:0,costs:{}}
  send('source',{...fields,secret:JSON.stringify({...base,key:'private-placeholder',cdks:['private-stock']})})
  const before=view('sources').sources[0]
  assert.equal(before.haha.count,1)
  send('source',{...fields,id:before.id,revision:before.revision,name:'新名称',secret:JSON.stringify(base)})
  assert.deepEqual(db.admin('overview',{}).sources[0].haha.cdks,['private-stock'])
  for(const page of ['sources','audit','business','tools','home','orders',undefined])
    assert.doesNotMatch(JSON.stringify(view(page)),/private-placeholder|private-stock/)
  const current=view('sources').sources[0]
  send('source',{...fields,id:current.id,revision:current.revision,secret:JSON.stringify({...base,cdks:[]})})
  assert.equal(view('sources').sources[0].haha.count,0)
})

test('bulk changes are atomic when a later row fails',t=>{
  const {plan,send,view,sql}=suppliers(t)
  const expected=view('audit').events
  const batch=plan([1,2])
  sql.exec("CREATE TRIGGER block_second BEFORE UPDATE OF enabled ON sources WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'test constraint'); END")
  assert.throws(()=>send('toggleMany',batch),/test constraint/)
  assert(view('sources').sources.every(s=>s.enabled===1&&s.revision===1))
  assert.deepEqual(view('audit').events,expected)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {allowed} from '../updates.js'

const secret=()=>randomBytes(20).toString('hex')
async function setup(t){
  const db=openStore(':memory:',randomBytes(32)),main=secret()
  const server=createApp(db,main,false)
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>{server.close();db.close()})
  const base='http://127.0.0.1:'+server.address().port+'/api/'
  const call=(cookie,action,data={})=>fetch(base+action,{method:'POST',headers:{'Content-Type':'application/json',cookie},body:JSON.stringify(data)})
  const login=async(username,password)=>{
    const r=await call('','login',{username,password})
    assert.equal(r.status,200)
    return r.headers.get('set-cookie').split(';')[0]
  }
  const admin=await login(undefined,main)
  const request=(cookie,action,data)=>call(cookie,'admin/'+action,data)
  const ok=async(...args)=>{
    const r=await request(...args)
    assert.equal(r.status,200,args[1])
    return r.json()
  }
  const list=async()=>(await ok(admin,'overview',{view:'members'})).members
  const create=async(role,name='member_a')=>{
    const temporary=secret()
    await ok(admin,'member',{operation:'create',name,role,temporary})
    const first=await login(name,temporary)
    assert.deepEqual((await ok(first,'identity')).allowed,['profile'])
    assert.equal((await request(first,'overview',{view:'settings'})).status,403)
    const next=secret()
    await ok(first,'password',{current:temporary,next,confirm:next})
    assert.equal((await request(first,'identity')).status,401)
    const cookie=await login(name,next)
    for(const action of ['overview','backupPolicy','backupCreate','backupVerify'])
      assert.equal((await request(cookie,action,{view:'maintenance'})).status,403)
    for(const action of ['overview','source','sourceImpact','toggleMany','toolsSettings','exchangeRate','strategy'])
      assert.equal((await request(cookie,action,{view:'sources',type:'sources'})).status,403)
    return {cookie,password:next}
  }
  return {admin,main,call,ok,login,request,list,create,db}
}

test('ops publishes presentation only, attribution comes from the authenticated session',async t=>{
  const {admin,ok,request,list,create}=await setup(t)
  const {cookie,password}=await create('operations')
  const v=await ok(cookie,'overview',{view:'settings'})
  assert.deepEqual(Object.keys(v).sort(),['brand','site','sources'])
  const changed=await ok(cookie,'saveSite',{revision:v.site.revision,values:{...v.site.values,title:'站点测试'},actor:'admin'})
  assert.equal(changed.values.title,'站点测试')
  for(const action of ['settings','member','exchangeRate','entrance','version','update','expense','siteConfig'])
    assert.equal((await request(cookie,action)).status,403)
  assert.equal((await request(cookie,'overview')).status,403)
  const events=(await ok(admin,'overview',{view:'audit'})).events
  assert.deepEqual(events.map(r=>[r.actor,r.category]),[
    ['member_a','site'],['member_a','memberLogin'],['member_a','memberPassword'],
    ['member_a','memberLogin'],['admin','memberAdded'],['admin','login']])
  const data=JSON.stringify([events,await list()])
  assert.ok(!data.includes(password))
  assert.doesNotMatch(data,/salt|hash|站点测试/)
  assert.equal((await list())[0].active,1)
})

for(const [role,page] of [['finance','finance'],['support','support'],['viewer','audit']]){
  test(role+' receives only its assigned read view and own profile',async t=>{
    const {admin,create,request,ok}=await setup(t)
    const {cookie}=await create(role)
    const date=new Date(Date.now()+8*3600000).toISOString().slice(0,10)
    await ok(admin,'expense',{amount:1,note:'private note',day:date})
    const allowed=(await ok(cookie,'identity')).allowed
    assert.deepEqual(allowed,[page,'profile'])
    const data=await ok(cookie,'overview',{view:page})
    assert.doesNotMatch(JSON.stringify(data),/private note|auto_proxy|passwordHash|slug|proxyNodes|secret|staff_sessions/)
    assert.deepEqual(data.sources,[])
    if(role==='finance')assert.equal(data.expenses[0].amount,100)
    if(role==='support')assert.deepEqual(data.counts,{})
    if(role==='viewer'){
      const event=category=>data.events.find(r=>r.category===category)
      assert.equal(event('memberLogin').actor,'member_a')
      assert.equal(event('expense').actor,'admin')
    }
    const lines=await request(cookie,'financeLines')
    assert.equal(lines.status,role==='finance'?200:403)
    if(role==='finance')assert.doesNotMatch(await lines.text(),/private note/)
    for(const action of ['reviewDetail','reviewRecord','resourceStatus'])
      assert.equal((await request(cookie,action)).status,403)
    for(const view of ['members','settings','business','orders','home','finance','audit','support'].filter(v=>v!==page))
      assert.equal((await request(cookie,'overview',{view})).status,403)
    for(const action of ['saveSite','member','expense','check'])
      assert.equal((await request(cookie,action)).status,403)
    assert.equal((await ok(cookie,'overview',{view:'profile'})).brand,'码屿')
  })
}

test('changes revoke sessions, stale forms cannot change roles and reset requires a new password',async t=>{
  const {admin,create,ok,list,login,request,call}=await setup(t)
  const {cookie,password}=await create('support')
  const initial=(await list())[0]
  const change=async(operation,extra={})=>{
    const {id,revision}= (await list())[0]
    return ok(admin,'member',{operation,id,revision,...extra})
  }
  await change('role',{role:'viewer'})
  assert.equal((await request(cookie,'identity')).status,401)
  assert.equal((await request(admin,'member',{...initial,operation:'role',role:'finance'})).status,400)
  const second=await login(initial.name,password)
  assert.equal((await ok(second,'identity')).role,'viewer')
  await change('disable')
  assert.equal((await request(second,'identity')).status,401)
  assert.equal((await call('','login',{username:initial.name,password})).status,401)
  await change('enable')
  assert.equal((await request(second,'identity')).status,401)
  const temporary=secret()
  await change('reset',{temporary})
  const third=await login(initial.name,temporary)
  assert.equal((await ok(third,'identity')).changeRequired,true)
  await change('revoke')
  assert.equal((await request(third,'identity')).status,401)
  assert.equal((await list())[0].active,0)
  assert.equal((await ok(admin,'identity')).role,'owner')
})

test('reserved name, unknown roles, incomplete passwords, and unauthenticated requests are rejected',async t=>{
  const {admin,request,list}=await setup(t)
  for(const patch of [{name:'Admin'},{role:'owner'},{temporary:'short'},{operation:'rotate'}])
    assert.equal((await request(admin,'member',{operation:'create',role:'support',name:'test_user',temporary:secret(),...patch})).status,400)
  assert.deepEqual(await list(),[])
  for(const action of ['identity','member'])assert.equal((await request('',action)).status,401)
  for(const path of ['team.js','public/team.js'])assert.ok(allowed(path))
})
test('explicit logout is attributed and changing the management address revokes old sessions',async t=>{
  const {admin,create,ok,request,call,login}=await setup(t)
  const {cookie,password}=await create('viewer')
  assert.equal((await call(cookie,'logout')).status,200)
  assert.equal((await request(cookie,'identity')).status,401)
  const recent=(await ok(admin,'overview',{view:'audit'})).events[0]
  assert.equal(recent.category,'logout')
  assert.equal(recent.actor,'member_a')
  const later=await login('member_a',password)
  const moved=await request(admin,'entrance',{slug:'new-entrance'})
  const fresh=moved.headers.get('set-cookie').split(';')[0]
  assert.equal((await request(later,'identity')).status,401)
  assert.equal((await request(admin,'identity')).status,401)
  assert.equal((await ok(fresh,'identity')).role,'owner')
  await ok(fresh,'entrance',{slug:'admin'})
  assert.equal((await request(later,'identity')).status,401)
})

test('changing the owner password ends delegated sessions',async t=>{
  const {admin,create,ok,request,main}=await setup(t)
  const {cookie}=await create('finance')
  const next=secret()
  await ok(admin,'password',{current:main,next,confirm:next})
  assert.equal((await request(cookie,'identity')).status,401)
  assert.equal((await request(admin,'identity')).status,401)
})

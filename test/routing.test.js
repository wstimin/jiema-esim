import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {openStore} from '../store.js'
import {fakeVendor} from './vendor.mjs'

const card={uses:3,price:15,cap:0.35,currency:'USD',name:'三次卡',count:1,validity:'forever',manual:true,allServices:true,allCountries:true}
function fixture(t){
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const log=[]
  const store=openStore(':memory:',randomBytes(32),p=>{
    const id=p.id,service=id===1?'mail':'inbox',country=id===1?'12':'98'
    const cost=id===1?290000:200000
    const mock=fakeVendor()
    return {
      directory:async()=>({services:[{code:service,name:'邮箱'},{code:'z',name:'其他'+id}],countries:[{code:country,name:'美国'}]}),
      prices:async s=>[service,'z'].filter(x=>!s||s===x).map(x=>({service:x,country,stock:5,cost})),
      buy:async b=>{log.push([id,'buy',b.service,b.country]);return {...await mock.buy(b),cost}},
      poll:async ref=>{log.push([id,'poll']);return mock.poll(ref)},
      cancel:async ref=>{log.push([id,'cancel']);return mock.cancel(ref)}
    }
  })
  t.after(()=>store.close())
  const admin=(action,b={})=>store.admin(action,b)
  const add=async id=>{
    admin('source',{kind:'grizzly',name:'通道'+id,secret:'test',priority:id})
    await admin('directory',{id})
  }
  return {admin,log,add,advance:ms=>now+=ms,redeem:b=>store.redeem(b)}
}

function publish(admin,name='邮箱',regions=[]){
  return admin('project',{name,category:'数字服务',enabled:true,regions,links:[{pid:1,local:'mail',active:true},{pid:2,local:'inbox',active:true}]})
}

test('independent card handles future suppliers, distinct codes, strategy and pinned returns',async t=>{
  const {admin,log,add,advance,redeem}=fixture(t)
  const [code]=admin('createCards',card).codes
  assert.equal(admin('overview').goods[0].pid,null)
  assert.equal((await redeem({code,inspect:true})).canUse,false)
  await add(1);await add(2)
  assert.deepEqual((await redeem({code,inspect:true})).services,[])
  publish(admin)
  const view=await redeem({code,inspect:true,service:'mail'})
  assert.equal(view.services.length,1)
  assert.equal(view.services[0].category,'数字服务')
  assert.equal(view.countries.length,1)
  assert.equal(view.countries[0].stock,10)
  assert(!JSON.stringify(view).includes('通道2'))
  const claim=revision=>redeem({code,claim:true,revision,service:'mail',country:'12'})
  await claim(0)
  assert.deepEqual(log[0],[2,'buy','inbox','98'])
  admin('strategy',{strategy:'priority'})
  admin('toggle',{type:'sources',id:2})
  assert.throws(()=>admin('source',{id:2,name:'通道2',kind:'grizzly',secret:'another'}))
  advance(4000)
  await redeem({code,revision:1,cancel:true})
  assert.deepEqual(log.slice(1),[[2,'poll'],[2,'cancel']])
  admin('toggle',{type:'sources',id:2})
  await claim(1)
  assert.deepEqual(log.at(-1),[1,'buy','mail','12'])
  admin('toggle',{type:'sources',id:1})
  advance(12000)
  assert.equal((await redeem({code})).used,1)
  assert.deepEqual(log.at(-1),[1,'poll'])
  await claim(2)
  assert.equal(log.at(-1)[0],2)
  advance(12000);await redeem({code})
  const report=admin('overview')
  assert.deepEqual(report.ledger.map(x=>x.provider),['通道2','通道1','通道2'])
  assert.equal(report.breakdown.length,2)
  assert.equal(report.totals.sales,1000)
  assert.equal(admin('overview',{q:'通道2',state:'done'}).orderCount,1)
})

test('dedicated card never escapes its project, country or cap even with priority',async t=>{
  const {admin,log,add,redeem}=fixture(t)
  await add(1);await add(2)
  publish(admin)
  // 通道 1 自己的手动价格上限 0.25 美元：通道 1 的 0.29 超上限被排除，只剩通道 2 的 0.20
  admin('source',{id:1,name:'通道1',kind:'grizzly',priority:1,price_manual_max:'0.25'})
  const [code]=admin('createCards',{...card,services:['mail'],countries:['12'],allServices:false,allCountries:false}).codes
  admin('strategy',{strategy:'priority'})
  const claim=(service,country)=>redeem({code,claim:true,revision:0,service,country})
  await assert.rejects(claim('z','12'))
  await assert.rejects(claim('mail','98'))
  const region=admin('units').find(x=>x.kind==='countries')
  admin('unit',{action:'toggle',id:region.id})
  await assert.rejects(claim('mail','12'))
  admin('unit',{action:'toggle',id:region.id})
  const project=admin('units').find(x=>x.code==='mail')
  admin('publish',{id:project.id,version:project.version})
  await assert.rejects(claim('mail','12'))
  admin('publish',{id:project.id,version:project.version+1})
  await Promise.all([claim('mail','12'),claim('mail','12')])
  assert.deepEqual(log,[[2,'buy','inbox','98']])
})

test('manual project associations survive resync, same code with different names stays separate',async t=>{
  const {admin,add}=fixture(t)
  await add(1);await add(2)
  const items=admin('library',{q:'其他'})
  assert.equal(items.total,2)
  assert.equal(admin('units').filter(x=>x.kind==='services').length,0)
  const links=items.rows.map(({pid,local})=>({pid,local,active:true}))
  const {id}=admin('project',{name:'合并名称',enabled:true,regions:['12'],links})
  assert.throws(()=>admin('project',{name:'重复关联',enabled:true,regions:[],links}))
  assert.throws(()=>admin('project',{name:'未同步',enabled:true,regions:[],links:[{pid:3,local:'z',active:true}]}))
  await admin('directory',{id:2,force:true})
  const merged=admin('units').find(x=>x.kind==='services'&&x.id===id)
  assert.equal(merged.name,'合并名称')
  assert.equal(merged.links.length,2)
  assert.equal((await admin('quotes',{service:merged.code})).length,2)
  admin('project',{...merged,enabled:true,links:[{...links[0],active:false},links[1]]})
  assert.equal((await admin('quotes',{service:merged.code})).length,1)
  assert.throws(()=>admin('project',{...merged,enabled:true,links}))
  assert.equal(admin('library',{state:'on',pid:1}).total,1)
  assert.equal(admin('library',{state:'off',pid:2}).total,1)
})

test('card generation is atomic, search and pagination extend past 200 records',t=>{
  const {admin}=fixture(t)
  assert.throws(()=>admin('createCards',{...card,count:101}))
  assert.equal(admin('overview').goods.length,0)
  const [first]=admin('createCards',card).codes
  for(let i=0;i<2;i++)admin('issue',{id:1,count:100})
  assert.equal(admin('overview',{size:100,page:3}).cards[0].id,1)
  assert.equal(admin('overview',{size:50,page:1}).cards.length,50)
  assert.equal(admin('overview',{q:first.slice(-6)}).cards.at(-1).id,1)
  assert.equal(admin('overview',{state:'fresh'}).cardCount,201)
  assert.equal(admin('overview',{state:'done'}).cardCount,0)
})

test('resync and new suppliers cannot publish a project, restrictions intersect and stale claims fail',async t=>{
  const s=openStore(':memory:',randomBytes(32),fakeVendor)
  t.after(()=>s.close())
  const add=async name=>{
    const {id}=s.admin('source',{kind:'grizzly',secret:'fixture',name})
    await s.admin('directory',{id})
  }
  await add('通道一')
  const [code]=s.admin('createCards',{...card,allCountries:false,countries:['12','16']}).codes
  const inspect=()=>s.redeem({code,inspect:true,service:'chat'})
  const claim=country=>s.redeem({code,claim:true,country,service:'chat',revision:0})
  const project={name:'对话',category:'工具',enabled:false,regions:['16','36'],links:[{pid:1,local:'chat',active:true}]}
  const {id}=s.admin('project',project)
  assert.deepEqual((await inspect()).services,[])
  await assert.rejects(claim('16'))
  s.admin('publish',{id,version:1})
  const view=await inspect()
  assert.equal(view.services.length,1)
  assert.deepEqual(view.countries.map(x=>x.code),['16'])
  await assert.rejects(claim('36'))
  await assert.rejects(claim('12'))
  await add('通道二')
  await s.admin('directory',{id:1,force:true})
  assert.deepEqual((await inspect()).services,view.services)
  assert.equal(s.admin('library',{state:'off'}).total,5)
  s.admin('publish',{id,version:2})
  await assert.rejects(claim('16'))
  assert.deepEqual((await inspect()).services,[])
  assert.equal(s.admin('overview',{}).orderCount,0)
  assert.throws(()=>s.admin('project',{...project,name:'图标测试',links:[],icon:'invalid'}))
})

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

test('independent card handles future suppliers, distinct codes, strategy and pinned returns',async t=>{
  const {admin,log,add,advance,redeem}=fixture(t)
  const [code]=admin('createCards',card).codes
  assert.equal(admin('overview').goods[0].pid,null)
  assert.equal((await redeem({code,inspect:true})).canUse,false)
  await add(1);await add(2)
  const view=await redeem({code,inspect:true,service:'mail'})
  assert.equal(view.services.length,3)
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
  const [code]=admin('createCards',{...card,cap:0.25,services:['mail'],countries:['12'],allServices:false,allCountries:false}).codes
  admin('strategy',{strategy:'priority'})
  const claim=(service,country)=>redeem({code,claim:true,revision:0,service,country})
  await assert.rejects(claim('z','12'))
  await assert.rejects(claim('mail','98'))
  const region=admin('units').find(x=>x.kind==='countries')
  admin('unit',{action:'toggle',id:region.id})
  await assert.rejects(claim('mail','12'))
  admin('unit',{action:'toggle',id:region.id})
  const project=admin('units').find(x=>x.code==='mail')
  admin('unit',{action:'toggle',id:project.id})
  await assert.rejects(claim('mail','12'))
  admin('unit',{action:'toggle',id:project.id})
  await Promise.all([claim('mail','12'),claim('mail','12')])
  assert.deepEqual(log,[[2,'buy','inbox','98']])
})

test('manual project associations survive resync, same code with different names stays separate',async t=>{
  const {admin,add}=fixture(t)
  await add(1);await add(2)
  const [a,b]=['其他1','其他2'].map(name=>admin('units').find(x=>x.name===name))
  assert.notEqual(a.code,b.code)
  const country=admin('units').find(x=>x.kind==='countries')
  const params={action:'move',id:b.id,pid:2,local:'z'}
  assert.throws(()=>admin('unit',{...params,target:country.id}))
  admin('unit',{...params,target:a.id})
  admin('unit',{action:'rename',id:a.id,name:'合并名称'})
  await admin('directory',{id:2,force:true})
  const merged=admin('units').find(x=>x.id===a.id)
  assert.equal(merged.name,'合并名称')
  assert.equal(merged.links.length,2)
  assert.equal((await admin('quotes',{service:a.code})).length,2)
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

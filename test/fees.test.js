import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
import {allowed} from '../updates.js'
import {cardTerms,priceRow,toolTerms} from '../public/fees.js'

test('whole card prices in cents, approximate amounts, sub-cent and missing values',()=>{
  const g={mode:'manual',uses:3,price:1000,validity:'first',days:30}
  assert.deepEqual(cardTerms(g),{price:'¥10.00',terms:'手动 · 3 次 / 张 · 首次取号起 30 天',average:'约 ¥3.33 / 次'})
  assert.match(cardTerms({...g,mode:'auto'}).terms,/首次扣次起 30 天/)
  assert.match(cardTerms({...g,validity:'issue'}).terms,/发卡起 30 天/)
  assert.equal(cardTerms({...g,uses:8}).average,'均价 ¥1.25 / 次')
  assert.equal(cardTerms({...g,uses:2,price:1}).average,'约 ¥0.01 / 次')
  assert.equal(cardTerms({...g,price:1}).average,'均价低于 ¥0.01 / 次')
  assert.equal(cardTerms({...g,price:0}).price,'¥0.00')
  assert.equal(cardTerms({...g,uses:1}).average,'')
  for(const price of [undefined,null,-1,NaN,Infinity,1.5,'5']){
    const row=cardTerms({...g,price})
    assert.equal(row.price,'待核对')
    assert.equal(row.average,'')
  }
  assert.match(cardTerms({...g,uses:0,days:0}).terms,/次数待核对 · 有效期待核对/)
  assert.doesNotMatch(priceRow({price:23,region:'10 次'}),/NaN|undefined|长期有效|10 次/)
})

test('legacy regions render separately, with no markup or unsynced stock',()=>{
  const item={name:'<img src=x>',mode:'manual',legacy:1,region:'<x>',price:10,uses:1,validity:'forever',stock:0}
  assert.match(priceRow(item),/&lt;img src=x&gt;.*\s+.*&lt;x&gt; · 1 次 \/ 张 · 长期有效/)
  assert.doesNotMatch(priceRow(item),/<img|<x>|参考库存/)
  assert.match(priceRow({...item,synced:1000}),/参考库存 0/)
  assert.doesNotMatch(priceRow({...item,legacy:0}),/&lt;x&gt;/)
})

test('tool charges use published switches only, never a default issue price',()=>{
  assert.match(toolTerms({enabled:false,cdk:false}),/未开放/)
  assert.match(toolTerms({enabled:true,cdk:false}),/目前免费/)
  assert.match(toolTerms({enabled:true,cdk:true,price:999}),/扣 1 次，失败不扣/)
  assert.doesNotMatch(toolTerms({enabled:true,cdk:true,price:999}),/999|¥/)
  for(const unknown of [undefined,{}, {enabled:true,cdk:0}])assert.match(toolTerms(unknown),/待核对/)
})

test('web catalog projects only public card terms, existing catalog stays unchanged',async t=>{
  const db=openStore(':memory:',randomBytes(32))
  const server=createApp(db,randomBytes(16).toString('hex'),false)
  t.after(()=>{server.close();db.close()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  const empty=await fetch(base+'/api/catalog')
  assert.deepEqual((await empty.json()).products,[])
  db.admin('plan',{name:'示例',uses:7,mode:'manual',price:17.95,allServices:true,allCountries:true,validity:'issue',days:14})
  const response=await fetch(base+'/api/catalog',{headers:{'if-none-match':empty.headers.get('etag')}})
  assert.equal(response.status,200)
  const {products}=await response.json()
  const old=db.catalog().products[0]
  assert.deepEqual(Object.keys(old).sort(),['id','name','price','region','stock','synced'])
  assert.deepEqual(products,[{...old,price:1795,legacy:0,uses:7,mode:'manual',validity:'issue',days:14}])
  for(const file of ['fees.html','fees-page.js','fees.js','fees.css']){
    assert.ok(allowed('public/'+file))
    const resp=await fetch(base+'/'+file)
    assert.equal(resp.status,200)
    if(file==='fees.html')assert.doesNotMatch(await resp.text(),/<form|<input|id="buy"/)
  }
})

import {createRequire} from 'node:module'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync} from 'node:fs'
import assert from 'node:assert/strict'
import {openStore} from '../store.js'
import {createApp} from '../server.js'
const {chromium}=createRequire(import.meta.url)('playwright')
const store=openStore(':memory:',randomBytes(32))
const pw=randomBytes(20).toString('hex')
let available='1.2.0'
const app=createApp(store,pw,false,{
  check:async()=>({version:available,sha:'a'.repeat(64)}),
  prepare:async(_root,_target,report)=>{
    report(42,'正在校验 SHA-256')
    await new Promise(r=>setTimeout(r,1200))
    throw Error('Test interruption')
  },
  activate:()=>{}
})
app.listen(0,'127.0.0.1')
await once(app,'listening')
mkdirSync('preview',{recursive:true})
let browser
try{
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge',headless:true})
  const page=await browser.newPage({viewport:{width:1440,height:960}})
  page.setDefaultTimeout(4500)
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  const url='http://127.0.0.1:'+app.address().port
  const snap=async name=>{
    await page.screenshot({path:'preview/'+name+'.png',fullPage:true})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name)
  }
  await page.goto(url)
  await snap('desktop')
  await page.click('#many')
  assert.equal(await page.locator('#code').getAttribute('rows'),'4')
  await page.click('#price')
  await page.click('#close')
  await page.goto(url+'/admin')
  await page.fill('[name=password]',pw)
  await page.click('#auth button')
  await page.waitForSelector('.stats')
  await snap('admin')
  await page.click('a[href="#settings"]')
  await page.fill('[name=slug]','sample-console')
  await page.click('#entrance .primary')
  await page.waitForURL(url+'/sample-console#settings')
  await page.waitForSelector('#entrance')
  await snap('entrance')
  assert.equal((await page.request.get(url+'/admin')).status(),404)
  await page.click('a[href="#updates"]')
  await page.waitForSelector('#installUpdate:visible')
  await snap('updates')
  await page.click('#installUpdate')
  await page.getByText('正在校验 SHA-256',{exact:true}).waitFor()
  await snap('progress')
  await page.click('#dismiss')
  await page.click('#out')
  await page.waitForSelector('#auth input')
  assert.equal(page.url(),url+'/sample-console')
  await page.fill('[name=password]',pw)
  await page.click('#auth button')
  await page.waitForSelector('.stats')
  await page.click('a[href="#sources"]')
  await page.fill('[name=secret]','fake-secret')
  await page.click('#source .primary')
  await page.waitForSelector('[data-action=edit]')
  await page.locator('#toast').waitFor({state:'hidden'}); await snap('providers')
  await page.click('a[href="#goods"]')
  for(const [name,value] of Object.entries({service:'test',name:'测试服务',region:'美国',country:'12',cap:'0.4'}))await page.fill('[name='+name+']',value)
  assert.equal(await page.inputValue('[name=price]'),'4.32')
  await snap('pricing')
  await page.click('#goods .primary')
  await page.waitForSelector('[data-action=sync]')
  await page.click('a[href="#cards"]')
  await page.selectOption('#issue select','1')
  await page.click('#issue .primary')
  await page.waitForSelector('#codes')
  const code=await page.inputValue('#codes')
  await page.click('#close')
  await page.setViewportSize({width:390,height:844})
  await page.locator('#toast').waitFor({state:'hidden'}); await snap('mobile-admin')
  await page.goto(url)
  await snap('mobile')
  for(const width of [320,360,768,1024]){
    await page.setViewportSize({width,height:800})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'width '+width)
  }
  await page.setViewportSize({width:390,height:844})
  await page.fill('#code',code)
  await page.click('#go')
  await page.waitForSelector('.value')
  await page.waitForSelector('[data-k=sms]',{timeout:23000})
  await snap('received')
  assert.deepEqual(errors,[])
  console.log('UI smoke passed')
}finally{await browser?.close();app.close();store.close()}

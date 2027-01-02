import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {createApp} from '../server.js'
import {openStore} from '../store.js'
import {Problem} from '../providers.js'
import {allowed} from '../updates.js'
import {recordMarkup,accountNotice,problemTitle,receiptProgress} from '../public/manual-info.js'

const started=Date.UTC(2026,0,1,22,35,48)
const sensitive={phone:'PRIVATE_PHONE',sms:'PRIVATE_SMS',project:'PRIVATE_PROJECT',region:'PRIVATE_REGION',note:'PRIVATE_NOTE'}
test('manual receipts only show numeric reference, Beijing time and known billing status',()=>{
  const output=recordMarkup([{...sensitive,id:43,state:'done',started},{id:'<img>',state:'PRIVATE_UNKNOWN',started:'bad'}])
  assert.match(output,/订单 #43/)
  assert.match(output,/2026.01.02 06:35/)
  assert.match(output,/已扣 1 次/)
  assert.match(output,/待核对/)
  assert.doesNotMatch(output,/PRIVATE|<img|:48/)
  assert.equal(recordMarkup([]),'')
  assert.equal(recordMarkup(Array(35).fill(null)).match(/<li>/g).length,20)
})

test('manual billing distinguishes frozen, charged, refunded and non-billable orders',()=>{
  for(const [state,title] of Object.entries({review:'冻结待核对',waiting:'冻结 1 次',done:'已扣 1 次',cost:'未扣次',declined:'未扣次',refunded:'冻结已释放',to_refund:'旧单待退号'})){
    assert.ok(recordMarkup([{id:1,state,started}]).includes(title))
  }
  assert.equal(accountNotice({state:'fresh',history:[{state:'declined'}]})[0],'本次未扣次')
  assert.match(accountNotice({state:'review'})[1],/冻结 1 次/)
  assert.match(accountNotice({state:'refunded'})[1],/现金退款需另行核对/)
  assert.equal(accountNotice({state:'fresh',history:[]}),null)
  assert.match(accountNotice({state:'expired'})[1],/不会撤销/)
  assert.match(accountNotice({state:'waiting',switchAt:1})[1],/仍可能扣次/)
})

test('uncertain response never reasserts an earlier billing result',()=>{
  for(const status of [400,429,503,502,undefined]){
    const problem=problemTitle(status)
    const [title,note]=accountNotice({name:'PRIVATE',state:'refunded',problem})
    assert.equal(title,problem)
    assert.match(note,/上次读取/)
    assert.doesNotMatch(note,/PRIVATE|已释放|未扣次/)
    assert.match(accountNotice({problem})[1],/无法判断/)
  }
})

test('web response filters historical detail and upstream error text at the server boundary',async t=>{
  const db=openStore(':memory:',randomBytes(32))
  const history=Array.from({length:24},(_,i)=>({id:100-i,state:i===1?'PRIVATE_BAD':'done',started,...sensitive}))
  const response={id:655,tail:'AB1234',state:'expired',project:'PRIVATE',region:'PRIVATE',note:'PRIVATE',warning:'PRIVATE',custom:true,history}
  let bad=false
  const server=createApp({...db,redeem:async()=>{
    if(bad)throw new Problem('PRIVATE_ERROR')
    return response
  }},randomBytes(16).toString('hex'),false)
  t.after(()=>{server.close();db.close()})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  const request=()=>fetch(base+'/api/redeem',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
  const result=await request()
  assert.equal(result.status,200)
  assert.equal(result.headers.get('cache-control'),'no-store')
  const data=await result.json()
  assert.equal(data.history.length,20)
  assert.equal(data.tail,'1234')
  assert.deepEqual(data.history[0],{id:100,state:'done',started:started-48000})
  assert.equal(data.history[1].state,'unknown')
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE|AB1234/)
  assert.equal('id' in data,false)
  assert.equal(response.history[0].note,'PRIVATE_NOTE')
  assert.equal(response.history.length,24)
  bad=true
  const error=await request()
  assert.equal(error.status,400)
  assert.doesNotMatch(await error.text(),/PRIVATE/)
  for(const file of ['manual.css','manual-info.js']){
    assert.ok(allowed('public/'+file))
    assert.equal((await fetch(base+'/'+file)).status,200)
  }
})

const sample=(state,patch={})=>({
  name:'PRIVATE_NAME',serverTime:started,state,...sensitive,
  history:[{id:43,state,started,...sensitive}],...patch
})
test('manual progress renders only the selected, corroborated order',()=>{
  const before=receiptProgress()
  assert.equal(before.label,'未验证')
  assert.equal(before.ref,'')
  for(const [state,index] of [['fresh',1],['buying',2],['waiting',3]]){
    const data=receiptProgress(sample(state,{canUse:true}))
    assert.equal(data.steps.findIndex(s=>s.state==='current'),index)
    assert.equal(data.steps.filter(s=>s.state==='done').length,index)
    assert.doesNotMatch(JSON.stringify(data),/PRIVATE|123456/)
  }
  assert.equal(receiptProgress(sample('waiting',{switchAt:1})).label,'换号待确认')
  const finished=receiptProgress(sample('done'))
  assert.equal(finished.ref,'订单 #43')
  assert.ok(finished.steps.every(s=>s.state==='done'))
  assert.equal(receiptProgress(sample('expired',{history:[{id:43,state:'done'}]})).label,'已到期')
  const next=receiptProgress(sample('fresh',{canUse:true,history:[{id:43,state:'done'}]}))
  assert.equal(next.ref,'')
  assert.equal(next.label,'待选择')
})
test('failure, review, stale and missing data never assert that this order completed',()=>{
  for(const data of [sample('refunded'),sample('closed'),sample('review'),sample('declined'),
    sample('done',{history:[]}),sample('done',{history:[{state:'closed'}]}),
    sample('unknown'),sample('done',{problem:'PRIVATE'}),sample('done',{serverTime:null}),
    sample('waiting',{pendingText:'PRIVATE'})]){
    const display=receiptProgress(data)
    assert.doesNotMatch(JSON.stringify(display),/已完成|已收到短信|已扣 1 次|PRIVATE/)
  }
  assert.match(receiptProgress(sample('refunded')).steps[4].note,/现金退款需另行核对/)
  assert.match(receiptProgress(sample('done',{problem:'offline'})).label,/上次读取/)
})

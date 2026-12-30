import {Problem,Declined} from './providers.js'
import {chinaDay,limitUSD} from './market.js'

const day=86400000
const POLL_MS=3000
const frozen=state=>['buying','waiting','review'].includes(state)
const deadline=r=>{
  if(!r.plan||r.plan.validity==='forever')return null
  const start=r.plan.validity==='issue'?r.created:r.firstAt
  return start==null?null:start+r.plan.days*day
}
export function openOrders({db,one,all,run,source,settings,listings,registry,encrypt,decrypt,check}){
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const x=fn();db.exec('COMMIT');return x}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  function find(hash){
    const row=one(`SELECT c.*,g.name,g.region,g.service,g.country,g.pid,g.plan,g.cap,g.fx,CASE WHEN g.plan IS NULL THEN p.enabled ELSE EXISTS(SELECT 1 FROM sources WHERE enabled=1 AND kind!='demo') END enabled,p.kind,p.name provider
      FROM cards c JOIN goods g ON g.id=c.gid LEFT JOIN sources p ON p.id=g.pid WHERE c.hash=?`,hash)
    check(row&&row.state!=='void','兑换码无效或已停用')
    row.plan=JSON.parse(row.plan)
    row.total=row.plan?.uses||1
    row.until=deadline(row)
    return row
  }
  const last=cid=>one('SELECT * FROM orders WHERE cid=? ORDER BY id DESC LIMIT 1',cid)
  function settle(row,result){
    return transaction(()=>{
      const order=last(row.id)
      if(!order||!frozen(order.state)||order.id!==row.orderId)return
      const {state,sms,note}=result
      const done=state==='done'
      check(!done||sms,'短信内容为空')
      const t=Date.now()
      // Split integer cents cumulatively; even non-divisible card sales reconcile exactly.
      const portion=i=>Math.round(row.sale*i/row.total)
      const revenue=done?portion(row.used+1)-portion(row.used):null
      const spend=done?Math.round(order.cost*order.fx/10000):null
      run('UPDATE orders SET state=?,note=?,finished=?,day=?,revenue=?,spend=? WHERE id=?',
        state,note||null,t,done?chinaDay(t):null,revenue,spend,order.id)
      run(`UPDATE cards SET state=?,used=used+?,note=?,sms=?,phone=CASE WHEN ? THEN phone ELSE NULL END
        WHERE id=?`,state==='declined'?'fresh':state,Number(done),note||null,done?encrypt(sms):null,Number(done),row.id)
    })
  }
  function resolve(id,b){
    const card=one('SELECT hash FROM cards WHERE id=?',id)
    check(card,'找不到此卡')
    const row=find(card.hash)
    check(b.revision==null&&!row.plan||Number(b.revision)===row.revision,'状态已变化，请刷新')
    if(row.state==='review'){
      check(['fresh','void'].includes(b.state),'请选择核对结果')
      settle({...row,orderId:last(id).id},{state:b.state==='fresh'?'refunded':'void',note:b.state==='fresh'?'商家确认无扣费或已退款':'商家作废'})
    }else{
      check(!frozen(row.state)&&b.state==='void'&&row.used<row.total,'该卡不能作废')
      run("UPDATE cards SET state='void',phone=NULL,sms=NULL WHERE id=?",id)
    }
    return {ok:true}
  }
  async function availability(r,fx){
    try{return await listings.choices(r,r.plan,fx)}
    catch{throw new Problem('暂时无法获取可用库存，请稍后刷新')}
  }
  async function claim(r,b){
    const fx=r.plan?settings().fx:r.fx
    let choice={pid:r.pid,provider:r.provider,localService:r.service,localCountry:r.country,project:{name:r.name},region:{name:r.region}}
    let cap=r.cap
    if(r.plan){
      check(b.revision===r.revision,'卡片状态有变化，请重新验证')
      check(!b.country||r.plan.manual,'当前套餐仅支持自动分配')
      const rows=await availability(r,fx)
      choice=rows.find(x=>x.service===b.service&&(!b.country||x.country===b.country))
      check(choice,'该项目或地区暂不可用，请重新选择')
      cap=limitUSD(r.plan.amount,r.plan.currency,fx)
      if(choice.cap)cap=Math.min(cap,choice.cap)
    }
    const now=Date.now()
    // Recheck after awaiting quotes, then reserve one slot before any paid operation.
    const orderId=transaction(()=>{
      const current=find(r.hash)
      if(current.revision!==r.revision||frozen(current.state))return null
      check(!current.until||now<current.until,'卡片已过期')
      check(current.enabled&&current.used<current.total,'卡片或供应商不可用')
      check(one("SELECT 1 FROM sources WHERE id=? AND enabled=1 AND kind!='demo'",choice.pid),'供应商已停用，请重新选择')
      check(!r.plan||choice.revision===registry.revision(),'目录或策略已变更，请重新选择')
      check(!r.plan||settings().fx===fx,'汇率已变化，请重新验证')
      check(!r.plan||!b.country||current.plan.manual,'当前套餐仅支持自动分配')
      run(`UPDATE cards SET state='buying',revision=revision+1,started=?,note=NULL,ref=NULL,phone=NULL,sms=NULL,
           expires=NULL,cost=NULL,last=0 WHERE id=?`,now,r.id)
      return run(`INSERT INTO orders(cid,state,project,region,started,fx,pid,provider) VALUES(?,'buying',?,?,?,?,?,?)`,
        r.id,choice.project.name,choice.region.name,now,fx,choice.pid,choice.provider).lastInsertRowid
    })
    if(!orderId)return
    try{
      const a=await source(choice.pid).buy({service:choice.localService,country:choice.localCountry,cap})
      transaction(()=>{
        run(`UPDATE orders SET state='waiting',ref=?,cost=? WHERE id=?`,a.ref,a.cost,orderId)
        const received=Date.now()
        run(`UPDATE cards SET state='waiting',firstAt=coalesce(firstAt,?),ref=?,phone=?,cost=?,expires=?,last=?,cancelAt=? WHERE id=?`,
          received,a.ref,encrypt(a.phone),a.cost,now+a.ttl,received,received+(a.cancelDelay??0),r.id)
      })
    }catch(e){
      const declined=e instanceof Declined
      settle({...r,orderId},{state:declined?'declined':'review',note:e instanceof Problem?e.message:'下单结果不明'})
      if(declined)throw new Problem('当前没有可分配的号码，本次未扣次数，请重新验证')
    }
  }
  const polling=new Set()
  async function update(r,cancel=false){
    const now=Date.now()
    if(r.state!=='waiting'||!cancel&&now-r.last<POLL_MS)return
    if(polling.has(r.id)){
      check(!cancel,'正在查询上游，请稍后再试')
      return
    }
    const order=last(r.id)
    if(!order){if(cancel)throw new Problem('订单不存在，请稍后重试');return}
    const {id:orderId,pid}=order
    run('UPDATE cards SET last=? WHERE id=?',now,r.id)
    polling.add(r.id)
    try{
      const vendor=source(pid)
      let result
      try{result=await vendor.poll(r.ref)}
      catch{if(cancel)throw new Problem('无法确认短信状态，请稍后重试');result={state:'waiting'};run('UPDATE cards SET last=? WHERE id=?',now+6000,r.id)}
      if(cancel&&result.state==='waiting'){
        try{result=await vendor.cancel(r.ref)}
        catch{throw new Problem('上游尚未确认取消，请稍后再试。次数仍冻结。')}
      }
      if(result.state==='done'&&!result.sms)result={state:'waiting'}
      if(result.state==='waiting'&&now>=r.expires+120000)result={state:'review'}
      if(['closed','review'].includes(result.state))result={state:'review',note:'请核对上游订单是否已退款'}
      if(result.state!=='waiting')settle({...r,orderId},result)
    }finally{polling.delete(r.id)}
  }
  async function redeem(hash,b){
    const r=find(hash)
    if(b.cancel){
      check(r.state==='waiting'&&b.revision===r.revision,'订单状态已变化，请重新查询')
      check(Date.now()>=(r.cancelAt||0)&&Date.now()<r.expires,'当前不在可取消时段')
      await update(r,true)
    }else if(frozen(r.state))await update(r)
    else if(b.claim===true&&r.used<r.total){
      check(r.enabled,'供应商暂不可用，请联系商家')
      check(!r.until||r.until>Date.now(),'卡片已过期')
      await claim(r,b)
    }else if(!r.plan&&r.state==='fresh'&&!b.inspect)throw new Problem('此码尚未兑换，请手动领取')
    const card=find(hash)
    const {name,tail,id,expires,state,used,total,until,revision,plan}=card
    const now=Date.now(),locked=frozen(state)
    const visible=['waiting','done'].includes(state)&&expires>now
    const history=all('SELECT id,project,region,state,started FROM orders WHERE cid=? ORDER BY id DESC LIMIT 20',id)
    const canUse=!!card.enabled&&!locked&&used<total&&(!until||until>now)
    const result={name,tail,id,expires,revision,used,total,until,history,canUse,cancelAt:card.cancelAt,
      region:history[0]?.region||card.region,project:history[0]?.project,
      firstDays:plan?.validity==='first'&&!until?plan.days:0,
      manual:!!plan?.manual,custom:!!plan,locked,
      serverTime:now,state:!visible&&state==='done'?'expired':state,
      phone:visible?decrypt(card.phone):'',sms:visible?decrypt(card.sms):''}
    if(canUse&&plan&&b.inspect){
      try{
        const rows=await availability(card,settings().fx)
        Object.assign(result,listings.publicOptions(rows,plan.manual,b.service))
      }catch{result.warning='暂时无法加载项目库存，请重新验证'}
    }
    return result
  }
  async function tick(){
    run('UPDATE cards SET phone=NULL,sms=NULL WHERE expires<=? AND (phone IS NOT NULL OR sms IS NOT NULL)',Date.now())
    const rows=all("SELECT hash FROM cards WHERE state='waiting' AND last<=? ORDER BY last LIMIT 50",Date.now()-POLL_MS)
    await Promise.all(rows.map(r=>update(find(r.hash))))
  }
  function report(b,{args,size,offset,view=''}){
    const today=chinaDay(Date.now()),from=b.from||chinaDay(Date.now()-6*day),to=b.to||today
    check([from,to].every(s=>/^\d{4}-\d\d-\d\d$/.test(s))&&from<=to&&Date.parse(to)-Date.parse(from)<=365*day,'日期范围须在一年以内')
    const v=String(view||'')
    const want=(...names)=>!v||names.includes(v)
    const out={today,from,to}
    // 计入财务的订单：done=收码成功（手动/自动），charged=自动接码已扣次但验证未通过，cost=自动接码失败但已产生号码成本（只计支出，不计次数与收入）。
    const join=` FROM orders o LEFT JOIN cards c ON c.id=o.cid LEFT JOIN goods g ON g.id=c.gid LEFT JOIN sources p ON p.id=o.pid WHERE (p.kind IS NULL OR p.kind!='demo') AND o.state IN ('done','charged','cost') `
    const sold="CASE WHEN o.state IN ('done','charged') THEN 1 ELSE 0 END"
    if(want('home','finance')){
      const daily=all('SELECT o.day,sum('+sold+') count,sum(o.revenue) sales,sum(o.spend) spend'+join+' AND o.day BETWEEN ? AND ? GROUP BY o.day',from,to)
      const expenses=all('SELECT * FROM expenses WHERE day BETWEEN ? AND ? ORDER BY id DESC',from,to)
      const summary=[]
      for(let t=Date.parse(to);t>=Date.parse(from);t-=day){
        const date=chinaDay(t),x=daily.find(r=>r.day===date)||{day:date,count:0,sales:0,spend:0}
        x.expense=expenses.filter(r=>r.day===date).reduce((a,r)=>a+r.amount,0)
        x.profit=x.sales-x.spend-x.expense
        summary.push(x)
      }
      out.summary=summary; out.expenses=expenses
      // totals 只有旧版整包 overview（不带 view）才返回，后台页面均不读取
      if(!v)out.totals=one('SELECT coalesce(sum('+sold+'),0) count,coalesce(sum(o.revenue),0) sales,coalesce(sum(o.spend),0) spend'+join)
    }
    if(want('finance')){
      out.breakdown=all('SELECT o.provider,o.project,o.region,sum('+sold+') count,sum(o.revenue) sales,sum(o.spend) spend'+join+
        ' AND o.day BETWEEN ? AND ? GROUP BY p.id,o.provider,o.project,o.region ORDER BY count DESC',from,to)
    }
    if(want('orders')){
      const where=` FROM orders o LEFT JOIN cards c ON c.id=o.cid LEFT JOIN goods g ON g.id=c.gid LEFT JOIN sources p ON p.id=o.pid
        WHERE (p.kind IS NULL OR p.kind!='demo') AND (coalesce(c.tail,o.card_tail) LIKE ? OR o.project LIKE ? OR o.ref LIKE ? OR o.provider LIKE ?) AND (?='' OR o.state=?)`
      const params=[args[0],args[1],args[1],args[1],args[2],args[3]]
      out.orderCount=one('SELECT count(*) n'+where,...params).n
      out.ledger=all('SELECT o.*,coalesce(c.tail,o.card_tail) AS tail,g.name'+where+' ORDER BY o.id DESC LIMIT ? OFFSET ?',...params,size,offset)
    }
    return out
  }
  function exportRows(b){
    const ids=Array.isArray(b.ids)?[...new Set(b.ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))]:[]
    const base=" FROM orders o LEFT JOIN cards c ON c.id=o.cid LEFT JOIN goods g ON g.id=c.gid LEFT JOIN sources p ON p.id=o.pid WHERE (p.kind IS NULL OR p.kind!='demo')"
    if(ids.length){
      if(ids.length>500)throw new Problem('一次最多导出 500 条订单')
      return all('SELECT o.*,coalesce(c.tail,o.card_tail) AS tail,g.name'+base+' AND o.id IN ('+ids.map(()=>'?').join(',')+') ORDER BY o.id DESC',...ids)
    }
    const q=String(b.q||'').trim().slice(0,80).replace(/[_%]/g,'')
    const state=String(b.state||'')
    const args=['%'+q.slice(-6),'%'+q+'%','%'+q+'%','%'+q+'%',state,state]
    return all('SELECT o.*,coalesce(c.tail,o.card_tail) AS tail,g.name'+base+" AND (coalesce(c.tail,o.card_tail) LIKE ? OR o.project LIKE ? OR o.ref LIKE ? OR o.provider LIKE ?) AND (?='' OR o.state=?) ORDER BY o.id DESC LIMIT 5000",...args)
  }
  return {resolve,redeem,tick,report,exportRows}
}

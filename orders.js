import {Problem,Declined} from './providers.js'
import {chinaDay,sourceRange} from './market.js'

const day=86400000
const POLL_MS=3000
// 手动接码「换号」缓冲：点换号后 10 秒内仍等验证码，到码立即核销；10 秒无码才退次数并换新号
const SWITCH_BUFFER=10000
const frozen=state=>['buying','waiting','review'].includes(state)
const deadline=r=>{
  if(!r.plan||r.plan.validity==='forever')return null
  const start=r.plan.validity==='issue'?r.created:r.firstAt
  return start==null?null:start+(r.plan.days+Number(r.extraDays||0))*day
}
export function openOrders({db,one,all,run,source,settings,listings,registry,encrypt,decrypt,check}){
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const x=fn();db.exec('COMMIT');return x}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  function find(hash){
    const row=one(`SELECT c.*,g.name,g.region,g.service,g.country,g.pid,g.plan,g.cap,g.fx,g.mode,g.bind,CASE WHEN g.plan IS NULL THEN p.enabled ELSE EXISTS(SELECT 1 FROM sources WHERE enabled=1 AND kind!='demo') END enabled,p.kind,p.name provider
      FROM cards c JOIN goods g ON g.id=c.gid LEFT JOIN sources p ON p.id=g.pid WHERE c.hash=?`,hash)
    check(row&&row.state!=='void','兑换码无效或已停用')
    row.plan=JSON.parse(row.plan)
    row.total=row.plan?.uses||1
    row.until=deadline(row)
    return row
  }
  // 手动接码按「当前未结束订单」推进（one_open 唯一索引保证同一张卡最多一条）；不再用最后一条订单，避免混入自动接码的收入单
  const openOrder=cid=>one("SELECT * FROM orders WHERE cid=? AND state IN ('buying','waiting','review') ORDER BY id DESC LIMIT 1",cid)
  function settle(row,result){
    return transaction(()=>{
      const order=row.orderId?one('SELECT * FROM orders WHERE id=?',row.orderId):openOrder(row.id)
      if(!order||!frozen(order.state)||(row.orderId!=null&&order.id!==row.orderId))return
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
      run(`UPDATE cards SET state=?,used=used+?,note=?,sms=?,phone=CASE WHEN ? THEN phone ELSE NULL END,switchAt=NULL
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
      const ord=openOrder(id)
      check(ord,'找不到待核对的订单')
      settle({...row,orderId:ord.id},{state:b.state==='fresh'?'refunded':'void',note:b.state==='fresh'?'商家确认无扣费或已退款':'商家作废'})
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
  async function claim(r,b,swap=null){
    const fx=r.plan?settings().fx:r.fx
    let choice={pid:r.pid,provider:r.provider,localService:r.service,localCountry:r.country,project:{name:r.name},region:{name:r.region}}
    let cap=r.cap,min=0
    let cands=[choice]
    if(r.plan){
      check(b.revision===r.revision,'卡片状态有变化，请重新验证')
      check(!b.country||r.plan.manual,'当前套餐仅支持自动分配')
      const rows=await availability(r,fx)
      const seen=new Set()
      const take=x=>{const k=[x.pid,x.localService,x.localCountry,x.cost].join('|');if(seen.has(k))return false;seen.add(k);return true}
      cands=rows.filter(x=>x.service===b.service&&(!b.country||x.country===b.country)).filter(take)
      // 换号时原国家没货：自动按价格换同项目下的其他国家/档位，都拿不到才退回
      if(!cands.length&&swap)cands=rows.filter(x=>x.service===b.service).filter(take)
      check(cands.length,'该项目或地区暂不可用，请重新选择')
      choice=cands[0]
      cap=choice.cap||cap
      min=choice.min||0
    }
    const now=Date.now()
    // Recheck after awaiting quotes, then reserve one slot before any paid operation.
    const orderId=transaction(()=>{
      const current=find(r.hash)
      if(swap){
        // 换号：旧号退号与卡片转入「分配中」在同一事务完成，中途不暴露已退款/空闲状态
        const old=openOrder(r.id)
        if(current.state!=='waiting'||current.revision!==r.revision||!old||old.state!=='waiting'||old.id!==swap.order.id)return null
        if(swap.refunded)run("UPDATE orders SET state='refunded',finished=?,note='换号退号成功' WHERE id=?",now,old.id)
        else run("UPDATE orders SET state='to_refund',finished=?,cancel_at=?,tries=0,last=0,note='换号待退号' WHERE id=?",now,r.cancelAt||now,old.id)
      }else if(current.revision!==r.revision||frozen(current.state))return null
      check(!current.until||now<current.until,'卡片已过期')
      check(current.enabled&&current.used<current.total,'卡片或供应商不可用')
      check(one("SELECT 1 FROM sources WHERE id=? AND enabled=1 AND kind!='demo'",choice.pid),'供应商已停用，请重新选择')
      if(r.plan){
        // 询价后上游可能改了价格区间：下单前按该上游当前区间复核
        const rg=sourceRange(one('SELECT price_manual_min,price_manual_max FROM sources WHERE id=?',choice.pid),'manual')
        check(!(rg.max&&choice.cost>rg.max)&&!(rg.min&&choice.cost<rg.min),'上游价格区间已变化，请重新选择')
      }
      check(!r.plan||choice.revision===registry.revision(),'目录或策略已变更，请重新选择')
      check(!r.plan||settings().fx===fx,'汇率已变化，请重新验证')
      check(!r.plan||!b.country||current.plan.manual,'当前套餐仅支持自动分配')
      run(`UPDATE cards SET state='buying',revision=revision+1,started=?,note=NULL,ref=NULL,phone=NULL,sms=NULL,
           expires=NULL,cost=NULL,last=0,switchAt=NULL WHERE id=?`,now,r.id)
      return run(`INSERT INTO orders(cid,state,project,region,started,fx,pid,provider,svc,ctry) VALUES(?,'buying',?,?,?,?,?,?,?,?)`,
        r.id,choice.project.name,choice.region.name,now,fx,choice.pid,choice.provider,b.service||'',b.country||'').lastInsertRowid
    })
    if(!orderId)return
    // 从最低价档位开始下单（上限锁到该档价格），上游没号再逐档往上试，不超过价格区间
    let lastNote='当前没有可分配的号码'
    for(let i=0;i<cands.length;i++){
      const pick=cands[i]
      // 询价后上游可能被停用或改了价格区间：逐档复核，不合规的档位跳过
      const src=one('SELECT enabled,kind,price_manual_min,price_manual_max FROM sources WHERE id=?',pick.pid)
      if(!src||!src.enabled||src.kind==='demo')continue
      if(r.plan){
        const rg=sourceRange(src,'manual')
        if((rg.max&&pick.cost>rg.max)||(rg.min&&pick.cost<rg.min))continue
      }
      run('UPDATE orders SET pid=?,provider=?,project=?,region=?,svc=?,ctry=? WHERE id=?',
        pick.pid,pick.provider,pick.project.name,pick.region.name,b.service||'',b.country||'',orderId)
      try{
        const a=await source(pick.pid).buy({service:pick.localService,country:pick.localCountry,cap:r.plan?pick.cost:cap,min})
        transaction(()=>{
          run(`UPDATE orders SET state='waiting',ref=?,cost=?,phone=? WHERE id=?`,a.ref,a.cost,encrypt(a.phone),orderId)
          const received=Date.now()
          run(`UPDATE cards SET state='waiting',firstAt=coalesce(firstAt,?),ref=?,phone=?,cost=?,expires=?,last=?,cancelAt=? WHERE id=?`,
            received,a.ref,encrypt(a.phone),a.cost,a.expiresAt||now+a.ttl,received,received+(a.cancelDelay??0),r.id)
        })
        return
      }catch(e){
        const declined=e instanceof Declined
        if(declined){lastNote=e instanceof Problem?e.message:lastNote;continue}
        settle({...r,orderId},{state:'review',note:e instanceof Problem?e.message:'下单结果不明'})
        return
      }
    }
    // 所有档位都试完/被跳过且没有成功下单
    settle({...r,orderId},{state:'declined',note:lastNote})
    throw new Problem('当前没有可分配的号码，本次未扣次数，请重新验证')
  }
  const polling=new Set()
  // 换号：旧号退号与新号下单在同一个事务里衔接，全程卡片保持冻结（等待短信→分配中），
  // 只有确实领不到新号时才退回空闲并释放次数；旧号进后台待退号队列到点自动退
  async function switchNumber(r){
    const order=openOrder(r.id)
    if(!order||order.state!=='waiting')return
    let refunded=false
    try{
      const c=await source(order.pid).cancel(r.ref)
      if(c&&c.state==='refunded')refunded=true
    }catch{}
    // 领不到新号时的兜底：释放旧号订单并让卡片回到空闲（次数已退回）
    const release=note=>transaction(()=>{
      const cur=one('SELECT state,revision FROM cards WHERE id=?',r.id)
      const old=openOrder(r.id)
      if(!cur||cur.state!=='waiting'||cur.revision!==r.revision||!old||old.state!=='waiting'||old.id!==order.id)return
      const now=Date.now()
      if(refunded)run("UPDATE orders SET state='refunded',finished=?,note='换号退号成功' WHERE id=?",now,old.id)
      else run("UPDATE orders SET state='to_refund',finished=?,cancel_at=?,tries=0,last=0,note='换号待退号' WHERE id=?",now,r.cancelAt||now,old.id)
      run("UPDATE cards SET state='refunded',revision=revision+1,phone=NULL,sms=NULL,ref=NULL,cost=NULL,expires=NULL,cancelAt=NULL,switchAt=NULL,last=0,note=? WHERE id=?",String(note||'换号失败').slice(0,120),r.id)
    })
    try{
      const ctry=r.plan?.manual?(order.ctry||''):''
      await claim(r,{service:order.svc||'',country:ctry,revision:r.revision},{order,refunded})
      const cur=one('SELECT state,revision FROM cards WHERE id=?',r.id)
      if(cur&&cur.state==='waiting'&&cur.revision===r.revision)release('换号失败，请重新领取')
    }catch(e){
      release(e&&e.message||'换号失败')
    }
  }
  // 后台待退号队列：到上游允许取消的时间后自动退号，确认退款即结束；长期失败记成本
  let refundBusy=false
  async function processRefunds(){
    if(refundBusy)return
    refundBusy=true
    try{
      const now=Date.now()
      const rows=all("SELECT * FROM orders WHERE state='to_refund' AND coalesce(last,0)<=? AND coalesce(cancel_at,0)<=? ORDER BY id LIMIT 20",now-10000,now)
      for(const o of rows){
        run('UPDATE orders SET last=? WHERE id=?',now,o.id)
        try{
          const c=await source(o.pid).cancel(o.ref)
          if(c&&c.state==='refunded'){run("UPDATE orders SET state='refunded',finished=?,note='换号退号成功' WHERE id=?",Date.now(),o.id);continue}
          const tries=Number(o.tries||0)+1
          run('UPDATE orders SET tries=? WHERE id=?',tries,o.id)
          if(tries>=60)run("UPDATE orders SET state='cost',finished=?,day=?,spend=round(cost*fx/10000),note='换号后退号失败，成本计入' WHERE id=?",Date.now(),chinaDay(now),o.id)
        }catch(e){
          const tries=Number(o.tries||0)+1
          run('UPDATE orders SET tries=?,note=? WHERE id=?',tries,String(e&&e.message||'退号失败').slice(0,120),o.id)
          if(tries>=60)run("UPDATE orders SET state='cost',finished=?,day=?,spend=round(cost*fx/10000),note='换号后退号失败，成本计入' WHERE id=?",Date.now(),chinaDay(now),o.id)
        }
      }
    }finally{refundBusy=false}
  }
  async function update(r,cancel=false,force=false){
    const now=Date.now()
    const gap=r.switchAt?2000:POLL_MS
    if(r.state!=='waiting'||!cancel&&!force&&now-r.last<gap)return
    if(polling.has(r.id)){
      check(!cancel,'正在查询上游，请稍后再试')
      return
    }
    const order=openOrder(r.id)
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
      // 号码过期后才确认收到验证码：用户已看不到短信，不直接核销，转待核对
      if(result.state==='done'&&now>=r.expires)result={state:'review',note:'号码过期后才收到验证码，请核对'}
      if(result.state==='waiting'&&now>=r.expires+120000)result={state:'review'}
      if(['closed','review'].includes(result.state))result={state:'review',note:'请核对上游订单是否已退款'}
      if(result.state!=='waiting'){settle({...r,orderId},result);return}
      // 换号缓冲到期仍未到码：退次数并换新号
      if(r.switchAt&&now-r.switchAt>=SWITCH_BUFFER&&now<r.expires&&!cancel)await switchNumber(r)
    }finally{polling.delete(r.id)}
  }
  async function redeem(hash,b){
    const r=find(hash)
    check(r.mode!=='auto','自动接码卡请在自动接码页面使用')
    if(b.cancel){
      check(r.state==='waiting'&&b.revision===r.revision,'订单状态已变化，请重新查询')
      check(Date.now()>=(r.cancelAt||0)&&Date.now()<r.expires,'当前不在可取消时段')
      await update(r,true)
    }else if(b.switch){
      check(r.state==='waiting'&&b.revision===r.revision,'订单状态已变化，请重新查询')
      check(Date.now()<r.expires,'号码已过期')
      if(!r.switchAt)run('UPDATE cards SET switchAt=? WHERE id=?',Date.now(),r.id)
      await update(find(hash),false,true)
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
    const result={name,tail,id,expires,revision,used,total,until,history,canUse,cancelAt:card.cancelAt,switchAt:card.switchAt||null,
      region:history[0]?.region||card.region,project:history[0]?.project,
      firstDays:plan?.validity==='first'&&!until?plan.days:0,
      manual:!!plan?.manual,custom:!!plan,locked,
      serverTime:now,state:!visible&&state==='done'?'expired':state,
      note:(state==='refunded'||state==='fresh')&&card.note?String(card.note).slice(0,120):'',
      phone:visible?decrypt(card.phone):'',sms:visible?decrypt(card.sms):''}
    if(canUse&&plan&&b.inspect){
      try{
        const rows=await availability(card,settings().fx)
        Object.assign(result,listings.publicOptions(rows,plan.manual,b.service))
        if(card.bind){
          // 卡种绑定了上游/渠道：直接固定对应的项目与渠道，前台不需要用户再选
          const pick=(b.service?rows.filter(x=>x.service===b.service):rows)[0]||rows[0]
          if(pick){result.service=pick.service;result.country=pick.country;result.bound={service:pick.service,country:pick.country,project:pick.project.name,region:pick.region.name}}
        }
      }catch{result.warning='暂时无法加载项目库存，请重新验证'}
    }
    return result
  }
  const reviewing=new Set()
  // 待核对订单限频自动核对：上游明确确认退款才恢复次数，其余仍由后台人工核对
  async function reviewCheck(r){
    if(reviewing.has(r.id))return
    reviewing.add(r.id)
    try{
      const order=one("SELECT * FROM orders WHERE cid=? AND state='review' ORDER BY id DESC LIMIT 1",r.id)
      if(!order||!r.ref||!order.pid)return
      run('UPDATE cards SET last=? WHERE id=?',Date.now(),r.id)
      let st
      try{st=await source(order.pid).poll(r.ref)}catch{return}
      if(st&&st.state==='refunded'){
        const cur=find(r.hash)
        if(cur.state!=='review'||cur.revision!==r.revision)return
        settle({...cur,orderId:order.id},{state:'refunded',note:'上游确认退款'})
      }
    }finally{reviewing.delete(r.id)}
  }
  async function tick(){
    run('UPDATE cards SET phone=NULL,sms=NULL WHERE expires<=? AND (phone IS NOT NULL OR sms IS NOT NULL)',Date.now())
    const now=Date.now()
    const rows=all("SELECT hash FROM cards WHERE state='waiting' AND (last<=? OR (switchAt IS NOT NULL AND last<=?)) ORDER BY last LIMIT 50",now-POLL_MS,now-2000)
    // 单项异常不阻断其它卡查询与退款队列
    await Promise.all(rows.map(async r=>{try{await update(find(r.hash))}catch{}}))
    // 待核对且带上游单号的订单：每 30 秒自动核对一次
    const reviews=all("SELECT hash FROM cards WHERE state='review' AND ref IS NOT NULL AND coalesce(last,0)<=? ORDER BY last LIMIT 20",now-30000)
    await Promise.all(reviews.map(async x=>{try{await reviewCheck(find(x.hash))}catch{}}))
    try{await processRefunds()}catch{}
  }
  function report(b,{args,size,offset,view=''}){
    const today=chinaDay(Date.now()),from=b.from||chinaDay(Date.now()-6*day),to=b.to||today
    const realDate=s=>/^\d{4}-\d\d-\d\d$/.test(s)&&chinaDay(Date.parse(s+'T00:00:00Z'))===s
    check([from,to].every(realDate)&&from<=to&&Date.parse(to)-Date.parse(from)<=365*day,'日期范围须在一年以内')
    const v=String(view||'')
    const want=(...names)=>!v||names.includes(v)
    const out={today,from,to}
    // 计入财务的订单：done=收码成功（手动/自动），charged=自动接码已扣次但验证未通过，cost=自动接码失败但已产生号码成本（只计支出，不计次数与收入）。
    const join=` FROM orders o LEFT JOIN cards c ON c.id=o.cid LEFT JOIN goods g ON g.id=c.gid LEFT JOIN sources p ON p.id=o.pid WHERE (p.kind IS NULL OR p.kind!='demo') AND o.state IN ('done','charged','cost') `
    const sold="CASE WHEN o.state IN ('done','charged') THEN 1 ELSE 0 END"
    if(want('home','finance')){
      const daily=all('SELECT o.day,sum('+sold+') count,sum(o.revenue) sales,sum(o.spend) spend'+join+' AND o.day BETWEEN ? AND ? GROUP BY o.day',from,to)
      const expenses=all('SELECT * FROM expenses WHERE day BETWEEN ? AND ? ORDER BY id DESC',from,to)
      // 账号工具开启 CDK 收费后，工具卡扣次收入并入总表（关闭收费时不统计）
      const toolsOn=!!settings().tools_cdk
      const toolsDaily=toolsOn?all('SELECT day,count(*) count,sum(revenue) sales FROM tools_orders WHERE day BETWEEN ? AND ? GROUP BY day',from,to):[]
      const summary=[]
      for(let t=Date.parse(to);t>=Date.parse(from);t-=day){
        const date=chinaDay(t),x=daily.find(r=>r.day===date)||{day:date,count:0,sales:0,spend:0}
        const td=toolsDaily.find(r=>r.day===date)
        if(td){x.count=Number(x.count||0)+Number(td.count||0);x.sales=Number(x.sales||0)+Number(td.sales||0)}
        x.expense=expenses.filter(r=>r.day===date).reduce((a,r)=>a+r.amount,0)
        x.profit=x.sales-x.spend-x.expense
        summary.push(x)
      }
      out.summary=summary; out.expenses=expenses
      // totals 只有旧版整包 overview（不带 view）才返回，后台页面均不读取
      if(!v){
        out.totals=one('SELECT coalesce(sum('+sold+'),0) count,coalesce(sum(o.revenue),0) sales,coalesce(sum(o.spend),0) spend'+join)
        if(toolsOn){const tt=one('SELECT count(*) count,coalesce(sum(revenue),0) sales FROM tools_orders WHERE day BETWEEN ? AND ?',from,to);out.totals.count+=Number(tt.count||0);out.totals.sales+=Number(tt.sales||0)}
      }
    }
    if(want('finance')){
      out.breakdown=all('SELECT o.provider,o.project,o.region,sum('+sold+') count,sum(o.revenue) sales,sum(o.spend) spend'+join+
        ' AND o.day BETWEEN ? AND ? GROUP BY p.id,o.provider,o.project,o.region ORDER BY count DESC',from,to)
      if(settings().tools_cdk){
        const tt=one('SELECT count(*) count,coalesce(sum(revenue),0) sales FROM tools_orders WHERE day BETWEEN ? AND ?',from,to)
        if(tt&&Number(tt.count))out.breakdown.push({provider:'账号工具',project:'账号工具',region:'',count:tt.count,sales:tt.sales,spend:0})
      }
    }
    if(want('orders')){
      const where=` FROM orders o LEFT JOIN cards c ON c.id=o.cid LEFT JOIN goods g ON g.id=c.gid LEFT JOIN sources p ON p.id=o.pid
        WHERE (p.kind IS NULL OR p.kind!='demo') AND (coalesce(c.tail,o.card_tail) LIKE ? OR o.project LIKE ? OR o.ref LIKE ? OR o.provider LIKE ?) AND (?='' OR o.state=?)`
      const params=[args[0],args[1],args[1],args[1],args[2],args[3]]
      out.orderCount=one('SELECT count(*) n'+where,...params).n
      out.ledger=all('SELECT o.*,coalesce(c.tail,o.card_tail) AS tail,g.name'+where+' ORDER BY o.id DESC LIMIT ? OFFSET ?',...params,size,offset)
        .map(r=>({...r,phone:r.phone?(()=>{try{return decrypt(r.phone)}catch{return ''}})():''}))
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
    return all('SELECT o.*,coalesce(c.tail,o.card_tail) AS tail,g.name'+base+" AND (coalesce(c.tail,o.card_tail) LIKE ? OR o.project LIKE ? OR o.ref LIKE ? OR o.provider LIKE ?) AND (?='' OR o.state=?) ORDER BY o.id DESC LIMIT 5001",...args)
  }
  return {resolve,redeem,tick,report,exportRows}
}

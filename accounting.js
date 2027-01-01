import {chinaDay} from './market.js'
import {Problem} from './providers.js'

const DAY=86400000
function period(b){
  const today=chinaDay(Date.now()),from=b.from??chinaDay(Date.now()-6*DAY),to=b.to??today
  const valid=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&chinaDay(Date.parse(s))===s
  if(!valid(from)||!valid(to)||from>to||Date.parse(to)-Date.parse(from)>365*DAY)
    throw new Problem('请填写有效的起止日期，最多查询 366 天')
  return {today,from,to}
}
const posting=`SELECT 'order' kind,o.id,o.day,o.state,o.provider,o.project,o.region,
  CASE WHEN o.state='cost' THEN 0 ELSE 1 END units,
  CASE WHEN o.state='cost' THEN 0 ELSE coalesce(o.revenue,0) END sales,coalesce(o.spend,0) spend,0 expense,
  o.spend IS NULL missingSpend,(o.revenue IS NULL AND o.state!='cost') missingSales,0 missingExpense
  FROM orders o LEFT JOIN sources p ON p.id=o.pid
  WHERE o.state IN ('done','charged','cost') AND coalesce(p.kind,'')!='demo'`
const tools=`SELECT 'tool',id,day,'done','账号工具','账号工具','',1,coalesce(revenue,0),0,0,0,revenue IS NULL,0 FROM tools_orders`
const costs=`SELECT 'expense',id,day,'expense','','其他支出','',0,0,0,coalesce(amount,0),0,0,amount IS NULL FROM expenses`
const rawLedger=[posting,tools,costs].join(' UNION ALL ')
// Use the same calendar filter in every aggregation and the detailed statements.
// Column names are fixed by the ledger and the review desk.
export const validPostingDay=column=>`${column} IS NOT NULL AND date(${column},'+0 days') IS ${column}`
const validDay=validPostingDay('day')
const ledger=`SELECT * FROM (${rawLedger}) WHERE ${validDay}`
const refunds=`SELECT 'order' kind,o.id,o.id order_id,date(o.finished/1000,'unixepoch','+8 hours') day,o.finished
    FROM orders o LEFT JOIN sources s ON s.id=o.pid WHERE o.state='refunded' AND coalesce(s.kind,'')!='demo'
    UNION ALL SELECT 'purchase',p.id,p.order_id,date(p.finished/1000,'unixepoch','+8 hours'),p.finished
    FROM phone_orders p LEFT JOIN sources s ON s.id=p.pid WHERE p.state='refunded' AND coalesce(s.kind,'')!='demo'`
const sums=`coalesce(sum(units),0) count,coalesce(sum(sales),0) sales,
  coalesce(sum(spend),0) spend,coalesce(sum(expense),0) expense`
const net=x=>({...x,profit:x.sales-x.spend-x.expense})
const zero={count:0,sales:0,spend:0,expense:0}
const sum=(rows,keys=Object.keys(zero))=>Object.fromEntries(keys.map(k=>[k,rows.reduce((n,r)=>n+r[k],0)]))

export function openAccounting({db,all,one}){
  // Log observed reductions separately. Current net order cost is already in the ledger.
  db.exec(`CREATE INDEX IF NOT EXISTS tool_day ON tools_orders(day);
    CREATE INDEX IF NOT EXISTS tool_posted_card ON tools_orders(card_id);
    CREATE INDEX IF NOT EXISTS expense_day ON expenses(day);
    CREATE TABLE IF NOT EXISTS cost_changes(
      id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL,at INTEGER NOT NULL,day TEXT NOT NULL,
      previous INTEGER NOT NULL,current INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS changes_day ON cost_changes(day);
    CREATE TEMP TRIGGER capture_order_reduction AFTER UPDATE OF spend ON main.orders
      WHEN OLD.spend>NEW.spend AND OLD.day IS NOT NULL AND OLD.state IN ('done','charged','cost')
      BEGIN
        INSERT INTO cost_changes(order_id,at,day,previous,current)
          VALUES(NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER),OLD.day,OLD.spend,NEW.spend);
      END`)
  // Snapshot only product labels and numeric channel IDs, never credentials.
  const origin=`SELECT g.id product,g.name name,
    (SELECT CASE WHEN count(DISTINCT r.key_id)=1 THEN min(r.key_id) END
     FROM reseller_cards r WHERE r.card_id=c.id) channel
    FROM cards c LEFT JOIN goods g ON g.id=c.gid`
  db.exec(`CREATE INDEX IF NOT EXISTS resale_link ON reseller_cards(card_id);
    CREATE TABLE IF NOT EXISTS finance_origins(
      order_id INTEGER PRIMARY KEY,product INTEGER,name TEXT,channel INTEGER);
    INSERT OR IGNORE INTO finance_origins(order_id,product,name,channel)
      SELECT o.id,g.id,g.name,(SELECT CASE WHEN count(DISTINCT r.key_id)=1 THEN min(r.key_id) END
        FROM reseller_cards r WHERE r.card_id=c.id)
      FROM orders o JOIN cards c ON c.id=o.cid LEFT JOIN goods g ON g.id=c.gid
      WHERE o.state IN ('done','charged','cost') AND NOT EXISTS(
        SELECT 1 FROM finance_origins f WHERE f.order_id=o.id);`)
  for(const event of ['INSERT','UPDATE OF state']){
    const name=event==='INSERT'?'insert':'update'
    db.exec(`CREATE TEMP TRIGGER keep_origin_${name} AFTER ${event} ON main.orders
      WHEN NEW.cid IS NOT NULL AND NEW.state IN ('done','charged','cost')
      BEGIN
        INSERT OR IGNORE INTO finance_origins(order_id,product,name,channel)
          SELECT NEW.id,product,name,channel FROM (${origin} WHERE c.id=NEW.cid);
      END`)
  }
  // Reports and individual pages are separate HTTP reads. Track local ledger
  // changes transactionally, plus commits from other SQLite connections.
  db.exec(`CREATE TEMP TABLE statement_version(epoch TEXT,revision INTEGER);
    INSERT INTO statement_version VALUES(hex(randomblob(12)),0)`)
  const watch=(table,filter,fields)=>{
    for(const event of ['INSERT','DELETE','UPDATE']){
      const sides=event==='UPDATE'?['OLD','NEW']:[event==='DELETE'?'OLD':'NEW']
      const when=sides.map(filter).join(' OR ')
      const op=event==='UPDATE'&&fields?'UPDATE OF '+fields:event
      db.exec(`CREATE TEMP TRIGGER statement_${table}_${event} AFTER ${op} ON main.${table}
        WHEN ${when} BEGIN UPDATE statement_version SET revision=revision+1; END`)
    }
  }
  watch('orders',r=>r+".state IN ('done','charged','cost','refunded')",
    'state,day,provider,project,region,revenue,spend,pid,finished')
  watch('phone_orders',r=>r+".state='refunded'",'state,order_id,pid,finished')
  watch('tools_cards',()=>1,'used,total,price')
  for(const table of ['expenses','tools_orders','cost_changes','finance_origins'])watch(table,()=>1)
  db.exec(`CREATE TEMP TRIGGER statement_supplier AFTER UPDATE OF kind ON main.sources
    WHEN OLD.kind IS NOT NEW.kind BEGIN UPDATE statement_version SET revision=revision+1; END`)
  function read(fn){
    if(db.isTransaction)return fn()
    db.exec('BEGIN')
    try{
      const result=fn()
      db.exec('COMMIT')
      return result
    }catch(err){db.exec('ROLLBACK');throw err}
  }
  function snapshot(){
    const {epoch,revision}=one('SELECT epoch,revision FROM statement_version')
    return [epoch,revision,one('PRAGMA data_version').data_version].join('-')
  }

  // Card usage is cumulative. Never scope this cross-check to the selected dates
  // or try to match historical tool jobs by timestamps.
  function auditTools(){
    const cards=one(`WITH posted AS (
        SELECT card_id,count(*) n,count(revenue) priced,sum(revenue) sales
        FROM tools_orders GROUP BY card_id
      )
      SELECT count(*) n FROM tools_cards c LEFT JOIN posted p ON p.card_id=c.id
      WHERE c.total IS NULL OR c.total<=0 OR c.price IS NULL OR c.price<0
         OR c.used IS NULL OR c.used NOT BETWEEN 0 AND c.total
         OR coalesce(p.n,0)<>c.used OR p.priced<>p.n
         OR coalesce(p.sales,0)<>round(1.0*c.price*c.used/c.total)`).n
    const unlinked=one(`SELECT count(*) n FROM tools_orders o
      LEFT JOIN tools_cards c ON c.id=o.card_id WHERE c.id IS NULL`).n
    return {cards,unlinked}
  }
  function report(b,view){
    const {from,to,today}=period(b)
    const byDay=all('SELECT day,'+sums+' FROM ('+ledger+') WHERE day BETWEEN ? AND ? GROUP BY day',from,to)
    const index=new Map(byDay.map(r=>[r.day,r]))
    const summary=[]
    for(let t=Date.parse(to);t>=Date.parse(from);t-=DAY){
      const day=chinaDay(t)
      summary.push(net(index.get(day)||{day,...zero}))
    }
    const expenses=all('SELECT id,day,amount,note FROM expenses WHERE '+validDay+' AND day BETWEEN ? AND ? ORDER BY day DESC,id DESC',from,to)
    const result={today,from,to,summary,expenses}
    if(view==='home')return result
    const breakdown=all(`SELECT provider,project,region,sum(units) count,sum(sales) sales,sum(spend) spend
      FROM (${ledger}) WHERE day BETWEEN ? AND ? AND kind!='expense'
      GROUP BY kind,provider,project,region ORDER BY sales DESC,provider,project,region`,from,to)
    const total=sum(summary)
    result.breakdown=breakdown
    if(!view){
      result.totals={count:total.count,sales:total.sales,spend:total.spend}
      return result
    }
    result.snapshot=snapshot()
    result.origins=all(`SELECT l.kind,f.product,f.name,f.channel,sum(l.units) count,sum(l.sales) sales,sum(l.spend) spend
      FROM (${ledger}) l LEFT JOIN finance_origins f ON l.kind='order' AND f.order_id=l.id
      WHERE l.day BETWEEN ? AND ? AND l.kind!='expense'
      GROUP BY l.kind,f.product,f.name,f.channel ORDER BY sales DESC`,from,to)
    const grouped=sum(breakdown,['count','sales','spend'])
    const difference={count:total.count-grouped.count,sales:total.sales-grouped.sales,spend:total.spend-grouped.spend,
      expense:total.expense-expenses.reduce((n,r)=>n+r.amount,0)}
    const yesterday=chinaDay(Date.parse(today)-DAY)
    const periods=[['today',today],['yesterday',yesterday],['month',today.slice(0,8)+'01'],['all','0000-01-01']]
    result.periods=Object.fromEntries(periods.map(([key,start])=>[key,net(one(
      'SELECT '+sums+' FROM ('+ledger+') WHERE day BETWEEN ? AND ?',start,key==='yesterday'?yesterday:today))]))
    const missing=one(`SELECT count(*) n FROM (${ledger}) WHERE day BETWEEN ? AND ? AND (missingSpend OR missingSales OR missingExpense)`,from,to).n
    const undated=one(`SELECT count(*) n FROM (${rawLedger}) WHERE NOT (${validDay})`).n
    result.reconcile={difference,matched:Object.values(difference).every(n=>n===0),total:net(total),missing,undated,toolAudit:auditTools()}
    result.reductions=one('SELECT count(*) n,coalesce(sum(previous-current),0) amount FROM cost_changes WHERE '+validDay+' AND day BETWEEN ? AND ?',from,to)
    return result
  }
  function lines(b){
    const {from,to}=period(b)
    const type=b.kind??'all'
    if(!['all','order','tool','expense','reduction','refund'].includes(type))throw new Problem('账目类型无效')
    const page=Number(b.page??1)
    if(!Number.isSafeInteger(page)||page<1||page>10000000)throw new Problem('页码无效')
    if(b.snapshot!==undefined&&b.snapshot!==snapshot())return {stale:true}
    if(b.checkOnly===true)return {current:typeof b.snapshot==='string'}
    const params=[from,to]
    let query=' FROM ('+ledger+') WHERE day BETWEEN ? AND ?'
    let columns='kind,id,day,state,provider,project,region,units,sales,spend,expense,missingSales,missingSpend,missingExpense'
    if(type==='reduction'){
      columns="'reduction' kind,id,order_id,at,day,previous,current"
      query=' FROM cost_changes WHERE '+validDay+' AND day BETWEEN ? AND ?'
    }else if(type==='refund'){
      columns='kind,id,order_id,day,finished'
      query=' FROM ('+refunds+') WHERE day BETWEEN ? AND ?'
    }else if(type!=='all'){
      query+=' AND kind=?';params.push(type)
    }
    const total=one('SELECT count(*) n'+query,...params).n
    const size=20,last=Math.max(1,Math.ceil(total/size)),actual=Math.min(page,last)
    const rows=all('SELECT '+columns+query+' ORDER BY day DESC,kind,id DESC LIMIT ? OFFSET ?',...params,size,(actual-1)*size)
    return {rows,total,page:actual,last,from,to,kind:type}
  }
  return {report:(b,view)=>read(()=>report(b,view)),lines:b=>read(()=>lines(b))}
}

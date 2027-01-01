import {validPostingDay} from './accounting.js'
import {Problem} from './providers.js'

// Review notes are independent of settlement. No writes to orders, balances or providers.
const pending=`SELECT 'order' kind,o.id,
  CASE WHEN o.state IN ('done','charged','cost') THEN 'incomplete' ELSE o.state END issue,
  o.state,o.started created,o.provider,o.project,o.day,o.revenue,o.spend
  FROM orders o LEFT JOIN sources s ON s.id=o.pid
  WHERE coalesce(s.kind,'')!='demo' AND (o.state IN ('review','to_refund') OR
    (o.state IN ('done','charged','cost') AND
      (NOT (${validPostingDay('o.day')}) OR o.spend IS NULL OR (o.state!='cost' AND o.revenue IS NULL))))
  UNION ALL
  SELECT 'purchase',p.id,p.state,p.state,p.created,s.name,'采购成本',NULL,NULL,NULL
    FROM phone_orders p LEFT JOIN sources s ON s.id=p.pid
    WHERE p.state IN ('review','to_refund') AND coalesce(s.kind,'')!='demo'`
const queue=`SELECT q.*,coalesce(n.id,0) revision,coalesce(n.stage,'open') stage,n.at,n.actor
  FROM (${pending}) q LEFT JOIN review_notes n ON n.id=(
    SELECT id FROM review_notes r WHERE r.kind=q.kind AND r.target=q.id AND r.issue=q.issue ORDER BY id DESC LIMIT 1)`

export function openReviewDesk({db,one,all,run,transaction}){
  db.exec(`CREATE TABLE IF NOT EXISTS review_notes(
    id INTEGER PRIMARY KEY,kind TEXT NOT NULL,target INTEGER NOT NULL,issue TEXT NOT NULL,
    stage TEXT NOT NULL,actor TEXT NOT NULL,at INTEGER NOT NULL,reason TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS review_target ON review_notes(kind,target,issue,id)`)
  function counts(){
    const result={review:0,to_refund:0,incomplete:0}
    for(const r of all('SELECT issue,count(*) n FROM ('+pending+') GROUP BY issue'))result[r.issue]=r.n
    return result
  }
  function list(b){
    const filter=b.filter??'all',page=Number(b.page??1)
    if(!['all','review','to_refund','incomplete','history'].includes(filter)||!Number.isInteger(page)||page<1||page>1e7)
      throw new Problem('筛选或页码无效')
    const history=filter==='history',args=[]
    let query=history?' FROM review_notes':' FROM ('+queue+')'
    if(filter!=='all'&&!history){query+=' WHERE issue=?';args.push(filter)}
    const total=one('SELECT count(*) n'+query,...args).n
    const last=Math.max(1,Math.ceil(total/20)),actual=Math.min(last,page)
    const order=history?'id DESC':'created ASC,kind,id'
    const rows=all('SELECT *'+query+' ORDER BY '+order+' LIMIT 20 OFFSET ?',...args,(actual-1)*20)
    return {rows,counts:counts(),total,filter,page:actual,last,at:Date.now()}
  }
  function identify({kind,id}){
    if(!['order','purchase'].includes(kind)||!Number.isSafeInteger(id)||id<=0)throw new Problem('核对记录无效')
  }
  function detail(b){
    identify(b)
    const item=one('SELECT * FROM ('+queue+') WHERE kind=? AND id=?',b.kind,b.id)
    const history=all('SELECT issue,actor,at,stage,reason FROM review_notes WHERE kind=? AND target=? ORDER BY id DESC LIMIT 100',b.kind,b.id)
    return {item:item||null,history}
  }
  function record(b){
    identify(b)
    const reason=typeof b.reason==='string'?b.reason.trim():''
    if(!reason||reason.length>240||!['open','checking','noted'].includes(b.stage))
      throw new Problem('请选择处理状态并填写 1 至 240 字的核对说明')
    return transaction(()=>{
      const {item}=detail(b)
      if(!item||item.revision!==b.revision||item.issue!==b.issue||item.state!==b.state||
        item.day!==b.day||item.revenue!==b.revenue||item.spend!==b.spend)
        throw new Problem('原始记录或核对进度已变化，请刷新后核对')
      run(`INSERT INTO review_notes(kind,target,issue,stage,actor,at,reason)
        VALUES(?,?,?,?,coalesce(mayu_actor(),'系统'),?,?)`,item.kind,item.id,item.issue,b.stage,Date.now(),reason)
      return {ok:true}
    })
  }
  return {list,counts,record,detail}
}

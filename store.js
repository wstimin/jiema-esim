import {taskBilling} from './task-billing.js'
import {openConfiguration} from './configuration.js'
import {openMaintenance} from './maintenance.js'
import {openAccounting} from './accounting.js'
import {openReviewDesk} from './review-desk.js'
import {openTeam} from './team.js'
import {installSettingsAudit} from './settings-audit.js'
import {openAppearance} from './appearance.js'
import {DatabaseSync} from 'node:sqlite'
import {gptLogin,PhoneRejectedError,proxyProbe} from './gpt.js'
import {createCipheriv,createDecipheriv,randomBytes,createHash} from 'node:crypto'
import {crc32} from 'node:zlib'
import {adapter,grizzly,endpoint,Problem,dollars,safeFetchText} from './providers.js'
import {market,planDetails,sourceRange,NO_CAP,chinaDay} from './market.js'
import {openProjects} from './projects.js'
import {openDirectory} from './directory.js'
import {openOrders} from './orders.js'
import {enable2FA,changeEmail,change2FA} from './tools.js'
import {publicFailureReason,publicToolStage,publicAutoStage} from './public-receipt.js'

export const digest=s=>createHash('sha256').update(s).digest('hex')
const codeHash=s=>digest(s.toUpperCase().replace(/[-\s]/g,''))
function check(ok,msg='输入有误') {if(!ok)throw new Problem(msg)}
function field(s,n=40) {check(typeof s==='string' && s.trim() && s.trim().length<=n,'请检查必填字段和长度');return s.trim()}
function decimal(n,max) {check(/^\d+(\.\d{1,4})?$/.test(String(n)) && Number(n)<=max,'请检查金额或倍率');return Number(n)}
function clampConc(v,dflt) {
  const n=Math.round(Number(v))
  return Number.isFinite(n)&&n>=1?Math.min(20,n):dflt
}
function serviceOf(b) {
  const service=field(b.service,24),country=field(b.country,6)
  check(/^[a-zA-Z0-9_-]+$/.test(service) && /^\d+$/.test(country),'请填写服务代码及数字国家代码')
  return {service,country}
}
// 代理池：每行一个 http:// 或 socks5:// 节点；按账号固定分配，节点失败自动换下一个
const PROXY_PROTOCOLS=['http:','https:','socks5:','socks5h:','socks:']
function proxyPool(raw){return [...new Set(String(raw||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean))]}
function proxyFailure(e){
  if(!e)return false
  if(e.proxyConnect)return true
  return /TLS|socket hang up|ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|ECONNREFUSED|proxy|代理|timeout/i.test(String(e.message||e))
}
// 自动接码手机验证通道：code=按服务代码（灰熊/兼容），haha_us/haha_intl=只走 haha 指定渠道，both=两者按价格自动选
const PHONE_CHANNELS=['code','haha_us','haha_intl','both']
// haha 通道配置（加密存于 sources.secret）：{key,cost,costs,threshold,cdks}
function hahaConfig(raw,prev={}){
  let c
  try{c=typeof raw==='string'?JSON.parse(raw):raw}catch{throw new Problem('haha 配置格式有误')}
  check(c&&typeof c==='object'&&!Array.isArray(c),'haha 配置格式有误')
  const key=String(c.key||'').trim()||String(prev.key||'').trim()
  check(key&&key.length<=200,'请填写 API 密钥')
  const amount=(v,msg)=>{const s=String(v??'').trim();check(/^\d{1,5}(\.\d{1,6})?$/.test(s)&&Number(s)>0,msg);return s}
  const cost=amount(c.cost,'请填写每次成本（美元）')
  const costs={}
  for(const [k,v] of Object.entries(c.costs||{})){
    const ch=String(k).trim()
    if(!ch)continue
    check(/^[\w:.-]{1,40}$/.test(ch),'分渠道成本格式有误')
    if(String(v??'').trim()==='')continue
    costs[ch]=amount(v,'分渠道成本格式有误')
  }
  const threshold=Math.round(Number(c.threshold))
  check(Number.isFinite(threshold)&&threshold>=0&&threshold<=100000,'请填写低余额阈值（0 表示不自动充值）')
  const inventory=c.cdks===undefined?prev.cdks:c.cdks
  const cdks=[...new Set((Array.isArray(inventory)?inventory:[]).map(x=>String(x||'').trim()).filter(Boolean))]
  check(cdks.length<=5000&&cdks.every(x=>x.length<=200),'囤货 CDK 数量或长度超出限制')
  return {key,cost,costs,threshold,cdks}
}
export function openStore(path,key,make=adapter,login=gptLogin) {
  const db=new DatabaseSync(path)
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON")
  const run=(sql,...a)=>db.prepare(sql).run(...a)
  const one=(sql,...a)=>db.prepare(sql).get(...a)
  const all=(sql,...a)=>db.prepare(sql).all(...a)
  const encrypt=s=>{
    const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',key,iv)
    return Buffer.concat([iv,c.update(s,'utf8'),c.final(),c.getAuthTag()]).toString('base64')
  }
  const decrypt=s=>{
    if(!s)return ''
    const b=Buffer.from(s,'base64'),d=createDecipheriv('aes-256-gcm',key,b.subarray(0,12))
    d.setAuthTag(b.subarray(-16))
    return Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString()
  }
  db.exec("CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY,brand TEXT,contact TEXT,fx REAL,proof TEXT);" +
    "CREATE TABLE IF NOT EXISTS sources(id INTEGER PRIMARY KEY,name TEXT UNIQUE,kind TEXT,url TEXT,secret TEXT,enabled INTEGER DEFAULT 1);" +
    "CREATE TABLE IF NOT EXISTS goods(id INTEGER PRIMARY KEY,pid INTEGER REFERENCES sources(id),name TEXT,region TEXT,service TEXT,country TEXT,cap INTEGER,price INTEGER,fx REAL,enabled INTEGER DEFAULT 1,stock INTEGER,synced INTEGER);" +
    "CREATE TABLE IF NOT EXISTS cards(id INTEGER PRIMARY KEY,hash TEXT UNIQUE,tail TEXT,gid INTEGER REFERENCES goods(id),state TEXT DEFAULT 'fresh',created INTEGER,started INTEGER,expires INTEGER,ref TEXT,phone TEXT,cost INTEGER,sms TEXT,note TEXT,last INTEGER DEFAULT 0);" +
    "CREATE INDEX IF NOT EXISTS bystate ON cards(state,last);" +
    "CREATE TABLE IF NOT EXISTS auto_jobs(id INTEGER PRIMARY KEY,hash TEXT,cdk_tail TEXT,mode TEXT DEFAULT 'auto',status TEXT DEFAULT 'pending',total INTEGER DEFAULT 0,success INTEGER DEFAULT 0,fail INTEGER DEFAULT 0,created INTEGER,finished INTEGER);" +
    "CREATE TABLE IF NOT EXISTS auto_accounts(id INTEGER PRIMARY KEY,job_id INTEGER REFERENCES auto_jobs(id),account TEXT,type TEXT DEFAULT 'auto',status TEXT DEFAULT 'pending',sms_url TEXT,phone TEXT,code TEXT,result TEXT,created INTEGER,finished INTEGER,cost INTEGER DEFAULT 0);")
  run("INSERT OR IGNORE INTO settings(id,brand,contact,fx,proof) VALUES(1,'码屿','',7.2,?)",encrypt('mayu'))
  db.exec("CREATE TABLE IF NOT EXISTS entrance(id INTEGER PRIMARY KEY,slug TEXT NOT NULL);" +
    "INSERT OR IGNORE INTO entrance VALUES(1,'admin');" +
    "CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,expires INTEGER NOT NULL)")
  const slug=()=>one('SELECT slug FROM entrance').slug
  const settings=()=>one('SELECT brand,contact,notice,fx,auto_proxy,auto_proxy_type,auto_proxy_enabled,phone_verify,phone_service,phone_channel,phone_cap,phone_wait,phone_max,auto_concurrency,tools_concurrency,buy_url,tools_enabled,tools_cdk,tools_price,api_doc FROM settings')
  check(decrypt(one('SELECT proof FROM settings').proof)==='mayu','数据库密钥不匹配')
  // Existing installations may still have the retired test provider.
  db.exec(`UPDATE sources SET enabled=0 WHERE kind='demo';
    UPDATE goods SET enabled=0 WHERE pid IN (SELECT id FROM sources WHERE kind='demo');
    UPDATE cards SET state='void',phone=NULL,sms=NULL WHERE gid IN
      (SELECT id FROM goods WHERE pid IN (SELECT id FROM sources WHERE kind='demo'));`)
  function add(table,column){
    if(!all('PRAGMA table_info('+table+')').some(c=>c.name===column.split(' ')[0]))db.exec('ALTER TABLE '+table+' ADD COLUMN '+column)
  }
  add('goods','plan TEXT')
  add('cards','used INTEGER DEFAULT 0')
  add('cards','firstAt INTEGER')
  add('cards','revision INTEGER DEFAULT 0')
  add('cards','sale INTEGER')
  add('cards','cancelAt INTEGER')
  add('cards','extraDays INTEGER DEFAULT 0')
  add('goods','mode TEXT DEFAULT "manual"')
  add('goods','bind TEXT')
  add('cards','mode TEXT DEFAULT "manual"')
  add('settings','auto_proxy TEXT')
  add('settings','auto_proxy_type TEXT DEFAULT "dynamic"')
  add('settings','auto_proxy_enabled INTEGER DEFAULT 0')
  add('settings','phone_verify INTEGER DEFAULT 0')
  add('settings','phone_service TEXT')
  add('settings','phone_channel TEXT')
  add('settings','phone_cap TEXT')
  add('settings','phone_wait INTEGER DEFAULT 60')
  add('settings','phone_max INTEGER DEFAULT 5')
  add('settings','auto_concurrency INTEGER DEFAULT 3')
  add('settings','tools_concurrency INTEGER DEFAULT 3')
  add('settings','buy_url TEXT')
  add('auto_accounts','password TEXT')
  add('auto_accounts','secret TEXT')
  add('auto_accounts','tokens TEXT')
  add('auto_accounts','phone_no TEXT')
  add('auto_accounts','phone_attempts INTEGER DEFAULT 0')
  add('auto_accounts','code_tries INTEGER DEFAULT 0')
  add('auto_accounts','charged INTEGER DEFAULT 0')
  add('cards','exported INTEGER DEFAULT 0')
  add('auto_jobs','cdk_hash TEXT')
  add('auto_jobs','token TEXT')
  add('settings','tools_enabled INTEGER DEFAULT 0')
  add('settings','tools_cdk INTEGER DEFAULT 0')
  add('settings','tools_price INTEGER DEFAULT 0')
  add('settings','api_doc INTEGER DEFAULT 1')
  add('settings','notice TEXT')
  const appearance=openAppearance({db,one,all,run})
  add('settings','price_manual_min TEXT')
  add('settings','price_manual_max TEXT')
  add('settings','price_auto_min TEXT')
  add('settings','price_auto_max TEXT')
  // 价格区间改为按上游（供应商）单独设置：给 sources 加四列，并一次性把原来的全局区间复制到每个现有供应商
  if(!all('PRAGMA table_info(sources)').some(c=>c.name==='price_manual_min')){
    db.exec('ALTER TABLE sources ADD COLUMN price_manual_min TEXT')
    db.exec('ALTER TABLE sources ADD COLUMN price_manual_max TEXT')
    db.exec('ALTER TABLE sources ADD COLUMN price_auto_min TEXT')
    db.exec('ALTER TABLE sources ADD COLUMN price_auto_max TEXT')
    const g=one('SELECT price_manual_min,price_manual_max,price_auto_min,price_auto_max FROM settings WHERE id=1')||{}
    run('UPDATE sources SET price_manual_min=?,price_manual_max=?,price_auto_min=?,price_auto_max=?',g.price_manual_min||null,g.price_manual_max||null,g.price_auto_min||null,g.price_auto_max||null)
  }
  db.exec("CREATE TABLE IF NOT EXISTS tools_cards(id INTEGER PRIMARY KEY,hash TEXT UNIQUE,tail TEXT,name TEXT,total INTEGER DEFAULT 1,used INTEGER DEFAULT 0,price INTEGER DEFAULT 0,state TEXT DEFAULT 'active',note TEXT,created INTEGER,last INTEGER DEFAULT 0);CREATE TABLE IF NOT EXISTS tools_jobs(id INTEGER PRIMARY KEY,hash TEXT,token TEXT,cdk_hash TEXT,cdk_tail TEXT,kind TEXT,status TEXT DEFAULT 'pending',total INTEGER DEFAULT 0,success INTEGER DEFAULT 0,fail INTEGER DEFAULT 0,created INTEGER,finished INTEGER);CREATE TABLE IF NOT EXISTS tools_accounts(id INTEGER PRIMARY KEY,job_id INTEGER,kind TEXT,email TEXT,password TEXT,secret TEXT,sms_url TEXT,new_email TEXT,new_sms_url TEXT,status TEXT DEFAULT 'pending',step TEXT,result TEXT,created INTEGER,finished INTEGER)")
  db.exec("CREATE TABLE IF NOT EXISTS tools_orders(id INTEGER PRIMARY KEY,card_id INTEGER,revenue INTEGER DEFAULT 0,day TEXT,created INTEGER)")
  db.exec("UPDATE auto_jobs SET token=hash WHERE token IS NULL")
  db.exec("CREATE TABLE IF NOT EXISTS api_keys(id INTEGER PRIMARY KEY,name TEXT,key_hash TEXT UNIQUE,prefix TEXT,kind TEXT DEFAULT 'client',card_hash TEXT,gid INTEGER,status INTEGER DEFAULT 1,expires_at INTEGER,ip_whitelist TEXT,created INTEGER,last_used INTEGER,calls INTEGER DEFAULT 0);CREATE TABLE IF NOT EXISTS reseller_cards(id INTEGER PRIMARY KEY,key_id INTEGER,order_no TEXT,card_id INTEGER,tail TEXT,created INTEGER);CREATE UNIQUE INDEX IF NOT EXISTS reseller_order ON reseller_cards(key_id,order_no)")
  db.exec("CREATE TABLE IF NOT EXISTS phone_orders(id INTEGER PRIMARY KEY,job_id INTEGER,account_id INTEGER,pid INTEGER,ref TEXT,phone TEXT,country TEXT,service TEXT,cost INTEGER,cancel_at INTEGER,state TEXT,code TEXT,note TEXT,created INTEGER,finished INTEGER,last INTEGER DEFAULT 0,tries INTEGER DEFAULT 0)")
  add('phone_orders','order_id INTEGER')
  add('reseller_cards','hash TEXT')
  add('phone_orders','fx REAL')
  add('tools_accounts','code TEXT')
  add('tools_accounts','tokens TEXT')
  db.exec('CREATE INDEX IF NOT EXISTS phone_order_order ON phone_orders(order_id)')
  db.exec(`CREATE TABLE IF NOT EXISTS directories(pid INTEGER PRIMARY KEY,body TEXT,synced INTEGER);
    CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY,cid INTEGER REFERENCES cards(id),state TEXT,project TEXT,region TEXT,started INTEGER,finished INTEGER,ref TEXT,cost INTEGER,fx REAL,revenue INTEGER,spend INTEGER,day TEXT,note TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS one_open ON orders(cid) WHERE state IN ('buying','waiting','review');
    CREATE INDEX IF NOT EXISTS card_history ON orders(cid,id);
    CREATE INDEX IF NOT EXISTS order_day ON orders(day);
    CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY,day TEXT,amount INTEGER,note TEXT);
    BEGIN IMMEDIATE;
    UPDATE cards SET sale=(SELECT price FROM goods WHERE id=cards.gid) WHERE sale IS NULL;
    INSERT INTO orders(cid,state,project,region,started,finished,ref,cost,fx,revenue,spend,day,note)
    SELECT c.id,c.state,g.name,g.region,c.started,CASE WHEN c.state='done' THEN c.started END,c.ref,c.cost,g.fx,
      CASE WHEN c.state='done' THEN g.price END,CASE WHEN c.state='done' THEN round(c.cost*g.fx/10000) END,
      CASE WHEN c.state='done' THEN date(c.started/1000,'unixepoch','+8 hours') END,'旧版订单，收入日按取号日估算'
    FROM cards c JOIN goods g ON g.id=c.gid WHERE c.state NOT IN ('fresh','void') AND c.revision=0;
    UPDATE cards SET revision=1,used=CASE WHEN state='done' THEN 1 ELSE 0 END WHERE state NOT IN ('fresh','void') AND revision=0;
    UPDATE orders SET state='review',note='取号时服务重启，请核对账单' WHERE state='buying';
    COMMIT;`)
  run("UPDATE cards SET state='review',note='下单期间服务重启，请核对上游账单' WHERE state='buying'")
  add('sources','priority INTEGER DEFAULT 100')
  add('sources','balance REAL')
  add('sources','checked INTEGER')
  add('orders','pid INTEGER REFERENCES sources(id)')
  add('orders','provider TEXT')
  add('orders','card_tail TEXT')
  add('orders','svc TEXT')
  add('orders','ctry TEXT')
  add('orders','cancel_at INTEGER')
  add('orders','tries INTEGER DEFAULT 0')
  add('orders','last INTEGER DEFAULT 0')
  add('orders','phone TEXT')
  const billing=taskBilling({db,one,all,run,add})
  add('cards','switchAt INTEGER')
  add('cards','code_enc TEXT')
  db.exec("UPDATE orders SET card_tail=(SELECT tail FROM cards WHERE cards.id=orders.cid) WHERE card_tail IS NULL AND cid IS NOT NULL")
  db.exec(`UPDATE orders SET pid=(SELECT g.pid FROM cards c JOIN goods g ON g.id=c.gid WHERE c.id=orders.cid) WHERE pid IS NULL;
    UPDATE orders SET provider=(SELECT name FROM sources WHERE id=orders.pid) WHERE provider IS NULL;`)
  db.exec(`CREATE INDEX IF NOT EXISTS card_gid ON cards(gid);
    CREATE INDEX IF NOT EXISTS card_expires ON cards(expires);
    CREATE INDEX IF NOT EXISTS auto_acc_job ON auto_accounts(job_id,status);
    CREATE INDEX IF NOT EXISTS tools_acc_job ON tools_accounts(job_id,status);
    CREATE INDEX IF NOT EXISTS tools_job_status ON tools_jobs(status);
    CREATE INDEX IF NOT EXISTS tools_job_cdk ON tools_jobs(cdk_hash);
    CREATE INDEX IF NOT EXISTS phone_order_acc ON phone_orders(account_id,state);
    CREATE INDEX IF NOT EXISTS phone_order_state ON phone_orders(state,last);
    CREATE INDEX IF NOT EXISTS order_state_day ON orders(state,day);`)
  const registry=openDirectory({db,one,all,run})
  const source=id=>{
    const p=one('SELECT * FROM sources WHERE id=?',Number(id))
    check(p&&p.kind!=='demo','供应商不存在')
    return make({...p,secret:decrypt(p.secret)})
  }
  const projects=openProjects({db,one,all,run,registry})
  const catalogUnits=()=>[...projects.index().list,...registry.index().list.filter(x=>x.kind==='countries')]
  const listings=market({source,all,run,one,registry,projects})
  const accounting=openAccounting({db,one,all})
  const orders=openOrders({db,one,all,run,source,settings,listings,registry,encrypt,decrypt,check,accounting})
  // ---------- 自动接码/账号工具代理池 ----------
  const proxyHealth=new Map()
  function proxyList(){
    const row=one('SELECT auto_proxy,auto_proxy_enabled FROM settings WHERE id=1')
    return row?.auto_proxy_enabled?proxyPool(row.auto_proxy):[]
  }
  // 一号一 IP：按账号哈希固定节点，失败重试时依次换下一个；冷却中的节点跳过（全部冷却时退回全量）
  function proxyFor(pool,key,attempt=0){
    if(!pool.length)return null
    const now=Date.now()
    const live=pool.filter(u=>{const h=proxyHealth.get(u);return !h||!h.until||h.until<=now})
    const list=live.length?live:pool
    let h=0
    for(const ch of String(key||''))h=(h*31+ch.charCodeAt(0))>>>0
    return list[(h+attempt)%list.length]
  }
  function markProxy(url,ok,error){
    if(!url)return
    const h=proxyHealth.get(url)||{fails:0}
    if(ok){h.fails=0;h.until=0}
    else{h.fails=(h.fails||0)+1;if(h.fails>=3)h.until=Date.now()+5*60000}
    h.ok=!!ok;h.lastAt=Date.now();h.error=ok?'':String(error||'').slice(0,120)
    proxyHealth.set(url,h)
  }
  let probeBusy=false,probeAt=0
  async function proxyProbeAll(force=false){
    if(probeBusy||(!force&&Date.now()-probeAt<300000))return []
    probeBusy=true;probeAt=Date.now()
    try{
      const pool=proxyList()
      const out=[]
      for(const url of pool.slice(0,50)){
        const r=await proxyProbe(url)
        markProxy(url,r.ok,r.error)
        out.push({url,...r})
      }
      return out
    }finally{probeBusy=false}
  }
  function catalog({fees=false}={}){
    // Only the public page needs the printed card terms. Keep v1 and the private plan separate.
    const terms=fees?`,g.mode,g.plan IS NULL AS legacy,
      CASE WHEN g.plan IS NULL THEN 1 WHEN json_valid(g.plan) THEN json_extract(g.plan,'$.uses') END AS uses,
      CASE WHEN g.plan IS NULL THEN 'forever' WHEN json_valid(g.plan) THEN json_extract(g.plan,'$.validity') END AS validity,
      CASE WHEN json_valid(g.plan) THEN json_extract(g.plan,'$.days') END AS days`:''
    const products=all(`SELECT g.id,g.name,g.region,g.price,g.stock,g.synced${terms} FROM goods g LEFT JOIN sources p ON g.pid=p.id WHERE g.enabled=1 AND (g.pid IS NULL OR (p.kind!='demo' AND (g.plan IS NOT NULL OR p.enabled=1))) ORDER BY g.id DESC`)
    const {tools_enabled,tools_cdk}=settings()
    return {...appearance.catalog(),tools:{enabled:!!tools_enabled,cdk:!!tools_cdk},products}
  }
  // Aggregate only. The public endpoint is opt-in and never returns job identifiers.
  function resourceSummary(){
    return appearance.catalog().loadPanel?loadSnapshot():{enabled:false}
  }
  function loadSnapshot(){
    const pools=[autoStats(null),toolsStats(null)]
    const sum=k=>pools.reduce((n,p)=>n+p[k],0)
    const view=p=>({capacity:p.resources,used:p.inUse,free:p.free,queued:p.queued,waiting:p.needCode,confirm:p.confirm})
    return {enabled:true,at:Date.now(),capacity:sum('resources'),used:sum('inUse'),free:sum('free'),
      queued:sum('queued'),waiting:sum('needCode'),confirm:sum('confirm'),
      auto:view(pools[0]),tools:view(pools[1])}
  }
  const join=' FROM cards c JOIN goods g ON c.gid=g.id LEFT JOIN sources p ON p.id=g.pid '
  const cardUntilOf=(c,plan)=>{if(!plan||plan.validity==='forever')return null;const start=plan.validity==='issue'?c.created:c.firstAt;return start==null?null:start+(plan.days+Number(c.extraDays||0))*86400000}
  const CARD_VIEW={fresh:'待领取',buying:'分配中',waiting:'等待短信',done:'已接收',usedup:'已用完',expired:'已过期',review:'待核对',void:'已作废',refunded:'已退回次数'}
  function cardView(c,now){
    const plan=c.plan?JSON.parse(c.plan):null
    const total=plan?.uses||1,used=Number(c.used||0)
    const until=cardUntilOf(c,plan)
    let view=c.state
    if(!['void','refunded','review','buying','waiting'].includes(c.state)){
      if(until&&now>=until)view='expired'
      else if(used>=total)view='usedup'
      else view=c.state==='done'?'done':'fresh'
    }
    return {...c,mode:c.mode||'manual',total,used,until,view}
  }
  // Same view rules as cardView(), expressed in SQL so state filters and LIMIT/OFFSET run inside SQLite.
  const CARD_VIEW_SQL=`CASE
    WHEN c.state IN ('void','refunded','review','buying','waiting') THEN c.state
    WHEN json_extract(g.plan,'$.validity') IS NOT NULL AND json_extract(g.plan,'$.validity')<>'forever'
      AND (CASE json_extract(g.plan,'$.validity') WHEN 'issue' THEN c.created ELSE c.firstAt END) IS NOT NULL
      AND (CASE json_extract(g.plan,'$.validity') WHEN 'issue' THEN c.created ELSE c.firstAt END)+(coalesce(json_extract(g.plan,'$.days'),0)+coalesce(c.extraDays,0))*86400000<=?
      THEN 'expired'
    WHEN coalesce(c.used,0)>=coalesce(json_extract(g.plan,'$.uses'),1) THEN 'usedup'
    WHEN c.state='done' THEN 'done'
    ELSE 'fresh'
  END`
  const CARD_COLS='SELECT c.id,c.tail,c.state,c.used,c.revision,c.created,c.firstAt,c.started,c.expires,c.ref,c.cost,c.note,c.extraDays,c.mode,c.gid,g.name,g.region,g.fx,c.sale AS price,g.plan,p.name AS provider,p.kind'
  function cardWhere(b,now){
    const q=String(b.q||'').trim().slice(0,80).replace(/[_%]/g,'')
    let where=join+"WHERE (p.kind IS NULL OR p.kind!='demo')"
    const args=[]
    if(q){where+=' AND (c.tail LIKE ? OR c.tail LIKE ? OR g.name LIKE ? OR c.note LIKE ?)';const like='%'+q+'%';args.push(like,'%'+q.slice(-6)+'%',like,like)}
    if(Number(b.goods)){where+=' AND c.gid=?';args.push(Number(b.goods))}
    if(['auto','manual'].includes(b.mode)){where+=' AND coalesce(c.mode,g.mode)=?';args.push(b.mode)}
    if(b.state){where+=' AND ('+CARD_VIEW_SQL+')=?';args.push(now,String(b.state))}
    return {where,args}
  }
  function cardQuery(b){
    const now=Date.now()
    const {where,args}=cardWhere(b,now)
    return all(CARD_COLS+where+' ORDER BY c.id DESC',...args).map(c=>cardView(c,now))
  }
  function csvCell(v){
    let t=String(v??'')
    if(/^[=+\-@\t\r]/.test(t))t="'"+t
    return '"'+t.replace(/"/g,'""')+'"'
  }
  const beijing=t=>new Date(t+8*3600000).toISOString().slice(0,19).replace('T',' ')
  // 换密钥/配置前：该通道不能有未结束订单、待退号订单或待退款手机号（退款要用原配置）
  function checkSourceIdle(sid){
    const pending=config.pending(sid)
    check(!pending.orders,'请先处理该通道未结束的订单或待退号订单')
    check(!pending.phones,'该通道有等待中或待退款手机号，请先处理后再改')
  }
  // Dedicated projections keep delegated views independent of the full admin payload.
  function limitedOverview({view,from,to}){
    const base={brand:settings().brand,sources:[]}
    switch(view){
      case 'profile':return base
      case 'settings':return {...base,site:appearance.manage()}
      case 'audit':return {...base,events:all('SELECT id,at,category,ref,actor,subject,detail FROM settings_events ORDER BY id DESC LIMIT 1000')}
      case 'support':{
        const {contact,announcement,notice}=appearance.catalog()
        const counts=all("SELECT state,count(*) n FROM orders WHERE state IN ('review','to_refund','waiting') GROUP BY state")
        return {...base,contact,announcement,notice,counts:Object.fromEntries(counts.map(r=>[r.state,r.n]))}
      }
      case 'finance':{
        const data=accounting.report({from,to},'finance')
        return {...base,today:data.today,from:data.from,to:data.to,summary:data.summary,breakdown:data.breakdown,
          snapshot:data.snapshot,periods:data.periods,reconcile:data.reconcile,reductions:data.reductions,origins:data.origins,
          expenses:data.expenses.map(({day,amount})=>({day,amount}))}
      }
      default:throw new Problem('无权查看该页面')
    }
  }
  function admin(action,b,nested=false) {
    const id=Number(b.id)
    switch(action) {
      case 'financeLines':return accounting.lines(b)
      case 'reviewDetail':return reviews.detail(b)
      case 'reviewRecord':return reviews.record(b)
      case 'resourceStatus':return {...loadSnapshot(),exceptions:reviews.counts()}
      case 'siteConfig':return appearance.manage()
      case 'saveSite':return orderTxn(()=>appearance.save(b))
      case 'exchangeRate':{
        const fx=decimal(b.fx,10000)
        check(fx>0,'请填写正数汇率')
        check(run('UPDATE settings SET fx=? WHERE id=1 AND fx=?',fx,Number(b.previous)).changes===1,'汇率已变更，请刷新后核对')
        return {fx:settings().fx}
      }
      case 'overview': {
        if(b.view==='maintenance')return {brand:settings().brand,sources:[],maintenance:maintenance.overview(),active:active()}
        if(b.view==='exceptions')return {brand:settings().brand,sources:[],desk:reviews.list(b)}
        if(b.view==='finance')return {brand:settings().brand,sources:[],...accounting.report(b,'finance')}
        if(b.view==='members')return {brand:settings().brand,sources:[],members:team.list()}
        if(['audit','support','profile'].includes(b.view))return limitedOverview(b)
        if(b.view==='settings')return {brand:settings().brand,slug:slug(),site:appearance.manage(),sources:[]}
        const size=[10,20,50,100].includes(+b.size)?+b.size:20
        const offset=Number.isInteger(+b.page)&&b.page>0&&b.page<=1e7?(b.page-1)*size:0
        const q=String(b.q||'').trim().slice(0,80).replace(/[_%]/g,'')
        const state=String(b.state||'')
        const view=String(b.view||'')
        const want=(...names)=>!view||names.includes(view)
        const out={...settings(),slug:slug(),strategy:registry.strategy(),
          proxyNodes:!view||view==='business'?proxyList().map(url=>{const h=proxyHealth.get(url)||{};return {url,ok:h.ok??null,error:h.error||'',lastAt:h.lastAt||0,fails:h.fails||0}}):[],
          sources:view==='business'?[]:all("SELECT id,name,kind,url,enabled,priority,balance,checked,synced,secret,price_manual_min,price_manual_max,price_auto_min,price_auto_max FROM sources LEFT JOIN directories ON pid=id WHERE kind!='demo' ORDER BY priority,id").map(s=>{
            const {secret,...rest}=s
            if(s.kind!=='haha'||view&&view!=='sources')return rest
            let cfg={}
            try{cfg=JSON.parse(decrypt(s.secret))||{}}catch{}
            return {...rest,haha:{cost:cfg.cost||'',costs:cfg.costs||{},threshold:cfg.threshold??20,cdks:Array.isArray(cfg.cdks)?cfg.cdks:[]}}
          })}
        if(view==='sources'||view==='business'||view==='tools')out.versions=config.versions()
        if(view==='sources'){
          const rows=config.suppliers()
          for(const source of out.sources){
            const {version,projects,goods,orders,phones}=rows.get(source.id)
            source.revision=version
            source.impact={projects,goods,orders,phones}
          }
        }
        if(view==='business'){
          out.effective={fixed:one('SELECT count(*) n FROM goods WHERE plan IS NULL').n,
            networkCount:proxyPool(out.auto_proxy).length,auto:autoConcurrency(),tools:toolsConcurrency()}
        }
        if(view==='home')out.resources={...loadSnapshot(),exceptions:reviews.counts()}
        if(want('goods','api','cards'))out.goods=all("SELECT * FROM goods WHERE pid IS NULL OR pid IN (SELECT id FROM sources WHERE kind!='demo') ORDER BY id DESC").map(g=>({...g,plan:JSON.parse(g.plan)}))
        if(want('home','orders'))Object.assign(out,orders.report(b,{args:['%'+q.slice(-6),'%'+q+'%',state,state],size,offset,view}))
        if(want('home','cards')){
          const now=Date.now()
          const {where,args}=cardWhere(b,now)
          out.cardCount=one('SELECT count(*) n'+where,...args).n
          out.cards=all(CARD_COLS+where+' ORDER BY c.id DESC LIMIT ? OFFSET ?',...args,size,offset).map(c=>cardView(c,now))
        }
        if(want('tools')){
          out.toolsCards=all('SELECT id,tail,name,total,used,price,state,created,last FROM tools_cards ORDER BY id DESC LIMIT 500')
          out.toolsJobs=all('SELECT id,cdk_tail,kind,status,total,success,fail,created,finished FROM tools_jobs ORDER BY id DESC LIMIT 100')
        }
        if(want('api'))out.apiKeys=apiKeyList()
        return out
      }
      case 'units':return catalogUnits()
      case 'library':return projects.library(b)
      case 'project':return projects.save(b)
      case 'publish':return projects.toggle(b)
      case 'unit':return registry.manage(b)
      case 'quotes':return listings.quotes(field(b.service,24),!!b.force)
      case 'strategy':{
        check(['priority','cost'].includes(b.strategy),'请选择分配策略')
        run('UPDATE routing SET strategy=?',b.strategy)
        registry.invalidate()
        break
      }
      case 'directory':return listings.directory(id,!!b.force)
      case 'prices':{
        check(/^[\w-]{1,24}$/.test(b.service),'请选择项目')
        return listings.prices(id,b.service,!!b.force)
      }
      case 'expense':{
        check(['number','string'].includes(typeof b.amount)&&/^\d+(\.\d{1,2})?$/.test(String(b.amount)),'支出金额最多保留两位小数')
        const amount=Math.round(decimal(b.amount,999999)*100)
        const date=typeof b.day==='string'&&/^\d{4}-\d\d-\d\d$/.test(b.day)?Date.parse(b.day):NaN
        check(amount>0&&Number.isFinite(date)&&chinaDay(date)===b.day&&b.day<=chinaDay(Date.now()),'请检查日期与支出')
        run('INSERT INTO expenses(day,amount,note) VALUES(?,?,?)',b.day,amount,field(b.note,80))
        break
      }
      case 'entrance':{
        const path=field(b.slug,49).replace(/^\//,'')
        check(/^[A-Za-z0-9_-]{3,48}$/.test(path)&&!/^(api|health|auto|tools|api-doc)$/i.test(path),'请输入 3 至 48 位字母、数字、短横线或下划线，不能与公共页面或系统入口重名')
        if(path!==slug())orderTxn(()=>{
          run('UPDATE entrance SET slug=? WHERE id=1',path)
          db.exec('DELETE FROM sessions; DELETE FROM member_sessions')
        })
        return {slug:path}
      }
      case 'settings':{
        const section=String(b.section||'all')
        check(['all','basic','proxy','phone','concurrency','apiDoc'].includes(section),'设置分类无效')
        // 先全部校验、再在一个事务里写入：合并提交时不会出现前序字段已生效、后序校验失败的部分写入
        const applySettings=()=>{
        if(section==='apiDoc'){
          run('UPDATE settings SET api_doc=? WHERE id=1',b.api_doc?1:0)
        }
        if(section==='all'||section==='basic'){
          const fx=decimal(b.fx,10000)
          const contact=typeof b.contact==='string'?b.contact.trim():''
          const notice=typeof b.notice==='string'?b.notice.trim():''
          check(fx>0 && contact.length<=300 && notice.length<=300,'请检查汇率、联系方式或购买说明')
          const buyUrl=typeof b.buy_url==='string'?b.buy_url.trim():''
          check(buyUrl.length<=500,'购买链接过长')
          if(buyUrl){
            let u
            try{u=new URL(buyUrl)}catch{throw new Problem('购买链接格式有误，示例 https://example.com/buy')}
            check(['http:','https:'].includes(u.protocol),'购买链接仅支持 http 或 https')
          }
          run('UPDATE settings SET brand=?,contact=?,notice=?,fx=?,buy_url=?',field(b.brand,16),contact,notice,fx,buyUrl)
          // 只有显式带上 api_doc 才改文档开关，避免只改站点信息时把它覆盖成关闭
          if(b.api_doc!==undefined)run('UPDATE settings SET api_doc=?',b.api_doc?1:0)
        }
        if(['all','basic','apiDoc'].includes(section))appearance.record('legacy')
        if(section==='all'||section==='proxy'){
          const lines=proxyPool(b.auto_proxy)
          check(lines.length<=100,'代理节点最多 100 个')
          for(const line of lines){
            check(line.length<=300,'单个代理地址过长')
            let u
            try{u=new URL(line)}catch{throw new Problem('代理地址格式有误，示例 http://user:pass@ip:port 或 socks5://user:pass@ip:port')}
            check(PROXY_PROTOCOLS.includes(u.protocol),'代理地址仅支持 http 或 socks5')
          }
          const proxy=lines.join('\n')
          check(proxy.length<=20000,'代理地址过长')
          const proxyType=['dynamic','static'].includes(b.auto_proxy_type)?b.auto_proxy_type:'dynamic'
          const proxyEnabled=b.auto_proxy_enabled?1:0
          run('UPDATE settings SET auto_proxy=?,auto_proxy_type=?,auto_proxy_enabled=?',proxy,proxyType,proxyEnabled)
        }
        if(section==='all'||section==='phone'){
          const phoneVerify=b.phone_verify?1:0
          const phoneService=typeof b.phone_service==='string'?b.phone_service.trim().slice(0,24):''
          const phoneChannel=PHONE_CHANNELS.includes(b.phone_channel)?b.phone_channel:'code'
          const phoneWait=Math.max(10,Math.min(600,Math.round(Number(b.phone_wait)||60)))
          const phoneMax=Math.max(1,Math.min(200,Math.round(Number(b.phone_max)||5)))
          run('UPDATE settings SET phone_verify=?,phone_service=?,phone_channel=?,phone_wait=?,phone_max=?',phoneVerify,phoneService,phoneChannel,phoneWait,phoneMax)
        }
        if(section==='all'||section==='concurrency'){
          run('UPDATE settings SET auto_concurrency=?,tools_concurrency=?',clampConc(b.auto_concurrency,3),clampConc(b.tools_concurrency,3))
        }
        }
        if(nested)applySettings()
        else orderTxn(applySettings)
        break
      }
      case 'phones':{
        return all(`SELECT o.*,coalesce(h.name,s.name) provider FROM phone_orders o LEFT JOIN sources s ON s.id=o.pid LEFT JOIN phone_supplier_history h ON h.record=o.id ORDER BY o.id DESC LIMIT 500`)
      }
      case 'phoneRetry':{
        phoneRefundProcess(true).catch(()=>{})
        return {ok:true}
      }
      case 'source':{
        const name=field(b.name),kind=b.kind
        check(['grizzly','compatible','haha'].includes(kind),'请选择供应商类型')
        const url=kind==='grizzly'?grizzly:endpoint(b.url)
        const priority=Number(b.priority??100)
        check(Number.isInteger(priority)&&priority>0&&priority<=9999,'优先级应为 1 至 9999 的整数')
        check(!one('SELECT id FROM sources WHERE name=? AND id!=?',name,id||0),'供应商名称重复')
        const old=id?one('SELECT * FROM sources WHERE id=?',id):null
        // 按上游单独设置的价格区间（美元，留空不限）：未提交的字段保留原值
        const usd=(v,label)=>{if(v==null)return null;const x=String(v).trim();if(!x)return null;try{dollars(x)}catch{throw new Problem(label+'格式有误，示例 0.25')}return x}
        const keep=(key,label)=>b[key]===undefined?(old?old[key]??null:null):usd(b[key],label)
        const pmMin=keep('price_manual_min','手动接码最低价'),pmMax=keep('price_manual_max','手动接码最高价')
        const paMin=keep('price_auto_min','自动接码最低价'),paMax=keep('price_auto_max','自动接码最高价')
        if(pmMin&&pmMax&&dollars(pmMin)>dollars(pmMax))throw new Problem('手动接码价格下限不能高于上限')
        if(paMin&&paMax&&dollars(paMin)>dollars(paMax))throw new Problem('自动接码价格下限不能高于上限')
        if(kind==='haha'){
          check(!id||(old&&old.kind==='haha'&&old.url===url),'更换平台或地址请新建供应商')
          let prev={}
          if(old){try{prev=JSON.parse(decrypt(old.secret))||{}}catch{}}
          const cfg=hahaConfig(b.secret,prev)
          const keyChanged=!old||cfg.key!==prev.key
          if(old&&keyChanged)checkSourceIdle(id)
          if(old){
            run('UPDATE sources SET name=?,priority=?,secret=?,price_manual_min=?,price_manual_max=?,price_auto_min=?,price_auto_max=? WHERE id=?',name,priority,encrypt(JSON.stringify(cfg)),pmMin,pmMax,paMin,paMax,id)
            if(keyChanged)run('UPDATE sources SET balance=NULL,checked=NULL WHERE id=?',id)
            listings.invalidate(id)
          }else{
            run('INSERT INTO sources(name,kind,url,secret,priority,price_manual_min,price_manual_max,price_auto_min,price_auto_max) VALUES(?,?,?,?,?,?,?,?,?)',name,kind,url,encrypt(JSON.stringify(cfg)),priority,pmMin,pmMax,paMin,paMax)
          }
          registry.invalidate()
          return one('SELECT id FROM sources WHERE name=?',name)
        }
        if(id){
          check(old&&old.kind===kind&&old.url===url,'更换平台或地址请新建供应商')
          if(b.secret){
            checkSourceIdle(id)
            run('UPDATE sources SET secret=?,balance=NULL,checked=NULL WHERE id=?',encrypt(field(b.secret,512)),id)
            listings.invalidate(id)
          }
          run('UPDATE sources SET name=?,priority=?,price_manual_min=?,price_manual_max=?,price_auto_min=?,price_auto_max=? WHERE id=?',name,priority,pmMin,pmMax,paMin,paMax,id)
        }else{
          run('INSERT INTO sources(name,kind,url,secret,priority,price_manual_min,price_manual_max,price_auto_min,price_auto_max) VALUES(?,?,?,?,?,?,?,?,?)',name,kind,url,encrypt(field(b.secret,512)),priority,pmMin,pmMax,paMin,paMax)
        }
        registry.invalidate()
        return one('SELECT id FROM sources WHERE name=?',name)
      }
      case 'manual':{
        const plan=JSON.parse(one('SELECT plan FROM goods WHERE id=?',id)?.plan||'null')
        check(plan,'仅次数套餐支持切换手选')
        run('UPDATE goods SET plan=? WHERE id=?',JSON.stringify({...plan,manual:!plan.manual}),id)
        break
      }
      case 'reconcile':{
        // 对账：每张卡已用次数 vs 账本收入单笔数；自动作业成功数 vs done 明细数
        const cards=all("SELECT c.id,c.tail,c.used,(SELECT count(*) FROM orders o WHERE o.cid=c.id AND o.state IN ('done','charged')) n FROM cards c").filter(c=>Number(c.used)!==Number(c.n))
        const jobs=all("SELECT j.id,j.success,j.fail,(SELECT count(*) FROM auto_accounts a WHERE a.job_id=j.id AND a.status='done') done FROM auto_jobs j").filter(j=>Number(j.success)!==Number(j.done))
        return {ok:!cards.length&&!jobs.length,cards:cards.slice(0,100),jobs:jobs.slice(0,100)}
      }
      case 'proxyCheck':return proxyProbeAll(true)
      case 'balance':{
        const revision=config.revision('source',id)
        const api=source(id)
        return api.balance().then(async balance=>{
          const out={balance}
          if(typeof api.wallets==='function'){try{out.wallets=await api.wallets()}catch{}}
          // Both remote reads must belong to the current configuration.
          orderTxn(()=>{
            check(config.revision('source',id)===revision,'供应商配置已变更，已丢弃旧余额')
            run('UPDATE sources SET balance=?,checked=? WHERE id=?',balance,Date.now(),id)
          })
          return out
        })
      }
      case 'quote':return source(b.pid).quote(serviceOf(b))
      case 'sync':{
        const g=one('SELECT * FROM goods WHERE id=?',id)
        check(g,'找不到商品')
        return source(g.pid).quote(g).then(q=>{
          run('UPDATE goods SET stock=?,synced=? WHERE id=?',q.cost<=g.cap?q.stock:0,Date.now(),id)
          return q
        })
      }
      case 'plan':{
        const pid=b.pid==null?null:Number(b.pid),fx=settings().fx,plan=planDetails(b,fx)
        const mode=b.mode==='auto'?'auto':'manual'
        // 卡种可绑定一条上游（供应商 pid，或 haha 的 pid:渠道）：绑定后只用这条上游的号
        const bind=String(b.bind||'').trim()
        check(!bind||/^\d+(:[a-z0-9_]{1,40})?$/i.test(bind),'绑定上游格式有误')
        if(bind){
          const [bp,bc]=bind.split(':')
          const src=one("SELECT id,kind FROM sources WHERE id=? AND enabled=1 AND kind!='demo'",Number(bp))
          check(src,'绑定的上游不存在或已停用')
          check(!bc||src.kind==='haha','只有 haha 通道可以绑定具体渠道')
        }
        if(pid!==null)check(one("SELECT id FROM sources WHERE id=? AND enabled=1 AND kind!='demo'",pid),'请选择已启用的供应商')
        else for(const kind of ['services','countries']){
          const allowed=new Set(catalogUnits().filter(u=>u.kind===kind&&u.enabled).map(u=>u.code))
          check(plan[kind].every(code=>allowed.has(code)),'项目或国家已变更，请重新选择')
        }
        // 采购上限取各上游自己的价格区间上限（留空=不限）：有上限时校验整卡售价高于上限
        const caps=all("SELECT price_"+mode+"_max m FROM sources WHERE kind!='demo' AND coalesce(price_"+mode+"_max,'')<>''").map(r=>{try{return dollars(String(r.m))}catch{return 0}})
        const cap=caps.length?Math.max(...caps):0
        const price=Math.round(decimal(b.price,999999)*100)
        if(cap)check(price>cap*fx/10000*plan.uses,'整卡售价须高于采购上限乘以次数的折算成本')
        return {id:run('INSERT INTO goods(pid,name,region,service,country,cap,price,fx,plan,mode,bind) VALUES(?,?,?,?,?,?,?,?,?,?,?)',pid,field(b.name),plan.uses+' 次','','',cap,price,fx,JSON.stringify(plan),mode,bind||null).lastInsertRowid}
      }
      case 'createCards':{
        db.exec('BEGIN IMMEDIATE')
        try{
          const plan=admin('plan',{...b,pid:null})
          const result=admin('issue',{id:plan.id,count:b.count},true)
          db.exec('COMMIT')
          return result
        }catch(e){db.exec('ROLLBACK');throw e}
      }
      case 'goods': {
        const pid=Number(b.pid),{service,country}=serviceOf(b),cap=dollars(b.cap),price=Math.round(decimal(b.price,999999)*100),fx=settings().fx
        check(one("SELECT id FROM sources WHERE id=? AND enabled=1 AND kind!='demo'",pid),'请选择已启用的正式供应商')
        check(cap>0 && price>Math.ceil(cap*fx/10000),'售价须高于采购上限折算成本，请留出利润')
        run('INSERT INTO goods(pid,name,region,service,country,cap,price,fx) VALUES(?,?,?,?,?,?,?,?)',pid,field(b.name),field(b.region,20),service,country,cap,price,fx)
        break
      }
      case 'toggle':{
        const table=b.type==='goods'?'goods':'sources'
        check(table==='goods'?one("SELECT id FROM goods WHERE id=? AND (pid IS NULL OR pid IN (SELECT id FROM sources WHERE kind!='demo'))",id):
          one("SELECT id FROM sources WHERE id=? AND kind!='demo'",id),'记录不存在')
        run('UPDATE '+table+' SET enabled=1-enabled WHERE id=?',id)
        registry.invalidate()
        break
      }
      case 'deleteGoods':{
        const ids=Array.isArray(b.ids)?[...new Set(b.ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))]:[Number(b.id)].filter(n=>Number.isSafeInteger(n)&&n>0)
        check(ids.length>0&&ids.length<=500,'请选择要删除的卡种')
        let deleted=0;const blocked=[]
        db.exec('BEGIN IMMEDIATE')
        try{
          for(const gid of ids){
            const g=one('SELECT id,name,enabled FROM goods WHERE id=?',gid)
            if(!g){blocked.push({id:gid,reason:'记录不存在'});continue}
            if(g.enabled){blocked.push({id:gid,name:g.name,reason:'请先下架该卡种'});continue}
            const n=one('SELECT count(*) n FROM cards WHERE gid=?',gid).n
            if(n){blocked.push({id:gid,name:g.name,reason:'仍有 '+n+' 张 CDK，请先处理'});continue}
            run('DELETE FROM goods WHERE id=?',gid)
            deleted++
          }
          db.exec('COMMIT')
        }catch(e){db.exec('ROLLBACK');throw e}
        registry.invalidate()
        return {ok:true,deleted,blocked}
      }
      case 'issue':{
        check(one("SELECT g.id FROM goods g LEFT JOIN sources p ON p.id=g.pid WHERE g.id=? AND g.enabled=1 AND (g.pid IS NULL OR g.plan IS NOT NULL OR p.enabled=1)",id),'该商品或供应商已停用')
        const count=Number(b.count)
        check(Number.isInteger(count)&&count>=1&&count<=100,'每次可生成 1 至 100 张')
        const codes=[]
        const g=one('SELECT * FROM goods WHERE id=?',id)
        const sale=b.sale!=null&&b.sale!==''?Math.round(decimal(b.sale,999999)*100):g.price
        check(sale>0,'整卡售价必须大于零')
        if(!nested)db.exec('BEGIN IMMEDIATE')
        try{
          for(let i=0;i<count;i++){
            const code='MY-'+randomBytes(15).toString('hex').toUpperCase().match(/.{6}/g).join('-')
            run('INSERT INTO cards(hash,tail,gid,created,sale,mode,code_enc) VALUES(?,?,?,?,?,?,?)',codeHash(code),code.slice(-6),id,Date.now(),sale,g.mode,encrypt(code))
            codes.push(code)
          }
          if(!nested)db.exec('COMMIT')
        }catch(e){if(!nested)db.exec('ROLLBACK');throw e}
        return {codes}
      }
      case 'extend':{
        const g=one('SELECT c.id,c.state,g.plan FROM cards c JOIN goods g ON g.id=c.gid WHERE c.id=?',id)
        check(g,'找不到此卡')
        const plan=g.plan?JSON.parse(g.plan):null
        check(plan&&plan.validity!=='forever','永久有效的卡片无需延期')
        check(g.state!=='void','已作废的卡片不能延期')
        const days=Number(b.days)
        check(Number.isInteger(days)&&days>=1&&days<=3650,'延期天数应为 1 至 3650')
        run('UPDATE cards SET extraDays=coalesce(extraDays,0)+? WHERE id=?',days,id)
        return {ok:true,days}
      }
      case 'voidCards':{
        const ids=Array.isArray(b.ids)?[...new Set(b.ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))]:[]
        check(ids.length>0&&ids.length<=500,'请选择要作废的 CDK')
        let done=0,skipped=0
        db.exec('BEGIN IMMEDIATE')
        try{
          for(const cid of ids){
            const c=one('SELECT id,state,hash FROM cards WHERE id=?',cid)
            if(!c||c.state==='void'||['buying','waiting','review'].includes(c.state)){skipped++;continue}
            if(one("SELECT 1 FROM auto_jobs WHERE cdk_hash=? AND status IN ('pending','running') LIMIT 1",c.hash)){skipped++;continue}
            run("UPDATE cards SET state='void',phone=NULL,sms=NULL,note='商家批量作废' WHERE id=?",cid)
            done++
          }
          db.exec('COMMIT')
        }catch(e){db.exec('ROLLBACK');throw e}
        return {ok:true,done,skipped}
      }
      case 'deleteCards':{
        const ids=Array.isArray(b.ids)?[...new Set(b.ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))]:[]
        check(ids.length>0&&ids.length<=500,'请选择要删除的 CDK')
        let deleted=0;const blocked=[]
        db.exec('BEGIN IMMEDIATE')
        try{
          for(const cid of ids){
            const c=one('SELECT c.id,c.tail,c.state,c.hash,c.used FROM cards c WHERE c.id=?',cid)
            if(!c){blocked.push({id:cid,reason:'记录不存在'});continue}
            const voided=c.state==='void'
            if(!voided&&(c.used>0||one('SELECT 1 FROM orders WHERE cid=? LIMIT 1',cid)))
              {blocked.push({id:cid,tail:c.tail,reason:'已有核销记录，只能作废'});continue}
            if(['buying','waiting','review'].includes(c.state))
              {blocked.push({id:cid,tail:c.tail,reason:'订单进行中，不能删除'});continue}
            if(one("SELECT 1 FROM auto_jobs WHERE cdk_hash=? AND status IN ('pending','running') LIMIT 1",c.hash))
              {blocked.push({id:cid,tail:c.tail,reason:'有自动接码任务进行中，不能删除'});continue}
            if(one('SELECT 1 FROM reseller_cards WHERE card_id=? LIMIT 1',cid))
              {blocked.push({id:cid,tail:c.tail,reason:'已通过发卡网售出，不能删除'});continue}
            if(voided)run('UPDATE orders SET cid=NULL,card_tail=coalesce(card_tail,?) WHERE cid=?',c.tail,cid)
            run('DELETE FROM cards WHERE id=?',cid)
            deleted++
          }
          db.exec('COMMIT')
        }catch(e){db.exec('ROLLBACK');throw e}
        return {ok:true,deleted,blocked}
      }
      case 'toggleMany':{
        const table=b.type==='sources'?'sources':'goods'
        const ids=Array.isArray(b.ids)?[...new Set(b.ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))]:[]
        check(ids.length>0&&ids.length<=500,'请选择要操作的条目')
        const enabled=b.enabled===true?1:0
        let done=0
        if(!nested)db.exec('BEGIN IMMEDIATE')
        try{
          for(const id of ids){
            const ok=table==='goods'
              ?one("SELECT id FROM goods WHERE id=? AND (pid IS NULL OR pid IN (SELECT id FROM sources WHERE kind!='demo'))",id)
              :one("SELECT id FROM sources WHERE id=? AND kind!='demo'",id)
            if(!ok)continue
            run('UPDATE '+table+' SET enabled=? WHERE id=?',enabled,id)
            done++
          }
          if(!nested)db.exec('COMMIT')
        }catch(e){if(!nested)db.exec('ROLLBACK');throw e}
        registry.invalidate()
        return {ok:true,done}
      }
      case 'exportOrders':{
        const allRows=orders.exportRows(b)
        const rows=allRows.slice(0,5000)
        const header=['订单号','CDK 尾号','卡种','状态','项目','地区','供应商','号码','上游单号','开始时间','结束时间','上游报价（美元）','汇率','核销收入（元）','采购成本（元）','备注']
        const lines=rows.map(r=>[
          r.id,r.tail||'',r.name||'',r.state||'',r.project||'',r.region||'',r.provider||'',r.phone?(()=>{try{return decrypt(r.phone)}catch{return ''}})():'',r.ref||'',
          r.started?beijing(r.started):'',r.finished?beijing(r.finished):'',
          r.cost==null?'':(r.cost/1e6).toFixed(4),r.fx??'',r.revenue==null?'':(r.revenue/100).toFixed(2),
          r.spend==null?'':(r.spend/100).toFixed(2),r.note||''
        ].map(csvCell).join(','))
        return {count:rows.length,total:allRows.length,truncated:allRows.length>5000,csv:'\uFEFF'+header.map(csvCell).join(',')+'\r\n'+lines.join('\r\n')+'\r\n'}
      }
      case 'exportCards':{
        const rows=cardQuery(b).filter(c=>!b.state||c.view===b.state)
        const header=['尾号','卡种','模式','已用次数','总次数','状态','售价（元）','生成时间','首次取号','到期时间','备注']
        const lines=rows.map(c=>[c.tail,c.name,c.mode==='auto'?'自动':'手动',c.used,c.total,CARD_VIEW[c.view]||c.view,(c.price/100).toFixed(2),beijing(c.created),c.firstAt?beijing(c.firstAt):'',c.until?beijing(c.until):'永久',c.note||''].map(csvCell).join(','))
        return {count:rows.length,csv:'\uFEFF'+header.map(csvCell).join(',')+'\r\n'+lines.join('\r\n')+'\r\n'}
      }
      case 'cardCode':{
        const c=one('SELECT code_enc,tail FROM cards WHERE id=?',id)
        check(c,'记录不存在')
        check(c.code_enc,'旧卡无法还原完整卡密（仅存哈希）')
        return {code:decrypt(c.code_enc)}
      }
      case 'exportCodes':{
        // 已通过发卡网发出、或正在自动接码在途的卡不导出；导出未使用的卡后标记已出库，发卡网不再重复发出
        const rows=cardQuery(b).filter(c=>!b.state||c.view===b.state)
          .filter(c=>!one('SELECT 1 FROM reseller_cards WHERE card_id=? LIMIT 1',c.id))
          .filter(c=>!one("SELECT 1 FROM auto_accounts a JOIN auto_jobs j ON j.id=a.job_id JOIN cards c2 ON c2.hash=j.cdk_hash WHERE c2.id=? AND j.status IN ('pending','running') AND a.status IN ('pending','processing','confirm','need_code') LIMIT 1",c.id))
        const total=rows.length
        const lines=[];let skipped=0
        for(const c of rows.slice(0,5000)){
          const r=one('SELECT code_enc FROM cards WHERE id=?',c.id)
          if(r&&r.code_enc){
            lines.push(decrypt(r.code_enc))
            if(c.state==='fresh'&&Number(c.used)===0)run('UPDATE cards SET exported=1 WHERE id=?',c.id)
          }else skipped++
        }
        return {count:lines.length,skipped,total,truncated:total>5000,txt:lines.join('\n')+(lines.length?'\n':'')}
      }
      case 'toolsSettings':{
        const enabled=b.enabled?1:0,cdk=b.cdk?1:0
        const price=Math.round(decimal(b.price,999999)*100)
        check(price>=0,'请检查价格')
        run('UPDATE settings SET tools_enabled=?,tools_cdk=?,tools_price=? WHERE id=1',enabled,cdk,price)
        return {ok:true,enabled:!!enabled,cdk:!!cdk,price}
      }
      case 'toolsIssue':{
        const name=field(b.name||'账号工具卡',40)
        const count=Number(b.count)
        check(Number.isInteger(count)&&count>=1&&count<=100,'每次可生成 1 至 100 张')
        const uses=Number(b.uses)
        check(Number.isInteger(uses)&&uses>=1&&uses<=10000,'次数请填写 1 到 10000 的整数')
        const price=Math.round(decimal(b.price,999999)*100)
        const codes=[]
        db.exec('BEGIN IMMEDIATE')
        try{
          for(let i=0;i<count;i++){
            const code='TK-'+randomBytes(15).toString('hex').toUpperCase().match(/.{6}/g).join('-')
            run('INSERT INTO tools_cards(hash,tail,name,total,used,price,state,created,last) VALUES(?,?,?,?,0,?,?,?,0)',codeHash(code),code.slice(-6),name,uses,price,'active',Date.now())
            codes.push(code)
          }
          db.exec('COMMIT')
        }catch(e){db.exec('ROLLBACK');throw e}
        return {codes}
      }
      case 'toolsVoid':{
        const ids=Array.isArray(b.ids)?[...new Set(b.ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))]:[]
        check(ids.length>0&&ids.length<=500,'请选择要作废的 CDK')
        let done=0
        for(const cid of ids)done+=Number(run("UPDATE tools_cards SET state='void' WHERE id=? AND state='active'",cid).changes||0)
        return {ok:true,done}
      }
      case 'resolve':return orders.resolve(id,b)
      case 'apiKey':return apiKeyCreate(b)
      case 'apiKeyToggle':{
        const k=one('SELECT id,status FROM api_keys WHERE id=?',id)
        check(k,'密钥不存在')
        run('UPDATE api_keys SET status=1-status WHERE id=?',id)
        return {ok:true}
      }
      case 'apiKeyDelete':{
        run('DELETE FROM api_keys WHERE id=?',id)
        return {ok:true}
      }
      default:throw new Problem('接口不存在')
    }
    return {ok:true}
  }
  let claiming=0
  async function redeemHash(hash,b){
    if(b.claim)claiming++
    try{return await orders.redeem(hash,b)}
    finally{if(b.claim)claiming--}
  }
  async function redeem(b){return redeemHash(codeHash(field(b.code,80)),b)}
  async function autoValidate(b){return autoValidateHash(codeHash(field(b.code,80)))}
  async function autoValidateHash(hash){
    const card=one(`SELECT c.*,g.name,g.region,g.price,g.mode,g.plan FROM cards c JOIN goods g ON g.id=c.gid WHERE c.hash=?`,hash)
    check(card&&card.state!=='void','兑换码无效或已停用')
    const now=Date.now()
    const plan=card.plan?JSON.parse(card.plan):null
    const total=plan?.uses||1
    check(card.mode==='auto','此 CDK 为手动模式，无法用于自动接码')
    const until=cardUntilOf(card,plan)
    check(until==null||until>now,'卡片已过期')
    check(card.used<total,'次数已用完')
    const busy=one(`SELECT count(*) n FROM auto_accounts a JOIN auto_jobs j ON j.id=a.job_id WHERE j.cdk_hash=? AND j.status IN ('pending','running') AND a.status IN ('pending','processing','confirm','need_code')`,hash).n
    return {name:card.name,tail:card.tail,mode:card.mode,used:card.used,total,inflight:busy,expires:until,price:card.price,stats:autoStats(null)}
  }
  async function autoSubmit(b){return autoSubmitHash(codeHash(field(b.code,80)),b)}
  async function autoSubmitHash(hash,b){
    const card=one(`SELECT c.id,c.hash,c.used,c.created,c.firstAt,c.expires,c.extraDays,g.mode,g.plan FROM cards c JOIN goods g ON g.id=c.gid WHERE c.hash=?`,hash)
    check(card&&!['void','buying','waiting','review'].includes(card.state),'兑换码无效或已停用')
    check(card.mode==='auto','此 CDK 为手动模式')
    const plan=card.plan?JSON.parse(card.plan):null
    const total=plan?.uses||1
    const now=Date.now()
    const until=cardUntilOf(card,plan)
    check(until==null||until>now,'卡片已过期')
    const accounts=Array.isArray(b.accounts)?b.accounts.filter(a=>a&&typeof a==='object'&&a.account):[]
    check(accounts.length>0&&accounts.length<=500,'账号数量须在 1 至 500 之间')
    const need=accounts.length
    const inflight=one(`SELECT count(*) n FROM auto_accounts a JOIN auto_jobs j ON j.id=a.job_id WHERE j.cdk_hash=? AND j.status IN ('pending','running') AND a.status IN ('pending','processing','confirm','need_code')`,hash).n
    check(card.used+inflight+need<=total,'剩余次数不足，当前剩余 '+(total-card.used-inflight)+' 次')
    const jobHash=digest(Math.random().toString()+Date.now())
    const token=randomBytes(24).toString('hex')
    run('INSERT INTO auto_jobs(hash,cdk_hash,mode,status,total,created,token) VALUES(?,?,?,?,?,?,?)',jobHash,hash,'auto','running',accounts.length,now,token)
    const jobId=one('SELECT id FROM auto_jobs WHERE hash=?',jobHash).id
    for(const a of accounts){
      const pw=String(a.password||'').trim(),secret=String(a.secret||'').trim(),sms=String(a.sms_url||'').trim()
      let type='auto'
      if(secret)type=/^[A-Z2-7]{16,64}$/i.test(secret)?'2fa':'refresh'
      else if(sms&&!pw)type='link'
      run('INSERT INTO auto_accounts(job_id,account,type,status,sms_url,password,secret,created,billing_known) VALUES(?,?,?,?,?,?,?,?,1)',
        jobId,String(a.account).trim().slice(0,200),type,'pending',sms.slice(0,2000),
        pw?encrypt(pw.slice(0,512)):'',secret?encrypt(secret.slice(0,512)):'',now)
    }
    return {job_id:jobId,token,total:accounts.length}
  }
  function autoStats(jobId){
    const count=st=>jobId==null?one("SELECT count(*) n FROM auto_accounts a JOIN auto_jobs j ON j.id=a.job_id WHERE j.status IN ('pending','running') AND a.status=?",st).n:one('SELECT count(*) n FROM auto_accounts WHERE job_id=? AND status=?',jobId,st).n
    const conc=autoConcurrency()
    return {resources:conc,inUse:autoActive,free:Math.max(0,conc-autoActive),queued:count('pending'),running:count('processing'),needCode:count('need_code'),confirm:count('confirm')}
  }
  function autoJob(id,token,{receipt=false}={}){
    if(!Number.isSafeInteger(Number(id))||Number(id)<1||typeof token!=='string'||!token.trim())return null
    const job=one(receipt
      ?'SELECT id,status,total,success,fail,cdk_hash FROM auto_jobs WHERE id=? AND token=?'
      :'SELECT * FROM auto_jobs WHERE id=? AND token=?',Number(id),token)
    if(!job)return null
    const accounts=all(receipt
      ?'SELECT id,status,result FROM auto_accounts WHERE job_id=? ORDER BY id'
      :'SELECT id,account,type,status,phone,phone_no,phone_attempts,code,result,created,finished FROM auto_accounts WHERE job_id=? ORDER BY id',job.id).map(a=>{
      if(!receipt)return {...a,need_code:autoCodeWaiters.has(a.id)}
      return {id:a.id,status:a.status,need_code:autoCodeWaiters.has(a.id),stage:publicAutoStage(a.status,a.result),reason:a.status==='failed'?publicFailureReason(a.result):''}
    })
    const {token:_,hash,cdk_hash,...safe}=job
    billing.annotate([safe],accounts)
    if(!receipt)safe.stats=autoStats(job.id)
    return {...safe,accounts,...billing.cardBalance(job.cdk_hash)}
  }
  const autoConcurrency=()=>{
    const base=clampConc(one('SELECT auto_concurrency FROM settings WHERE id=1')?.auto_concurrency,3)
    // 开启代理池时并发不超过节点数×2，避免单个 IP 高并发触发风控
    const pool=proxyList()
    return pool.length?Math.max(1,Math.min(base,pool.length*2)):base
  }
  let autoActive = 0
  const autoCodeWaiters = new Map()
  const AUTO_CODE_WAIT_MS = 600000
  // 直连读取接码地址里的 6 位验证码；wait=true 时轮询等待（GPT 触发邮件后验证码才到）
  async function smsCode(smsUrl,{wait=false,timeoutMs=120000}={}){
    const deadline=Date.now()+timeoutMs
    for(;;){
      try{
        const text=await safeFetchText(smsUrl)
        const all=[...text.matchAll(/(?<!\d)(\d{6})(?!\d)/g)].map(x=>x[1])
        if(all.length)return all[all.length-1]
      }catch{}
      if(!wait||Date.now()>=deadline)return ''
      await new Promise(r=>setTimeout(r,3000))
    }
  }
  // 没填接码地址或地址读不到码时，账号挂起等用户手动输入邮箱验证码；挂起期间让出并发名额，最多等 10 分钟
  function waitAutoCode(jobId,accId){
    if(!one(`SELECT 1 FROM auto_accounts a JOIN auto_jobs j ON a.job_id=j.id
      WHERE a.job_id=? AND a.id=? AND a.status='processing' AND j.status='running'`,jobId,accId))
      return Promise.reject(new Error('作业已结束'))
    return new Promise((resolve,reject)=>{
      const settle=(fn,arg)=>{clearTimeout(timer);autoCodeWaiters.delete(accId);autoActive++;fn(arg)}
      const timer=setTimeout(()=>{autoCodeWaiters.delete(accId);autoActive++;reject(new Error('等待邮箱验证码超时'))},AUTO_CODE_WAIT_MS)
      autoCodeWaiters.set(accId,{jobId,resolve:code=>settle(resolve,code),reject:err=>settle(reject,err)})
      autoActive--
      run('UPDATE auto_accounts SET status=?,result=? WHERE id=?','need_code','等待输入邮箱验证码',accId)
    })
  }
  function autoCode(b){
    const jobId=Number(b.job_id)
    const job=one('SELECT id FROM auto_jobs WHERE id=? AND token=?',jobId,String(b.token||''))
    check(job,'作业不存在')
    const acc=one('SELECT id FROM auto_accounts WHERE id=? AND job_id=?',Number(b.account_id),jobId)
    check(acc,'账号不存在')
    const code=String(b.code||'').trim()
    check(/^\d{4,10}$/.test(code),'请输入 4 至 10 位数字验证码')
    const w=autoCodeWaiters.get(acc.id)
    check(w,'该账号当前不需要输入验证码')
    run('UPDATE auto_accounts SET code=? WHERE id=?',code,acc.id)
    w.resolve(code)
    return {ok:true}
  }
  // ---------- GPT 手机号验证 ----------
  const phoneCfg=()=>{
    const r=one('SELECT phone_verify,phone_service,phone_channel,phone_wait,phone_max FROM settings WHERE id=1')||{}
    return {enabled:!!r.phone_verify,service:String(r.phone_service||'').trim(),channel:PHONE_CHANNELS.includes(r.phone_channel)?r.phone_channel:'code',wait:Math.max(10,Math.min(600,Number(r.phone_wait)||60)),max:Math.max(1,Math.min(200,Number(r.phone_max)||5))}
  }
  async function phoneBuy(jobId,accountId,cfg,attempt,bind=''){
    const channel=PHONE_CHANNELS.includes(cfg.channel)?cfg.channel:'code'
    const useCode=channel==='code'||channel==='both'
    const useHaha=channel!=='code'
    // 卡种绑定了上游（pid 或 pid:渠道）时，手机验证也只用这条上游，不再受全局「手机验证通道」限制
    const [bindPid,bindChannel]=bind?String(bind).split(':'):[]
    const allSources=all("SELECT id,kind,price_auto_min,price_auto_max FROM sources WHERE enabled=1 AND kind!='demo'")
    const sources=bindPid?allSources.filter(s=>String(s.id)===String(bindPid)):allSources
    const needCode=bindPid?(bindChannel?false:sources.some(s=>s.kind!=='haha')):useCode
    check(!needCode||cfg.service,'未配置手机验证服务代码')
    const cands=[]
    for(const s of sources){
      const haha=s.kind==='haha'
      if(bindPid){if(!haha&&!cfg.service)continue}else if(haha?!useHaha:!useCode)continue
      // 该上游自己的自动接码价格区间（留空=不限）
      const range=sourceRange(s,'auto')
      const cap=range.max||NO_CAP
      const wantCh=bindChannel||(channel==='haha_us'?'us':channel==='haha_intl'?'international':'')
      // haha 没有服务代码，用固定伪服务 haha 查各渠道报价；灰熊/兼容接口按手机验证服务代码查
      const service=haha?'haha':cfg.service
      let rows=[]
      try{rows=await listings.prices(s.id,service)}catch{continue}
      // 按管理后台「前台项目」里设置的允许国家过滤；项目未设国家范围时不限制
      const proj=projects.lookup(s.id,service)
      const allowed=proj&&proj.regions&&proj.regions.length?new Set(proj.regions):null
      for(const r of rows||[]){
        if(!r||r.service!==service)continue
        if(haha&&wantCh&&r.country!=='haha:'+wantCh)continue
        if(!(r.stock>0))continue
        if(!(r.cost>0&&r.cost<=cap))continue
        // 该上游的自动接码价格区间：低于下限或高于上限的档位不买
        if(range.min&&r.cost<range.min)continue
        if(allowed){
          const unit=registry.lookup(s.id,'countries',String(r.country))
          if(!unit||!allowed.has(unit.code))continue
        }
        cands.push({pid:s.id,localService:r.service,localCountry:String(r.country),cost:r.cost,stock:r.stock,cap,min:range.min})
      }
    }
    check(cands.length,'手机号库存不足或超过采购上限')
    // 同一国家内按价格从低到高逐档升级（报价都 ≤ 采购上限）；到顶后再失败则换下一个国家，从该国家最便宜档重新开始
    const countries=[...new Set(cands.map(c=>c.localCountry))].sort()
    const tiersByCountry=new Map()
    for(const c of countries){
      const pool=cands.filter(x=>x.localCountry===c).sort((a,b)=>a.cost-b.cost||b.stock-a.stock||a.pid-b.pid)
      const tiers=[]
      for(const item of pool){
        const last=tiers[tiers.length-1]
        if(!last||last.cost!==item.cost)tiers.push({cost:item.cost,items:[item]})
        else last.items.push(item)
      }
      tiersByCountry.set(c,tiers)
    }
    let ci=0,ti=0
    for(let s=0;s<attempt;s++){
      const tiers=tiersByCountry.get(countries[ci])
      if(ti+1<tiers.length)ti++
      else{ci=(ci+1)%countries.length;ti=0}
    }
    const tier=tiersByCountry.get(countries[ci])[ti]
    const pick=tier.items[0]
    const r=await source(pick.pid).buy({service:pick.localService,country:pick.localCountry,cap:pick.cap||NO_CAP,min:pick.min||0})
    const now=Date.now()
    const res=run('INSERT INTO phone_orders(job_id,account_id,pid,ref,phone,country,service,cost,cancel_at,state,created,fx) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      jobId,accountId,pick.pid,r.ref,r.phone,pick.localCountry,pick.localService,r.cost,now+(r.cancelDelay??0),'waiting',now,settings().fx)
    run('UPDATE auto_accounts SET phone_no=?,phone_attempts=? WHERE id=?',r.phone,attempt+1,accountId)
    return {id:Number(res.lastInsertRowid),phone:r.phone,pid:pick.pid,ref:r.ref}
  }
  async function phoneWaitCode(order,waitSec){
    const deadline=Date.now()+waitSec*1000
    for(;;){
      try{
        const st=await source(order.pid).poll(order.ref)
        if(st&&st.state==='done'&&st.sms){const m=String(st.sms).match(/(\d{6})/);if(m)return m[1]}
      }catch{}
      if(Date.now()>=deadline)return ''
      await new Promise(r=>setTimeout(r,3000))
    }
  }
  // ---------- 自动接码财务核算 ----------
  const orderTxn=fn=>{db.exec('BEGIN IMMEDIATE');try{const x=fn();db.exec('COMMIT');return x}catch(e){db.exec('ROLLBACK');throw e}}
  // 订单采购成本 = 归属该订单且未确认退款的号码成本；退款确认后重算即完成回冲。
  function syncAutoSpend(orderId){
    const o=one('SELECT fx FROM orders WHERE id=?',orderId)
    if(!o)return
    const c=one("SELECT coalesce(sum(cost),0) n FROM phone_orders WHERE order_id=? AND state!='refunded'",orderId).n
    run('UPDATE orders SET spend=? WHERE id=?',Math.round(c*o.fx/10000),orderId)
  }
  // 把账号名下尚未归属、且未确认退款的号码挂到订单上：待退款/待核对/不可退先按实际支出计入，退款确认后回冲。
  function attachPhoneCost(orderId,accountId){
    run('UPDATE orders SET auto_account_id=? WHERE id=?',accountId,orderId)
    run("UPDATE phone_orders SET order_id=? WHERE account_id=? AND order_id IS NULL AND state!='refunded'",orderId,accountId)
    syncAutoSpend(orderId)
  }
  function releasePhoneCost(phoneOrderId,expected){
    orderTxn(()=>{
      if(!run("UPDATE phone_orders SET state='refunded',finished=? WHERE id=? AND state=?",Date.now(),phoneOrderId,expected).changes)return
      const po=one('SELECT order_id FROM phone_orders WHERE id=?',phoneOrderId)
      if(po?.order_id)syncAutoSpend(po.order_id)
    })
  }
  // 自动接码成功：原子扣 1 次并写收入单，同时挂上该账号的号码成本。
  // 自动接码订单的汇率：优先取该账号最近一次采购手机号时记录的汇率，否则用当前汇率
  const phoneFx=accountId=>{const r=one('SELECT fx FROM phone_orders WHERE account_id=? AND fx IS NOT NULL ORDER BY id DESC LIMIT 1',accountId);return r&&r.fx?Number(r.fx):settings().fx}
  function bookAutoSuccess(cardId,accountId,planUses,account,when){
    const cur=one('SELECT used,sale FROM cards WHERE id=?',cardId)
    const used=Number(cur?.used||0)
    if(!cur||used>=planUses)return null
    const sale=Number(cur.sale||0)
    const portion=i=>Math.round(sale*i/planUses)
    const revenue=portion(used+1)-portion(used)
    // 汇率按采购号码时的汇率，不随结算时点的汇率变化
    const fx=phoneFx(accountId)
    const bumped=run('UPDATE cards SET used=used+1,firstAt=coalesce(firstAt,?) WHERE id=? AND used=? AND used<?',when,cardId,used,planUses)
    if(!bumped.changes)return null
    const id=Number(run('INSERT INTO orders(cid,state,project,region,started,finished,fx,revenue,spend,day,provider,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      cardId,'done','自动接码','',when,when,fx,revenue,0,chinaDay(when),'自动接码',account).lastInsertRowid)
    attachPhoneCost(id,accountId)
    return id
  }
  // 自动接码已扣次但验证未通过：按已消耗次数记收入，并挂上本次号码成本。
  function bookAutoCharged(cardId,accountId,total,used,sale,note,when){
    const portion=i=>Math.round(sale*i/total)
    const revenue=portion(used+1)-portion(used)
    const fx=phoneFx(accountId)
    const id=Number(run('INSERT INTO orders(cid,state,project,region,started,finished,fx,revenue,spend,day,provider,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      cardId,'charged','自动接码','',when,when,fx,revenue,0,chinaDay(when),'自动接码',note).lastInsertRowid)
    attachPhoneCost(id,accountId)
    return id
  }
  // 收到验证码但 GPT 验证未通过：立即扣 1 次并写 charged 单（收到码即扣，不再等用户确认）
  function chargeAutoRejected(cardId,accountId,when){
    const cur=one('SELECT c.used,c.sale,g.plan FROM cards c JOIN goods g ON g.id=c.gid WHERE c.id=?',cardId)
    if(!cur)return false
    const total=cur.plan?(JSON.parse(cur.plan)?.uses||1):1
    const used=Number(cur.used||0)
    if(used>=total)return false
    const r=run('UPDATE cards SET used=used+1,firstAt=coalesce(firstAt,?) WHERE id=? AND used=? AND used<?',when,cardId,used,total)
    if(!r.changes)return false
    bookAutoCharged(cardId,accountId,total,used,Number(cur.sale||0),'自动接码：已收到验证码但验证未通过，自动扣 1 次',when)
    run('UPDATE auto_accounts SET charged=1 WHERE id=?',accountId)
    return true
  }
  // 自动接码失败且未扣次：已产生的号码成本记入一条零收入的支出单，避免成本漏记；残留的等待中号码转入退款队列。
  function bookFailedCost(cardId,accountId,note,when=Date.now()){
    run("UPDATE phone_orders SET state='to_refund',note=coalesce(note,'账号未完成，号码自动申请退款') WHERE account_id=? AND state='waiting'",accountId)
    const has=one("SELECT 1 x FROM phone_orders WHERE account_id=? AND order_id IS NULL AND state!='refunded' LIMIT 1",accountId)
    if(!has||!cardId)return null
    const fx=phoneFx(accountId)
    const id=Number(run('INSERT INTO orders(cid,state,project,region,started,finished,fx,revenue,spend,day,provider,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      cardId,'cost','自动接码','',when,when,fx,0,0,chinaDay(when),'自动接码',note).lastInsertRowid)
    attachPhoneCost(id,accountId)
    return id
  }
  let phoneRefundBusy=false
  async function phoneRefundProcess(force=false){
    if(phoneRefundBusy)return
    phoneRefundBusy=true
    try{
      const now=Date.now()
      const rows=all("SELECT * FROM phone_orders WHERE state IN ('to_refund','review') AND last<=? ORDER BY id LIMIT 20",now-10000)
      for(const o of rows){
        if(!force&&o.state==='to_refund'&&(o.cancel_at||0)>now)continue
        run('UPDATE phone_orders SET last=? WHERE id=?',now,o.id)
        try{
          const vendor=source(o.pid)
          if(o.state==='to_refund'){
            const c=await vendor.cancel(o.ref)
            if(c&&c.state==='refunded'){releasePhoneCost(o.id,o.state);continue}
            if(c&&c.state==='review'){run('UPDATE phone_orders SET state=? WHERE id=?','review',o.id);continue}
          }else{
            const st=await vendor.poll(o.ref)
            if(st&&st.state==='refunded'){releasePhoneCost(o.id,o.state)}
            else if(now-Number(o.created||0)>86400000)
              run('UPDATE phone_orders SET state=?,finished=?,note=? WHERE id=?','no_refund',now,'待核对超过 24 小时，请人工核对',o.id)
          }
        }catch(e){
          const tries=Number(o.tries||0)+1
          run('UPDATE phone_orders SET tries=?,note=? WHERE id=?',tries,String(e?.message||'退款请求失败').slice(0,120),o.id)
          if(tries>=60)run('UPDATE phone_orders SET state=?,finished=? WHERE id=?','no_refund',Date.now(),o.id)
        }
      }
    }finally{phoneRefundBusy=false}
  }
  // A posting error rolls back the entire result. Keep an explicit, non-billable
  // review record instead of converting a database error into a normal failure.
  function settleTask(jobId,accountId,fn){
    try{return orderTxn(fn)}
    catch{
      orderTxn(()=>{
        const now=Date.now()
        run("UPDATE auto_accounts SET billing_review=1 WHERE id=? AND job_id=?",accountId,jobId)
        run(`UPDATE auto_accounts SET status='failed',finished=?,result='结算未完成，请联系商家核对'
          WHERE id=? AND job_id=? AND status IN ('processing','need_code')`,now,accountId,jobId)
        billing.recount(jobId,now)
      })
    }
  }
  async function autoProcess(){
    if(autoActive >= autoConcurrency())return
    const jobs=all("SELECT id FROM auto_jobs WHERE status IN ('pending','running')")
    for(const job of jobs){
      if(autoActive >= autoConcurrency())break
      const pending=all(`SELECT a.id,a.account,a.sms_url,a.password,a.secret,a.phone_attempts FROM auto_accounts a
        WHERE a.job_id=? AND a.status='pending' LIMIT 5`,job.id)
      if(!pending.length){
        if(!one("SELECT 1 FROM auto_accounts WHERE job_id=? AND status IN ('pending','processing','confirm','need_code') LIMIT 1",job.id))
          billing.recount(job.id,Date.now())
        continue
      }
      const jobRow=one('SELECT cdk_hash FROM auto_jobs WHERE id=?',job.id)
      const card=jobRow?.cdk_hash?one(`SELECT c.id,c.used,g.plan,g.bind FROM cards c JOIN goods g ON g.id=c.gid WHERE c.hash=?`,jobRow.cdk_hash):null
      const planUses=card?.plan?(JSON.parse(card.plan)?.uses||1):1
      run('UPDATE auto_jobs SET status=? WHERE id=? AND status=?','running',job.id,'pending')
      for(const acc of pending){
        if(autoActive >= autoConcurrency())break
        // 原子领取：只有仍是 pending 且作业仍在运行才进入 processing，防止重复执行同一账号
        const jr=one('SELECT status FROM auto_jobs WHERE id=?',job.id)
        if(!jr||!['pending','running'].includes(jr.status))break
        const claim=run("UPDATE auto_accounts SET status='processing' WHERE id=? AND status='pending'",acc.id)
        if(!claim.changes)continue
        autoActive++
        // 领取后若被取消/处理过（账号不再是 processing 或作业已结束），迟到的结果一律不入账
        const stillActive=()=>{
          const st=one('SELECT a.status AS astatus,j.status AS jstatus FROM auto_accounts a JOIN auto_jobs j ON j.id=a.job_id WHERE a.id=?',acc.id)
          return !!st&&['processing','need_code'].includes(st.astatus)&&['pending','running'].includes(st.jstatus)
        }
        const smsUrl=acc.sms_url
        let manualCode=false
        try{
          const password=acc.password?decrypt(acc.password):''
          const secret=acc.secret?decrypt(acc.secret):''
          if(password||secret||smsUrl){
            // GPT 流程：协议登录 -> 邮箱验证码(接码地址) -> 手机号验证(如需要) -> 换取令牌
            const pool=proxyList()
            const cfg=phoneCfg()
            let phoneUsed=false
            const phone=cfg.enabled?{
              start:Number(acc.phone_attempts||0),max:cfg.max,
              buy:attempt=>{phoneUsed=true;return phoneBuy(job.id,acc.id,cfg,attempt,card?.bind||'')},
              waitCode:order=>phoneWaitCode(order,cfg.wait),
              done:(id,code)=>run("UPDATE phone_orders SET state=?,code=?,finished=? WHERE id=? AND state='waiting'",'done',code,Date.now(),id),
              fail:(id,note)=>run("UPDATE phone_orders SET state=?,note=?,finished=? WHERE id=? AND state='waiting'",'to_refund',String(note||'').slice(0,120),Date.now(),id)
            }:null
            // 一号一 IP：同一账号固定节点；代理/TLS 失败且还没买号时自动换下一个节点重试
            const tries=Math.max(1,pool.length)
            let out=null
            for(let attempt=0;attempt<tries;attempt++){
              const proxy=proxyFor(pool,acc.account,attempt)
              try{
                out=await login({
                  email:acc.account,password,secret,proxy,phone,
                  getCode:async()=>{
                    if(smsUrl){const c=await smsCode(smsUrl,{wait:true});if(c)return c}
                    manualCode=true
                    return await waitAutoCode(job.id,acc.id)
                  },
                  onStep:s=>run("UPDATE auto_accounts SET result=? WHERE id=? AND status IN ('processing','need_code')",String(s).slice(0,80),acc.id)
                })
                if(proxy)markProxy(proxy,true)
                break
              }catch(e){
                if(proxy)markProxy(proxy,false,e?.message)
                if(phoneUsed||attempt>=tries-1||!proxyFailure(e))throw e
                run("UPDATE auto_accounts SET result=? WHERE id=? AND status='processing'",'代理节点异常，换节点重试',acc.id)
              }
            }
            const nowDone=Date.now()
            settleTask(job.id,acc.id,()=>{
              if(!stillActive()){
                bookFailedCost(card?.id,acc.id,'已结束，迟到结果仅核对成本',nowDone)
                return
              }
              const booked=card?bookAutoSuccess(card.id,acc.id,planUses,acc.account,nowDone):null
              if(!booked){
                // 次数不足或并发异常：不交付令牌，按失败记成本
                run('UPDATE auto_accounts SET status=?,result=?,finished=? WHERE id=?','failed','登录成功但次数不足，未入账',nowDone,acc.id)
                bookFailedCost(card?.id,acc.id,'任务未结算，未新增扣次',nowDone)
              }else{
                run('UPDATE auto_accounts SET status=?,result=?,code=?,tokens=?,finished=? WHERE id=?','done','登录成功',out.code||'',encrypt(JSON.stringify(out.tokens)),nowDone,acc.id)
              }
              billing.recount(job.id,nowDone)
            })
          }else{
            settleTask(job.id,acc.id,()=>{
              if(!stillActive())return
              const now=Date.now()
              run('UPDATE auto_accounts SET status=?,result=?,finished=? WHERE id=?','failed','缺少登录方式',now,acc.id)
              bookFailedCost(card?.id,acc.id,'任务未完成，未新增扣次',now)
              billing.recount(job.id,now)
            })
          }
        }catch(e){
          const failedAt=Date.now()
          settleTask(job.id,acc.id,()=>{
            if(!stillActive()){
              bookFailedCost(card?.id,acc.id,'已结束，迟到结果仅核对成本',failedAt)
              return
            }
            if(e instanceof PhoneRejectedError&&card){
              // 收到验证码即扣 1 次；还有空余次数（扣除同卡其它在途预留）才让用户选取消/继续
              const charged=chargeAutoRejected(card.id,acc.id,failedAt)
              const cur=one('SELECT used FROM cards WHERE id=?',card.id)
              const remain=planUses-Number(cur?.used||0)
              const inflightOthers=Number(one(`SELECT count(*) n FROM auto_accounts a JOIN auto_jobs j ON j.id=a.job_id WHERE j.cdk_hash=? AND j.status IN ('pending','running') AND a.status IN ('pending','processing','confirm','need_code') AND a.id!=?`,jobRow.cdk_hash,acc.id).n)
              if(charged&&remain-inflightOthers>=1){
                run('UPDATE auto_accounts SET status=?,result=? WHERE id=?','confirm','已收到验证码但 GPT 验证失败，已扣 1 次，等待用户选择取消或继续',acc.id)
              }else if(charged){
                run('UPDATE auto_accounts SET status=?,result=?,finished=? WHERE id=?','failed','已收到验证码但 GPT 验证失败，已扣 1 次，次数不足无法继续',failedAt,acc.id)
              }else{
                run('UPDATE auto_accounts SET status=?,result=?,finished=? WHERE id=?','failed','已收到验证码但gpt验证码验证失败，次数不足无法继续',failedAt,acc.id)
                bookFailedCost(card.id,acc.id,'自动接码：验证码验证失败且次数不足，未扣次',failedAt)
              }
            }else if(manualCode&&/^邮箱验证码提交失败 HTTP (400|401|422)\b/.test(String(e?.message||''))){
              // 手填验证码填错：未满 3 次时回到队列重新走一遍，再次等用户输入新收到的验证码
              const tries=Number(one('SELECT code_tries FROM auto_accounts WHERE id=?',acc.id)?.code_tries||0)+1
              if(tries<3){
                run('UPDATE auto_accounts SET status=?,result=?,code_tries=? WHERE id=?','pending','验证码有误，请重新输入',tries,acc.id)
              }else{
                run('UPDATE auto_accounts SET status=?,result=?,finished=? WHERE id=?','failed','验证码有误',failedAt,acc.id)
                bookFailedCost(card?.id,acc.id,'自动接码失败：验证码有误',failedAt)
              }
            }else{
              const note=String(e?.message||'处理失败').slice(0,200)
              run('UPDATE auto_accounts SET status=?,result=?,finished=? WHERE id=?','failed',note,failedAt,acc.id)
              bookFailedCost(card?.id,acc.id,'任务失败，未新增扣次',failedAt)
            }
            billing.recount(job.id,failedAt)
          })
        }finally{
          autoActive--
        }
      }
    }
  }
  async function autoConfirm(b){
    return orderTxn(()=>{
      const jobId=Number(b.job_id),accountId=Number(b.account_id)
      const job=one('SELECT * FROM auto_jobs WHERE id=? AND token=?',jobId,String(b.token||''))
      check(job,'作业不存在')
      const acc=one('SELECT * FROM auto_accounts WHERE id=? AND job_id=?',accountId,jobId)
      check(acc,'账号不存在')
      check(['pending','running'].includes(job.status),'作业已结束，不能确认')
      check(acc.status==='confirm','该账号当前无需确认')
      if(!acc.charged&&one("SELECT 1 FROM orders WHERE auto_account_id=? AND state='charged' LIMIT 1",accountId))
        acc.charged=1
      const action=String(b.action||'')
      check(action==='cancel'||action==='continue','请选择取消或继续')
      const card=one(`SELECT c.id,c.used,c.sale,g.plan FROM cards c JOIN goods g ON g.id=c.gid WHERE c.hash=?`,job.cdk_hash)
      check(card,'卡密不存在')
      const total=card.plan?(JSON.parse(card.plan)?.uses||1):1
      const now=Date.now()
      const cancel=action==='cancel'
      // 继续重试还要再预留 1 次：同卡其它在途账号预留的次数必须先扣掉，否则会超卖成“成功却不扣次”。
      const inflightOthers=one(`SELECT count(*) n FROM auto_accounts a JOIN auto_jobs j ON j.id=a.job_id
        WHERE j.cdk_hash=? AND j.status IN ('pending','running') AND a.status IN ('pending','processing','confirm','need_code') AND a.id!=?`,job.cdk_hash,accountId).n
      const used=Number(card.used||0)
      // 收到验证码时已自动扣 1 次（charged=1），这里不再重复扣；旧数据里没扣过的确认记录在这里补扣 1 次
      if(!acc.charged){
        check(used<total,'次数已用完')
        const r=run('UPDATE cards SET used=used+1,firstAt=coalesce(firstAt,?) WHERE id=? AND used=? AND used<?',now,card.id,used,total)
        check(r.changes,'次数已用完')
        bookAutoCharged(card.id,accountId,total,used,Number(card.sale||0),cancel?'自动接码：已收到验证码但验证未通过，用户取消，扣 1 次':'自动接码：已收到验证码但验证未通过，用户确认继续，本次扣 1 次',now)
        run('UPDATE auto_accounts SET charged=1 WHERE id=?',accountId)
      }
      if(cancel){
        const message=acc.charged?'已取消本条，未新增扣次':'旧版待确认记录已取消，本次补扣 1 次'
        run("UPDATE auto_accounts SET status='failed',cancel_scope='single',result=?,finished=? WHERE id=?",message,now,accountId)
        bookFailedCost(card.id,accountId,'单条取消，仅核对未归属成本',now)
      }else{
        const after=Number(one('SELECT used FROM cards WHERE id=?',card.id).used)
        check(total-after-Number(inflightOthers)>=1,'次数不足无法继续')
        run('UPDATE auto_accounts SET status=?,result=? WHERE id=?','pending','已确认继续，换号重试',accountId)
      }
      billing.recount(jobId,now)
      return {ok:true,charged:!acc.charged,chargedNow:acc.charged?0:1,...billing.cardBalance(job.cdk_hash)}
    })
  }
  async function autoCancel(b){
    const id=Number(b.job_id)
    const receipt=orderTxn(()=>{
      const job=one('SELECT * FROM auto_jobs WHERE id=? AND token=?',id,String(b.token||''))
      check(job,'作业不存在')
      check(['pending','running'].includes(job.status),'作业已结束，不能取消')
      const now=Date.now()
      const card=one('SELECT id FROM cards WHERE hash=?',job.cdk_hash)
      const open=all("SELECT id FROM auto_accounts WHERE job_id=? AND status IN ('pending','processing','confirm','need_code')",id)
      check(open.length,'作业已结束，不能取消')
      if(b.expectedOpen!==undefined||b.expectedUsed!==undefined){
        check(b.expectedOpen===open.length&&b.expectedUsed===billing.cardBalance(job.cdk_hash).cardUsed,
          '任务进度或已扣次数已变化，请重新核对后再取消')
      }
      run(`UPDATE auto_accounts SET status='failed',cancel_scope='job',finished=?,result='整单已取消，未新增扣次'
        WHERE job_id=? AND status IN ('pending','processing','confirm','need_code')`,now,id)
      // Settle all unpaid costs immediately, even if the old worker never returns.
      for(const a of open)bookFailedCost(card?.id,a.id,'整单取消，仅核对未归属成本',now)
      billing.recount(id,now,true)
      return {ok:true,cancelled:open.length,chargedNow:0,...billing.cardBalance(job.cdk_hash)}
    })
    for(const w of autoCodeWaiters.values())if(w.jobId===id)w.reject(new Error('用户已取消作业'))
    return receipt
  }
  // ---------- 账号导出：sub2api / CLIProxyAPI(cpa) / cockpit-tools ----------
  const EXPORT_CLIENT_ID='app_EMoamEEZ73f0CkXaXp7hrann'
  const rfc3339=ms=>new Date(ms).toISOString().replace(/\.\d{3}Z$/,'Z')
  function jwtPayload(token){
    const seg=String(token||'').split('.')[1]
    if(!seg)return null
    try{return JSON.parse(Buffer.from(seg.replace(/-/g,'+').replace(/_/g,'/'),'base64').toString('utf8'))}catch{return null}
  }
  function recordsFromRows(rows){
    const out=[]
    for(const r of rows){
      let t
      try{t=JSON.parse(decrypt(r.tokens))}catch{continue}
      if(!t||typeof t!=='object'||typeof t.access_token!=='string'||!t.access_token)continue
      const idc=jwtPayload(t.id_token)||{}, acc=jwtPayload(t.access_token)||{}
      const ia=idc['https://api.openai.com/auth']||{}, aa=acc['https://api.openai.com/auth']||{}
      const orgs=Array.isArray(ia.organizations)?ia.organizations:[]
      const def=orgs.find(o=>o&&o.is_default)||orgs[0]
      const exp=Number(acc.exp)||0
      out.push({
        email:String(idc.email||r.account||r.email||'').trim(),
        accountId:String(ia.chatgpt_account_id||aa.chatgpt_account_id||'').trim(),
        userId:String(ia.chatgpt_user_id||aa.chatgpt_user_id||ia.user_id||aa.user_id||'').trim(),
        plan:String(ia.chatgpt_plan_type||aa.chatgpt_plan_type||'').trim(),
        org:String((def&&def.id)||aa.poid||'').trim(),
        expiresAt:exp?rfc3339(exp*1000):'',
        accessToken:t.access_token,
        refreshToken:typeof t.refresh_token==='string'?t.refresh_token:'',
        idToken:typeof t.id_token==='string'?t.id_token:'',
        finished:Number(r.finished)||Number(r.created)||Date.now()
      })
    }
    return out
  }
  function exportRecords(jobId){
    return recordsFromRows(all("SELECT account,created,finished,tokens FROM auto_accounts WHERE job_id=? AND tokens IS NOT NULL AND length(tokens)>0 ORDER BY id",jobId))
  }
  function toolsRecords(jobId){
    return recordsFromRows(all("SELECT email,created,finished,tokens FROM tools_accounts WHERE job_id=? AND tokens IS NOT NULL AND length(tokens)>0 ORDER BY id",jobId))
  }
  function sub2apiExport(records){
    return {type:'sub2api-data',version:1,exported_at:new Date().toISOString(),proxies:[],accounts:records.map(x=>{
      const credentials={access_token:x.accessToken}
      if(x.refreshToken)credentials.refresh_token=x.refreshToken
      if(x.idToken)credentials.id_token=x.idToken
      if(x.email)credentials.email=x.email
      if(x.accountId)credentials.chatgpt_account_id=x.accountId
      if(x.userId)credentials.chatgpt_user_id=x.userId
      if(x.org)credentials.organization_id=x.org
      if(x.plan)credentials.plan_type=x.plan
      if(x.expiresAt)credentials.expires_at=x.expiresAt
      credentials.client_id=EXPORT_CLIENT_ID
      return {name:x.email||x.accountId||'codex',platform:'openai',type:'oauth',credentials,concurrency:0,priority:0,auto_pause_on_expired:true}
    })}
  }
  function cpaAuthFile(x){
    const o={type:'codex',id_token:x.idToken,access_token:x.accessToken,refresh_token:x.refreshToken,account_id:x.accountId,last_refresh:rfc3339(x.finished),email:x.email,expired:x.expiresAt}
    if(x.plan)o.plan_type=x.plan
    return o
  }
  function cpaFiles(records){
    const used=new Map()
    return records.map(x=>{
      const hash=x.accountId?createHash('sha256').update(x.accountId).digest('hex').slice(0,8):''
      const plan=String(x.plan||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')
      const email=String(x.email||'').replace(/[^a-zA-Z0-9@._+-]+/g,'_')
      const parts=['codex'];if(hash)parts.push(hash);if(email)parts.push(email);if(plan)parts.push(plan)
      let name=parts.join('-')+'.json'
      const n=(used.get(name)||0)+1;used.set(name,n)
      if(n>1)name=name.replace(/\.json$/,'-'+n+'.json')
      return {name,pretty:JSON.stringify(cpaAuthFile(x),null,2)+'\n',line:JSON.stringify(cpaAuthFile(x))}
    })
  }
  function cockpitExport(records){
    return records.map(x=>{
      let seed=x.email;if(x.accountId)seed+='|'+x.accountId;if(x.org)seed+='|'+x.org
      const sec=Math.floor(x.finished/1000)
      const o={id:'codex_'+createHash('md5').update(seed).digest('hex'),email:x.email,auth_mode:'oauth'}
      if(x.userId)o.user_id=x.userId
      if(x.plan)o.plan_type=x.plan
      if(x.accountId)o.account_id=x.accountId
      if(x.org)o.organization_id=x.org
      o.tokens={id_token:x.idToken,access_token:x.accessToken}
      if(x.refreshToken)o.tokens.refresh_token=x.refreshToken
      o.token_generation=0;o.token_updated_at=sec;o.token_source_mode='managed';o.requires_reauth=false
      o.created_at=sec;o.last_used=sec
      return o
    })
  }
  function zipStore(files){
    const parts=[],central=[];let offset=0
    const now=new Date()
    const time=((now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1))&0xffff
    const date=(((now.getFullYear()-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate())&0xffff
    for(const f of files){
      const name=Buffer.from(f.name,'utf8'),data=Buffer.from(f.pretty,'utf8')
      const crc=crc32(data),size=data.length
      const local=Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x0800,6);local.writeUInt16LE(0,8)
      local.writeUInt16LE(time,10);local.writeUInt16LE(date,12);local.writeUInt32LE(crc,14)
      local.writeUInt32LE(size,18);local.writeUInt32LE(size,22);local.writeUInt16LE(name.length,26);local.writeUInt16LE(0,28)
      parts.push(local,name,data)
      const cd=Buffer.alloc(46)
      cd.writeUInt32LE(0x02014b50,0);cd.writeUInt16LE(20,4);cd.writeUInt16LE(20,6);cd.writeUInt16LE(0x0800,8);cd.writeUInt16LE(0,10)
      cd.writeUInt16LE(time,12);cd.writeUInt16LE(date,14);cd.writeUInt32LE(crc,16);cd.writeUInt32LE(size,20);cd.writeUInt32LE(size,24)
      cd.writeUInt16LE(name.length,28);cd.writeUInt16LE(0,30);cd.writeUInt16LE(0,32);cd.writeUInt16LE(0,34);cd.writeUInt16LE(0,36);cd.writeUInt32LE(0,38);cd.writeUInt32LE(offset,42)
      central.push(cd,name)
      offset+=30+name.length+size
    }
    const cdSize=central.reduce((n,b)=>n+b.length,0)
    const eocd=Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50,0);eocd.writeUInt16LE(0,4);eocd.writeUInt16LE(0,6);eocd.writeUInt16LE(files.length,8);eocd.writeUInt16LE(files.length,10)
    eocd.writeUInt32LE(cdSize,12);eocd.writeUInt32LE(offset,16);eocd.writeUInt16LE(0,20)
    return Buffer.concat([...parts,...central,eocd])
  }
  function autoAccountLines(jobId){
    const rows=all("SELECT account,password,secret,sms_url FROM auto_accounts WHERE job_id=? AND status='done' ORDER BY id",jobId)
    return rows.map(r=>{
      let pw='',secret=''
      try{pw=r.password?decrypt(r.password):''}catch{}
      try{secret=r.secret?decrypt(r.secret):''}catch{}
      return [r.account,pw,secret,r.sms_url||''].filter(v=>v!==''&&v!=null).join('----')
    }).join('\n')+(rows.length?'\n':'')
  }
  function autoExportFile(job,format){
    const records=exportRecords(job.id),base='auto-job-'+job.id
    if(format==='txt')return {filename:base+'.txt',type:'text/plain;charset=utf-8',body:autoAccountLines(job.id)}
    if(format==='sub2api')return {filename:base+'-sub2api.json',type:'application/json;charset=utf-8',body:JSON.stringify(sub2apiExport(records),null,2)+'\n'}
    if(format==='cockpit')return {filename:base+'-cockpit.json',type:'application/json;charset=utf-8',body:JSON.stringify(cockpitExport(records),null,2)+'\n'}
    if(format==='cpa'||format==='cpa-text'){
      const files=cpaFiles(records)
      if(format==='cpa-text')return {filename:base+'-cpa.jsonl',type:'application/x-ndjson;charset=utf-8',body:files.map(f=>f.line).join('\n')+(files.length?'\n':'')}
      return {filename:base+'-cpa.zip',type:'application/zip',body:zipStore(files)}
    }
    throw new Problem('不支持的导出格式')
  }
  async function autoExport(jobId,token,format){
    const job=one('SELECT * FROM auto_jobs WHERE id=? AND token=?',Number(jobId),String(token||''))
    check(job,'作业不存在')
    return autoExportFile(job,String(format||'txt').toLowerCase())
  }
  function adminAutoExport(jobId,format){
    const job=one('SELECT * FROM auto_jobs WHERE id=?',Number(jobId))
    check(job,'作业不存在')
    return autoExportFile(job,String(format||'txt').toLowerCase())
  }
  function adminAutoJobs(b){
    const q=String(b.q||'').trim().slice(0,80).replace(/[_%]/g,'')
    const limit=Math.min(100,Math.max(1,Number(b.limit)||50))
    const tail='%'+q.slice(-6)+'%'
    const jobs=q
      ? all(`SELECT j.id,j.cdk_tail,j.status,j.total,j.success,j.fail,j.created,j.finished,c.tail FROM auto_jobs j LEFT JOIN cards c ON c.hash=j.cdk_hash
          WHERE EXISTS(SELECT 1 FROM auto_accounts a WHERE a.job_id=j.id AND a.account LIKE ?) OR j.cdk_tail LIKE ? OR c.tail LIKE ?
          ORDER BY j.id DESC LIMIT ?`,'%'+q+'%',tail,tail,limit)
      : all('SELECT j.id,j.cdk_tail,j.status,j.total,j.success,j.fail,j.created,j.finished,c.tail FROM auto_jobs j LEFT JOIN cards c ON c.hash=j.cdk_hash ORDER BY j.id DESC LIMIT ?',limit)
    return {jobs:billing.annotate(jobs)}
  }
  // ---------- 账号工具（开启 2FA / 邮箱换绑） ----------
  const toolsConcurrency=()=>clampConc(one('SELECT tools_concurrency FROM settings WHERE id=1')?.tools_concurrency,3)
  let toolsActive=0
  const toolsCfg=()=>{
    const r=one('SELECT tools_enabled,tools_cdk,tools_price FROM settings WHERE id=1')||{}
    return {enabled:!!r.tools_enabled,cdk:!!r.tools_cdk,price:Number(r.tools_price||0)}
  }
  const toolsCardOf=code=>one('SELECT * FROM tools_cards WHERE hash=?',codeHash(String(code||'')))
  const codeWaiters=new Map()
  function waitForCode(accId,label='新邮箱验证码'){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{codeWaiters.delete(accId);reject(new Error('等待'+label+'超时'))},600000)
      codeWaiters.set(accId,{resolve,reject,timer,label})
    })
  }
  function toolsCode(b){
    const job=one('SELECT * FROM tools_jobs WHERE id=? AND token=?',Number(b.job_id),String(b.token||''))
    check(job,'作业不存在')
    const acc=one('SELECT id FROM tools_accounts WHERE id=? AND job_id=?',Number(b.account_id),job.id)
    check(acc,'账号不存在')
    const code=String(b.code||'').trim()
    check(/^\d{4,10}$/.test(code),'请输入 4 至 10 位数字验证码')
    const w=codeWaiters.get(acc.id)
    check(w,'该账号当前不需要输入验证码')
    clearTimeout(w.timer);codeWaiters.delete(acc.id)
    run('UPDATE tools_accounts SET code=? WHERE id=?',code,acc.id)
    w.resolve(code)
    return {ok:true}
  }
  function toolsInflight(hash){
    return one(`SELECT count(*) n FROM tools_accounts a JOIN tools_jobs j ON j.id=a.job_id WHERE j.cdk_hash=? AND j.status IN ('pending','running') AND a.status IN ('pending','processing')`,hash).n
  }
  async function toolsValidate(b){return toolsValidateHash(codeHash(field(b.code,80)))}
  async function toolsValidateHash(hash){
    check(toolsCfg().enabled,'账号工具暂未开放')
    const card=one('SELECT * FROM tools_cards WHERE hash=?',hash)
    check(card&&card.state==='active','兑换码无效或已停用')
    check(card.used<card.total,'次数已用完')
    return {name:card.name,tail:card.tail,used:card.used,total:card.total,inflight:toolsInflight(card.hash),price:card.price,stats:toolsStats(null)}
  }
  function toolsUrl(v,n=2000){
    const s=String(v||'').trim()
    check(/^https?:\/\/\S+$/i.test(s)&&s.length<=n,'接码地址须为 http 或 https 链接')
    return s
  }
  function toolsEmail(v,n=200){
    const s=String(v||'').trim()
    check(/^[^\s@]+@[^\s@]+$/.test(s)&&s.length<=n,'请填写有效的邮箱地址')
    return s
  }
  async function toolsSubmit(b){
    const cfg=toolsCfg()
    check(cfg.enabled,'账号工具暂未开放')
    const kind=['email','2fa','change2fa','login'].includes(b.kind)?b.kind:''
    check(kind,'请选择操作类型')
    const raw=Array.isArray(b.accounts)?b.accounts.filter(a=>a&&typeof a==='object'):[]
    check(raw.length>0&&raw.length<=200,'账号数量须在 1 至 200 之间')
    const accounts=raw.map(a=>{
      const email=toolsEmail(a.email)
      const password=String(a.password||'').trim()
      check(password&&password.length<=512,'请填写登录密码')
      const secret=String(a.secret||'').trim().slice(0,512)
      if(kind==='change2fa')check(secret,'请填写旧 2FA 密钥')
      const sms_url=String(a.sms_url||'').trim()?toolsUrl(a.sms_url):''
      const row={email,password,secret,sms_url,new_email:'',new_sms_url:''}
      if(kind==='email'){
        row.new_email=toolsEmail(a.new_email)
        check(row.new_email.toLowerCase()!==email.toLowerCase(),'新邮箱不能与原邮箱相同')
        row.new_sms_url=String(a.new_sms_url||'').trim()?toolsUrl(a.new_sms_url):''
      }
      return row
    })
    let card=null
    if(cfg.cdk){
      card=toolsCardOf(field(b.code,80))
      check(card&&card.state==='active','兑换码无效或已停用')
      const left=card.total-card.used-toolsInflight(card.hash)
      check(left>=accounts.length,'剩余次数不足，当前剩余 '+Math.max(0,left)+' 次')
    }
    const now=Date.now(),hash=digest(Math.random().toString()+now),token=randomBytes(24).toString('hex')
    run('INSERT INTO tools_jobs(hash,token,cdk_hash,cdk_tail,kind,status,total,created) VALUES(?,?,?,?,?,?,?,?)',hash,token,card?.hash||'',card?.tail||'',kind,'running',accounts.length,now)
    const jobId=Number(one('SELECT id FROM tools_jobs WHERE hash=?',hash).id)
    for(const a of accounts){
      run('INSERT INTO tools_accounts(job_id,kind,email,password,secret,sms_url,new_email,new_sms_url,status,created) VALUES(?,?,?,?,?,?,?,?,?,?)',
        jobId,kind,a.email,encrypt(a.password),a.secret?encrypt(a.secret):'',a.sms_url,a.new_email,a.new_sms_url,'pending',now)
    }
    return {job_id:jobId,token,total:accounts.length}
  }
  function toolsStats(jobId){
    const count=st=>jobId==null?one("SELECT count(*) n FROM tools_accounts a JOIN tools_jobs j ON j.id=a.job_id WHERE j.status IN ('pending','running') AND a.status=?",st).n:one('SELECT count(*) n FROM tools_accounts WHERE job_id=? AND status=?',jobId,st).n
    const conc=toolsConcurrency()
    return {resources:conc,inUse:toolsActive,free:Math.max(0,conc-toolsActive),queued:count('pending'),running:count('processing'),needCode:codeWaiters.size,confirm:0}
  }
  function toolsJob(id,token,{receipt=false}={}){
    if(!Number.isSafeInteger(Number(id))||Number(id)<1||typeof token!=='string'||!token.trim())return null
    const job=one('SELECT * FROM tools_jobs WHERE id=? AND token=?',Number(id),token)
    if(!job)return null
    const accounts=all(receipt
      ?'SELECT id,kind,status,step,result FROM tools_accounts WHERE job_id=? ORDER BY id'
      :'SELECT id,kind,email,new_email,status,step,result,created,finished FROM tools_accounts WHERE job_id=? ORDER BY id',
      job.id).map(a=>{
      const need_code=codeWaiters.has(a.id),code_label=codeWaiters.get(a.id)?.label||''
      if(!receipt)return {...a,need_code,code_label}
      return {id:a.id,kind:a.kind,status:a.status,need_code,code_label:need_code?code_label:'',stage:publicToolStage(a.step,a.status),reason:a.status==='failed'?publicFailureReason(a.result):''}
    })
    if(receipt){
      // Submission records store an empty hash for free use. Orders have no per-job link.
      const mode=job.cdk_hash===''?'free':job.cdk_hash?'card':'unknown'
      const {id,kind,status,total,success,fail}=job
      return {id,kind,status,total,success,fail,mode,accounts}
    }
    const stats=toolsStats(job.id)
    const {token:_,hash,cdk_hash,...safe}=job
    return {...safe,accounts,stats}
  }
  async function toolsExport(jobId,token,format){
    const job=one('SELECT * FROM tools_jobs WHERE id=? AND token=?',Number(jobId),String(token||''))
    check(job,'任务不存在')
    const fmt=String(format||'txt').toLowerCase()
    if(fmt==='sub2api'||fmt==='cpa'||fmt==='cpa-text'||fmt==='cockpit'){
      // 只有「邮箱转换格式」任务会拿到 OAuth 令牌，其他工具类型不支持转换格式
      check(job.kind==='login','仅邮箱转换格式任务支持该格式')
      const records=toolsRecords(job.id),base='tools-job-'+job.id
      if(fmt==='sub2api')return {filename:base+'-sub2api.json',type:'application/json;charset=utf-8',body:JSON.stringify(sub2apiExport(records),null,2)+'\n'}
      if(fmt==='cockpit')return {filename:base+'-cockpit.json',type:'application/json;charset=utf-8',body:JSON.stringify(cockpitExport(records),null,2)+'\n'}
      const files=cpaFiles(records)
      if(fmt==='cpa-text')return {filename:base+'-cpa.jsonl',type:'application/x-ndjson;charset=utf-8',body:files.map(f=>f.line).join('\n')+(files.length?'\n':'')}
      return {filename:base+'-cpa.zip',type:'application/zip',body:zipStore(files)}
    }
    if(fmt!=='txt')throw new Problem('不支持的导出格式')
    const rows=all('SELECT kind,email,new_email,status,step,result,created,finished FROM tools_accounts WHERE job_id=? ORDER BY id',job.id)
    const lines=rows.filter(r=>r.status==='done'&&r.result).map(r=>r.result)
    return lines.join('\n')+(lines.length?'\n':'')
  }
  async function toolsRunAccount(job,acc){
    const proxy=proxyFor(proxyList(),acc.email||acc.id,0)
    const onStep=s=>{try{run('UPDATE tools_accounts SET step=? WHERE id=?',String(s).slice(0,80),acc.id)}catch{}}
    const manualCode=label=>waitForCode(acc.id,label)
    try{
      const password=acc.password?decrypt(acc.password):''
      const secret=acc.secret?decrypt(acc.secret):''
      let result='',tokens=null
      if(job.kind==='email'){
        const getNewCode=acc.new_sms_url?undefined:()=>waitForCode(acc.id,'新邮箱验证码')
        await changeEmail({email:acc.email,password,totpSecret:secret,smsUrl:acc.sms_url,newEmail:acc.new_email,newSmsUrl:acc.new_sms_url||'',proxy,onStep,getNewCode,manualCode})
        result=(acc.new_sms_url?[acc.new_email,password,secret,acc.new_sms_url]:[acc.new_email,password,secret]).join('----')
      }else if(job.kind==='login'){
        const smsUrl=acc.sms_url
        const out=await login({
          email:acc.email,password,secret,proxy,phone:null,
          getCode:async()=>{
            let c=''
            if(smsUrl)c=await smsCode(smsUrl,{wait:true,timeoutMs:180000})
            if(!c)c=await waitForCode(acc.id,'邮箱验证码')
            return c
          },
          onStep
        })
        tokens=encrypt(JSON.stringify(out.tokens||{}))
        result=[acc.email,password,secret,acc.sms_url].join('----')
      }else if(job.kind==='change2fa'){
        const out=await change2FA({email:acc.email,password,totpSecret:secret,smsUrl:acc.sms_url,proxy,onStep,manualCode})
        result=[acc.email,password,out.secret,acc.sms_url].join('----')
      }else{
        const out=await enable2FA({email:acc.email,password,smsUrl:acc.sms_url,proxy,onStep,manualCode})
        result=[acc.email,password,out.secret,acc.sms_url].join('----')
      }
      run("UPDATE tools_accounts SET status='done',step='完成',result=?,tokens=?,finished=? WHERE id=?",result,tokens,Date.now(),acc.id)
      if(job.cdk_hash&&run('UPDATE tools_cards SET used=used+1,last=? WHERE hash=? AND used<total',Date.now(),job.cdk_hash).changes){
        // 工具卡已发生的扣次按整卡售价累计分摊，正式报表按流水入账
        const tc=one('SELECT id,price,total,used FROM tools_cards WHERE hash=?',job.cdk_hash)
        if(tc){
          const total=Number(tc.total||1),used=Number(tc.used||1),price=Number(tc.price||0)
          const revenue=Math.round(price*used/total)-Math.round(price*(used-1)/total)
          const t=Date.now()
          run('INSERT INTO tools_orders(card_id,revenue,day,created) VALUES(?,?,?,?)',tc.id,revenue,chinaDay(t),t)
        }
      }
    }catch(e){
      const w=codeWaiters.get(acc.id);if(w){clearTimeout(w.timer);codeWaiters.delete(acc.id)}
      run("UPDATE tools_accounts SET status='failed',result=?,finished=? WHERE id=?",String(e?.message||e).slice(0,300),Date.now(),acc.id)
    }
  }
  async function toolsProcess(){
    if(toolsActive>=toolsConcurrency())return
    const jobs=all("SELECT id,kind,cdk_hash FROM tools_jobs WHERE status IN ('pending','running')")
    for(const job of jobs){
      if(toolsActive>=toolsConcurrency())break
      const pending=all("SELECT * FROM tools_accounts WHERE job_id=? AND status='pending' ORDER BY id LIMIT 5",job.id)
      if(!pending.length){
        const remaining=one("SELECT count(*) n FROM tools_accounts WHERE job_id=? AND status IN ('pending','processing')",job.id).n
        if(!remaining){
          const succ=one("SELECT count(*) n FROM tools_accounts WHERE job_id=? AND status='done'",job.id).n
          const fail=one("SELECT count(*) n FROM tools_accounts WHERE job_id=? AND status='failed'",job.id).n
          run("UPDATE tools_jobs SET status='done',success=?,fail=?,finished=? WHERE id=?",succ,fail,Date.now(),job.id)
        }
        continue
      }
      run("UPDATE tools_jobs SET status='running' WHERE id=?",job.id)
      for(const acc of pending){
        if(toolsActive>=toolsConcurrency())break
        toolsActive++
        run("UPDATE tools_accounts SET status='processing' WHERE id=?",acc.id)
        toolsRunAccount(job,acc).catch(()=>{}).finally(()=>{toolsActive--})
      }
    }
  }
  // haha 通道：渠道余额低于阈值时，用后台囤的 haha CDK 自动 topup 进同一个 Key
  const hahaRefresh=new Set()
  let hahaBusy=false,hahaAt=0
  async function hahaProcess(){
    if(hahaBusy||Date.now()-hahaAt<30000)return
    hahaBusy=true;hahaAt=Date.now()
    try{
      // 充值后等该通道没有在途订单时再刷新目录，避免目录版本变化打断正在进行的取号
      for(const sid of [...hahaRefresh]){
        if(one("SELECT 1 FROM orders WHERE pid=? AND state IN ('buying','waiting','review') LIMIT 1",sid))continue
        hahaRefresh.delete(sid)
        listings.invalidate(sid)
        try{await listings.directory(sid,true)}catch{}
      }
      for(const {id} of all("SELECT id FROM sources WHERE kind='haha' AND enabled=1")){
        try{await hahaTopup(id)}catch{}
      }
    }finally{hahaBusy=false}
  }
  async function hahaTopup(sid){
    const row=one('SELECT * FROM sources WHERE id=?',sid)
    if(!row||row.kind!=='haha')return
    let cfg
    try{cfg=JSON.parse(decrypt(row.secret))||{}}catch{return}
    const api=source(sid)
    let wallets=await api.wallets()
    const threshold=Math.max(0,Math.round(Number(cfg.threshold)||0))
    const usedCdks=[]
    let topped=false
    if(threshold>0){
      const cdks=Array.isArray(cfg.cdks)?cfg.cdks.slice():[]
      for(const w of wallets){
        while(w.available<threshold&&cdks.length){
          const cdk=cdks[0],before=w.available
          let res
          try{ res=await api.topup(cdk) }
          catch(e){
            // 无效/已用/冲突的 CDK 直接丢弃，网络类错误留待下次重试
            if(e&&[400,404,409].includes(e.status)){cdks.shift();usedCdks.push(cdk);continue}
            break
          }
          cdks.shift();usedCdks.push(cdk);topped=true
          // 充值成功后再刷新余额；刷新失败不能当成充值失败再丢下一张 CDK
          try{
            const list=Array.isArray(res.wallets)&&res.wallets.length?res.wallets:await api.wallets()
            for(const x of list){const cur=wallets.find(y=>y.channel===x.channel);if(cur)cur.available=x.available}
          }catch{break}
          // CDK 按类型自动入账；充到别的渠道就换下一个渠道检查
          if(w.available<=before)break
        }
      }
    }
    if(usedCdks.length){
      // 只从「最新」配置里移除已核销的 CDK，不覆盖管理员期间改过的成本/阈值等配置
      const fresh=one('SELECT secret FROM sources WHERE id=?',sid)
      let latest=cfg
      try{latest=JSON.parse(decrypt(fresh.secret))||cfg}catch{}
      const remaining=(Array.isArray(latest.cdks)?latest.cdks:[]).filter(x=>!usedCdks.includes(x))
      latest.cdks=remaining
      run('UPDATE sources SET secret=? WHERE id=?',encrypt(JSON.stringify(latest)),sid)
      cfg=latest
    }
    if(topped)hahaRefresh.add(sid)
    const money=v=>{try{return dollars(String(v??'').trim())}catch{return 0}}
    const costOf=channel=>money(cfg.costs&&cfg.costs[channel]!=null?cfg.costs[channel]:cfg.cost)
    let total=0
    for(const w of wallets)total+=w.available*costOf(w.channel)
    run('UPDATE sources SET balance=?,checked=? WHERE id=?',Math.round(total/1e4)/100,Date.now(),sid)
  }
  let tickBusy=false,tickCount=0
  async function tick(){
    if(tickBusy)return
    tickBusy=true
    try{
      listings.sync().catch(()=>{})
      // 自动接码/账号工具/退款重试各有自己的并发保护，先启动，避免被等待中的上游 poll 拖住
      autoProcess().catch(()=>{})
      phoneRefundProcess().catch(()=>{})
      toolsProcess().catch(()=>{})
      hahaProcess().catch(()=>{})
      if(proxyList().length)proxyProbeAll().catch(()=>{})
      await orders.tick()
      if(++tickCount%100===0){try{db.exec('PRAGMA wal_checkpoint(PASSIVE)')}catch{}}
    }finally{tickBusy=false}
  }
  // Do not put cancelled rows or unresolved costs back into the active queue.
  function recoverInterrupted(){
    const now=Date.now()
    const stuck=all(`SELECT a.id,a.job_id,j.status,j.cdk_hash FROM auto_accounts a
      JOIN auto_jobs j ON j.id=a.job_id WHERE a.status IN ('processing','need_code')`)
    for(const acc of stuck)orderTxn(()=>{
      const closed=!['pending','running'].includes(acc.status)
      const cost=one(`SELECT count(*) n,count(CASE WHEN state='waiting' THEN 1 END) waiting
        FROM phone_orders WHERE account_id=? AND order_id IS NULL AND state!='refunded'`,acc.id)
      if(closed||cost.n){
        const note=closed?'作业已结束，中断记录待核对':cost.waiting?'服务重启中断，号码转退款':'服务重启中断，费用待核对'
        const card=one('SELECT id FROM cards WHERE hash=?',acc.cdk_hash)
        run("UPDATE auto_accounts SET status='failed',result=?,finished=?,cancel_scope=? WHERE id=?",note,now,acc.status==='cancelled'?'job':null,acc.id)
        bookFailedCost(card?.id,acc.id,'任务中断，仅核对成本',now)
        billing.recount(acc.job_id,now)
      }else{
        run('UPDATE auto_accounts SET status=?,result=? WHERE id=?','pending','服务重启后重新排队',acc.id)
      }
    })
    run("UPDATE tools_accounts SET status='failed',result='服务重启中断，请重新提交',finished=? WHERE status='processing'",now)
  }
  recoverInterrupted()
  db.exec('CREATE TABLE IF NOT EXISTS admin_password(id INTEGER PRIMARY KEY, salt TEXT NOT NULL, hash BLOB NOT NULL)')
  const team=openTeam({db,one,all,run,transaction:orderTxn})
  const config=openConfiguration({db,one,all,transaction:orderTxn,admin})
  const auditAs=installSettingsAudit(db)
  const maintenance=openMaintenance({db,path,key,one,all,run,transaction:orderTxn})
  const reviews=openReviewDesk({db,one,all,run,transaction:orderTxn})
  const sessions={
    password:()=>one('SELECT salt,hash FROM admin_password WHERE id=1'),
    changePassword(salt,hash){
      db.exec('BEGIN IMMEDIATE')
      try{
        run('INSERT OR REPLACE INTO admin_password VALUES(1,?,?)',salt,hash)
        db.exec('DELETE FROM sessions; DELETE FROM member_sessions; COMMIT;')
      }catch(e){db.exec('ROLLBACK');throw e}
    },
    set(hash,expires){
      run('DELETE FROM sessions WHERE expires<=?',Date.now())
      run('INSERT INTO sessions VALUES(?,?)',hash,expires)
    },
    get:hash=>one('SELECT expires FROM sessions WHERE hash=?',hash)?.expires,
    delete:hash=>run('DELETE FROM sessions WHERE hash=?',hash),
    signOut(hash,user){
      orderTxn(()=>{
        const result=user.role==='owner'?sessions.delete(hash):team.logout(hash)
        if(result.changes){
          run("INSERT INTO settings_events(at,category,actor) VALUES(?,'logout',?)",Date.now(),user.name)
          run('DELETE FROM settings_events WHERE id <= (SELECT max(id)-1000 FROM settings_events)')
        }
      })
    }
  }
  // ---------- 对外 API：密钥与发卡 ----------
  const apiKeyHash=token=>digest('mayu-api:'+String(token||''))
  function apiKeyCreate(b){
    const name=field(b.name,40)
    const kind=b.kind==='reseller'?'reseller':'client'
    let gid=null
    if(kind==='reseller'){
      gid=Number(b.gid)
      check(gid&&one('SELECT 1 FROM goods WHERE id=?',gid),'请选择要绑定的卡种')
    }
    const days=Number(b.expires_days||0)
    check(!b.expires_days||(Number.isInteger(days)&&days>=1&&days<=3650),'有效天数应为 1 至 3650')
    const expiresAt=days?Date.now()+days*86400000:null
    const ips=String(b.ip_whitelist||'').split(/[,\s]+/).map(x=>x.trim()).filter(Boolean)
    check(ips.length<=50&&ips.every(x=>/^[0-9a-fA-F:.]+$/.test(x)),'IP 白名单格式有误')
    const key='myk_'+randomBytes(16).toString('hex')
    const r=run('INSERT INTO api_keys(name,key_hash,prefix,kind,card_hash,gid,status,expires_at,ip_whitelist,created,calls) VALUES(?,?,?,?,?,?,1,?,?,?,0)',name,apiKeyHash(key),key.slice(0,12),kind,null,gid,expiresAt,ips.join(',')||null,Date.now())
    return {id:Number(r.lastInsertRowid),key}
  }
  function apiKeyList(){
    return all(`SELECT k.id,k.name,k.prefix,k.kind,k.gid,k.status,k.expires_at,k.ip_whitelist,k.created,k.last_used,k.calls,
      (SELECT name FROM goods WHERE id=k.gid) AS gname
      FROM api_keys k ORDER BY k.id DESC`)
  }
  function apiKeyAuth(token){
    const k=one('SELECT * FROM api_keys WHERE key_hash=?',apiKeyHash(token))
    if(!k)return null
    if(!k.status)return {error:'密钥已停用'}
    if(k.expires_at&&k.expires_at<Date.now())return {error:'密钥已过期'}
    return k
  }
  function apiKeyTouch(id){run('UPDATE api_keys SET last_used=?,calls=calls+1 WHERE id=?',Date.now(),id)}
  function apiKeyInfo(key){
    return {name:key.name,kind:key.kind,gid:key.gid,expires_at:key.expires_at,created:key.created,calls:key.calls,last_used:key.last_used}
  }
  // 发卡网可售卡：未使用、有明文、未通过发卡网发出、未被导出占用、未在自动接码在途、未过期（卡种需在架）
  const resellerFree="SELECT c.id,c.tail,c.code_enc,c.hash,c.created,c.firstAt,c.extraDays FROM cards c WHERE c.gid=? AND c.state='fresh' AND c.used=0 AND c.code_enc IS NOT NULL AND coalesce(c.exported,0)=0 AND NOT EXISTS(SELECT 1 FROM reseller_cards r WHERE r.card_id=c.id) AND NOT EXISTS(SELECT 1 FROM auto_accounts a JOIN auto_jobs j ON j.id=a.job_id JOIN cards c2 ON c2.hash=j.cdk_hash WHERE c2.id=c.id AND j.status IN ('pending','running') AND a.status IN ('pending','processing','confirm','need_code')) ORDER BY c.id"
  function resellerSellable(gid,plan,now){
    return all(resellerFree,gid).filter(c=>{const until=cardUntilOf(c,plan);return until==null||until>now})
  }
  function resellerIssue(key,orderNo){
    const no=String(orderNo||'').trim()
    check(no&&no.length<=80,'缺少发卡网订单号 order_no')
    const ex=one('SELECT * FROM reseller_cards WHERE key_id=? AND order_no=?',key.id,no)
    if(ex){
      const c=one('SELECT code_enc,tail,hash FROM cards WHERE id=?',ex.card_id)
      // 原卡必须还在且标识一致，绝不能用复用了编号的新卡顶替
      check(c&&c.code_enc&&(!ex.hash||ex.hash===c.hash),'该订单的卡密已不可用，请联系管理员处理')
      return {code:decrypt(c.code_enc),tail:c.tail,order_no:no,repeated:true}
    }
    const gid=Number(key.gid)
    check(gid,'该密钥未绑定卡种')
    db.exec('BEGIN IMMEDIATE')
    try{
      const g=one('SELECT id,enabled,plan FROM goods WHERE id=?',gid)
      check(g&&g.enabled,'该卡种已下架，暂停发卡')
      const plan=g.plan?JSON.parse(g.plan):null
      let card=resellerSellable(gid,plan,Date.now())[0]
      if(!card){
        const r=admin('issue',{id:gid,count:1},true)
        const cid=one('SELECT id FROM cards WHERE hash=?',codeHash(r.codes[0])).id
        card=one('SELECT id,tail,code_enc,hash FROM cards WHERE id=?',cid)
      }
      check(card&&card.code_enc,'卡密不可用')
      run('INSERT INTO reseller_cards(key_id,order_no,card_id,tail,hash,created) VALUES(?,?,?,?,?,?)',key.id,no,card.id,card.tail,card.hash||'',Date.now())
      db.exec('COMMIT')
      return {code:decrypt(card.code_enc),tail:card.tail,order_no:no,repeated:false}
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  function resellerStock(key){
    const gid=Number(key.gid)
    check(gid,'该密钥未绑定卡种')
    const g=one('SELECT id,enabled,plan FROM goods WHERE id=?',gid)
    if(!g||!g.enabled)return {gid,available:0}
    const plan=g.plan?JSON.parse(g.plan):null
    return {gid,available:resellerSellable(gid,plan,Date.now()).length}
  }
  const active=()=>claiming>0||!!one("SELECT 1 FROM cards WHERE state IN ('buying','waiting') LIMIT 1")||!!one("SELECT 1 FROM auto_jobs WHERE status IN ('pending','running') LIMIT 1")||!!one("SELECT 1 FROM tools_jobs WHERE status IN ('pending','running') LIMIT 1")
  return {admin,adminRequest:config.request,team,maintenance,auditAs,limitedOverview,apiDocEnabled:()=>one('SELECT api_doc FROM settings WHERE id=1')?.api_doc===1,redeem,redeemHash,tick,catalog,resourceSummary,slug,sessions,active,projectIcon:projects.icon,close:()=>db.close(),apiKeyAuth,apiKeyTouch,apiKeyInfo,resellerIssue,resellerStock,autoValidateHash,autoSubmitHash,toolsValidateHash,
    autoValidate,autoSubmit,autoJob,autoCancel,autoConfirm,autoCode,autoExport,adminAutoJobs,adminAutoExport,
    toolsValidate,toolsSubmit,toolsJob,toolsExport,toolsCode}
}

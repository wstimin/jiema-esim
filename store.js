import {DatabaseSync} from 'node:sqlite'
import {createCipheriv,createDecipheriv,randomBytes,createHash} from 'node:crypto'
import {adapter,grizzly,endpoint,Problem,Declined,dollars} from './providers.js'

export const digest=s=>createHash('sha256').update(s).digest('hex')
const codeHash=s=>digest(s.toUpperCase().replace(/[-\s]/g,''))
function check(ok,msg='输入有误') {if(!ok)throw new Problem(msg)}
function field(s,n=40) {check(typeof s==='string' && s.trim() && s.trim().length<=n,'请检查必填字段和长度');return s.trim()}
function decimal(n,max) {check(/^\d+(\.\d{1,4})?$/.test(String(n)) && Number(n)<=max,'请检查金额或倍率');return Number(n)}
function serviceOf(b) {
  const service=field(b.service,24),country=field(b.country,6)
  check(/^[a-zA-Z0-9_-]+$/.test(service) && /^\d+$/.test(country),'请填写服务代码及数字国家代码')
  return {service,country}
}
export function openStore(path,key,make=adapter) {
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
    "CREATE INDEX IF NOT EXISTS bystate ON cards(state,last)")
  run("INSERT OR IGNORE INTO settings VALUES(1,'码屿','',7.2,?)",encrypt('mayu'))
  db.exec("CREATE TABLE IF NOT EXISTS entrance(id INTEGER PRIMARY KEY,slug TEXT NOT NULL);" +
    "INSERT OR IGNORE INTO entrance VALUES(1,'admin');" +
    "CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,expires INTEGER NOT NULL)")
  const slug=()=>one('SELECT slug FROM entrance').slug
  const settings=()=>one('SELECT brand,contact,fx FROM settings')
  check(decrypt(one('SELECT proof FROM settings').proof)==='mayu','数据库密钥不匹配')
  run("INSERT OR IGNORE INTO sources(id,name,kind,url,secret) VALUES(1,'内置模拟通道','demo','','')")
  run("INSERT OR IGNORE INTO goods(id,pid,name,region,service,country,cap,price,fx,stock,synced) VALUES(1,1,'演示短信','美国','demo','12',200000,200,7.2,100,?)",Date.now())
  run("UPDATE cards SET state='review',note='下单期间服务重启，请核对上游账单' WHERE state='buying'")
  const source=id=>{
    const p=one('SELECT * FROM sources WHERE id=?',Number(id))
    check(p,'供应商不存在')
    return make({...p,secret:decrypt(p.secret)})
  }
  function catalog(){
    const products=all("SELECT g.id,g.name,g.region,g.price,g.stock,g.synced FROM goods g JOIN sources p ON g.pid=p.id WHERE g.enabled=1 AND p.enabled=1 AND p.kind!='demo' ORDER BY g.id DESC")
    const {brand,contact}=settings()
    return {brand,contact,products,defaultLogin:slug()==='admin'}
  }
  const join=' FROM cards c JOIN goods g ON c.gid=g.id JOIN sources p ON p.id=g.pid '
  function admin(action,b) {
    const id=Number(b.id)
    switch(action) {
      case 'overview': return {
        ...settings(),slug:slug(),
        sources:all('SELECT id,name,kind,url,enabled FROM sources'),
        goods:all('SELECT * FROM goods ORDER BY id DESC'),
        totals:one("SELECT count(*) AS count, COALESCE(sum(g.price),0) AS sales, COALESCE(sum(round(c.cost*g.fx/10000)),0) AS spend"+join+"WHERE c.state='done' AND p.kind!='demo'"),
        cards:all('SELECT c.id,c.tail,c.state,c.created,c.started,c.expires,c.ref,c.cost,c.note,g.name,g.region,g.fx,g.price,p.name AS provider,p.kind'+join+
          "WHERE c.tail LIKE ? ORDER BY c.id DESC LIMIT 200",'%'+String(b.q||'').replace(/[^a-zA-Z0-9]/g,'').slice(-6))
      }
      case 'entrance':{
        const path=field(b.slug,49).replace(/^\//,'')
        check(/^[A-Za-z0-9_-]{3,48}$/.test(path)&&!/^(api|health)$/i.test(path),'请输入 3 至 48 位字母、数字、短横线或下划线，不能使用 api 或 health')
        run('UPDATE entrance SET slug=? WHERE id=1',path)
        return {slug:path}
      }
      case 'settings':{
        const fx=decimal(b.fx,10000)
        check(fx>0 && typeof b.contact==='string' && b.contact.length<=160,'请检查汇率或购买说明')
        run('UPDATE settings SET brand=?,contact=?,fx=?',field(b.brand,16),b.contact.trim(),fx)
        break
      }
      case 'source':{
        const name=field(b.name),kind=b.kind
        check(['grizzly','compatible'].includes(kind),'请选择供应商类型')
        const url=kind==='grizzly'?grizzly:endpoint(b.url)
        const secret=encrypt(field(b.secret,512))
        if(id) {
          const old=one('SELECT * FROM sources WHERE id=?',id)
          check(old && old.kind===kind && old.url===url,'更换平台或地址请新建供应商')
          check(!one("SELECT c.id"+join+"WHERE g.pid=? AND c.state IN ('buying','waiting','review')",id),'请先处理该通道未结束的订单')
          run('UPDATE sources SET name=?,secret=? WHERE id=?',name,secret,id)
        }else{
          check(!one('SELECT id FROM sources WHERE name=?',name),'供应商名称重复')
          run('INSERT INTO sources(name,kind,url,secret) VALUES(?,?,?,?)',name,kind,url,secret)
        }
        break
      }
      case 'balance':return source(id).balance().then(balance=>({balance}))
      case 'quote':return source(b.pid).quote(serviceOf(b))
      case 'sync':{
        const g=one('SELECT * FROM goods WHERE id=?',id)
        check(g,'找不到商品')
        return source(g.pid).quote(g).then(q=>{
          run('UPDATE goods SET stock=?,synced=? WHERE id=?',q.cost<=g.cap?q.stock:0,Date.now(),id)
          return q
        })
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
        check(id>1,'模拟通道仅供后台测试')
        run('UPDATE '+table+' SET enabled=1-enabled WHERE id=?',id)
        break
      }
      case 'issue':{
        check(one('SELECT g.id FROM goods g JOIN sources p ON p.id=g.pid WHERE g.id=? AND g.enabled=1 AND p.enabled=1',id),'该商品或供应商已停用')
        const count=Number(b.count)
        check(Number.isInteger(count)&&count>=1&&count<=100,'每次可生成 1 至 100 张')
        const codes=[]
        db.exec('BEGIN IMMEDIATE')
        try{
          for(let i=0;i<count;i++){
            const code='MY-'+randomBytes(15).toString('hex').toUpperCase().match(/.{6}/g).join('-')
            run('INSERT INTO cards(hash,tail,gid,created) VALUES(?,?,?,?)',codeHash(code),code.slice(-6),id,Date.now())
            codes.push(code)
          }
          db.exec('COMMIT')
        }catch(e){db.exec('ROLLBACK');throw e}
        return {codes}
      }
      case 'resolve':{
        const row=one('SELECT state FROM cards WHERE id=?',id)
        check(row && ((row.state==='fresh'&&b.state==='void') || (row.state==='review'&&['fresh','void'].includes(b.state))),'当前状态不可操作')
        run("UPDATE cards SET state=?,ref=NULL,started=NULL,expires=NULL,cost=NULL,phone=NULL,sms=NULL,note=NULL,last=0 WHERE id=?",b.state,id)
        break
      }
      default:throw new Problem('接口不存在')
    }
    return {ok:true}
  }
  const get=hash=>one('SELECT c.*,g.name,g.region,g.pid,g.service,g.country,g.cap,p.enabled AS active,p.kind'+join+'WHERE c.hash=?',hash)
  const polling=new Set()
  async function update(row){
    const now=Date.now()
    if(row.state!=='waiting'||now-row.last<9500||polling.has(row.id))return
    if(!run("UPDATE cards SET last=? WHERE id=? AND state='waiting' AND last=?",now,row.id,row.last).changes)return
    polling.add(row.id)
    let result
    try {result=await source(row.pid).poll(row.ref)} catch {result={state:'waiting'}}
    finally {polling.delete(row.id)}
    if(result.state==='waiting' && now>=row.expires) result={state:'review',note:'号码到期，请核对上游是否扣费'}
    if(result.state!=='waiting')run("UPDATE cards SET state=?,sms=?,note=? WHERE id=? AND state='waiting'",result.state,result.sms?encrypt(result.sms):null,result.note||null,row.id)
  }
  async function redeem({code,claim}){
    const hash=codeHash(field(code,80))
    let r=get(hash)
    check(r && r.state!=='void','兑换码无效或已停用')
    if(r.state==='fresh'){
      check(claim===true,'此码尚未兑换，请手动领取')
      check(r.active,'供应商暂不可用，请联系商家')
      const now=Date.now()
      if(run("UPDATE cards SET state='buying',started=?,note=NULL WHERE id=? AND state='fresh'",now,r.id).changes){
        try {
          const a=await source(r.pid).buy(r)
          run("UPDATE cards SET state='waiting',ref=?,phone=?,cost=?,expires=?,last=? WHERE id=?",a.ref,encrypt(a.phone),a.cost,now+a.ttl,now,r.id)
        } catch(e){
          const declined=e instanceof Declined
          run("UPDATE cards SET state=?,note=? WHERE id=?",declined?'fresh':'review',e instanceof Problem?e.message:'下单结果不明',r.id)
          if(declined)throw new Problem('当前通道不可用，兑换码未核销，请稍后重试或联系商家')
        }
      }
    }else await update(r)
    r=get(hash)
    const {name,region,tail,id,expires,state,kind}=r
    const visible=['waiting','done'].includes(state)&&expires>Date.now()
    return {name,region,tail,id,expires,serverTime:Date.now(),state:!visible&&['done','waiting'].includes(state)?'expired':state,
      demo:kind==='demo',phone:visible?decrypt(r.phone):'',sms:visible?decrypt(r.sms):''}
  }
  async function tick(){
    run("UPDATE cards SET phone=NULL,sms=NULL WHERE expires<=? AND phone IS NOT NULL AND state!='waiting'",Date.now())
    const rows=all("SELECT c.*,g.pid"+join+"WHERE c.state='waiting' AND c.last<=? ORDER BY c.last LIMIT 20",Date.now()-9500)
    await Promise.all(rows.map(update))
  }
  const sessions={
    set(hash,expires){
      run('DELETE FROM sessions WHERE expires<=?',Date.now())
      run('INSERT INTO sessions VALUES(?,?)',hash,expires)
    },
    get:hash=>one('SELECT expires FROM sessions WHERE hash=?',hash)?.expires,
    delete:hash=>run('DELETE FROM sessions WHERE hash=?',hash)
  }
  const active=()=>!!one("SELECT 1 FROM cards WHERE state IN ('buying','waiting') LIMIT 1")
  return {admin,redeem,tick,catalog,slug,sessions,active,close:()=>db.close()}
}

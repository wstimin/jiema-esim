import {Problem} from './providers.js'
import {randomBytes} from 'node:crypto'

const key=(pid,local)=>pid+':'+local
const check=(ok,message)=>{if(!ok)throw new Problem(message)}
const normalized=s=>s.trim().normalize('NFKC').toLowerCase()

// 国家接码价区间：{"US":{min:0.1,max:0.25}}，min 0 表示不限下限，max 0 表示不限上限
function parseBands(raw){
  let data={}
  try{data=JSON.parse(raw||'{}')}catch{return {}}
  if(!data||typeof data!=='object'||Array.isArray(data))return {}
  const out={}
  for(const [code,v] of Object.entries(data)){
    if(!v||typeof v!=='object')continue
    const min=Number(v.min)||0,max=Number(v.max)||0
    if(min<0||max<0||(min&&max&&min>max))continue
    if(!min&&!max)continue
    out[code]={min,max}
  }
  return out
}
function normalizeBands(input){
  if(input==null)return {ok:true,value:{}}
  if(typeof input!=='object'||Array.isArray(input))return {ok:false,message:'请检查接码价区间'}
  const value={}
  for(const [code,v] of Object.entries(input)){
    if(!v||typeof v!=='object')return {ok:false,message:'请检查接码价区间'}
    const min=Number(v.min||0),max=Number(v.max||0)
    if(!Number.isFinite(min)||!Number.isFinite(max)||min<0||max<0)return {ok:false,message:'接码价须为非负数字'}
    if(min>0&&max>0&&min>max)return {ok:false,message:'接码价下限不能高于上限'}
    if(!min&&!max)continue
    if(min>99999||max>99999)return {ok:false,message:'接码价过大'}
    value[String(code)]={min:Math.round(min*1e6)/1e6,max:Math.round(max*1e6)/1e6}
  }
  return {ok:true,value}
}
// The upstream index may grow on each sync. Only explicit project links enter the storefront.
export function openProjects({db,one,all,run,registry}){
  const existing=one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'")
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const result=fn();db.exec('COMMIT');registry.invalidate();return result}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  if(existing&&!all('PRAGMA table_info(projects)').some(c=>c.name==='bands'))db.exec("ALTER TABLE projects ADD COLUMN bands TEXT DEFAULT '{}'")
  if(!existing)transaction(()=>{
    db.exec(`CREATE TABLE projects(id INTEGER PRIMARY KEY,code TEXT UNIQUE,name TEXT,category TEXT DEFAULT '',bands TEXT DEFAULT '{}',
      enabled INTEGER,regions TEXT DEFAULT '[]',icon BLOB,version INTEGER DEFAULT 1);
      CREATE TABLE project_links(pid INTEGER REFERENCES sources(id),local TEXT,
      project INTEGER REFERENCES projects(id),active INTEGER DEFAULT 1,PRIMARY KEY(pid,local));
      CREATE INDEX project_routes ON project_links(project);`)
    // Previously every synced row was enabled by default. Only selected scopes indicate intent.
    const codes=new Set()
    for(const g of all('SELECT pid,plan FROM goods WHERE plan IS NOT NULL')){
      for(const code of JSON.parse(g.plan).services){
        const global=g.pid?registry.lookup(g.pid,'services',code)?.code:code
        if(global)codes.add(global)
      }
    }
    for(const code of codes){
      const source=one("SELECT * FROM units WHERE kind='services' AND code=?",code)
      if(!source)continue
      const id=run('INSERT INTO projects(code,name,enabled) VALUES(?,?,?)',code,source.name,source.enabled).lastInsertRowid
      run("INSERT INTO project_links(pid,local,project) SELECT pid,local,? FROM links WHERE kind='services' AND unit=?",id,source.id)
    }
  })
  let cached,rev
  function index(){
    if(cached&&rev===registry.revision())return cached
    const list=all('SELECT id,code,name,category,enabled,regions,bands,version,icon IS NOT NULL hasIcon FROM projects ORDER BY id DESC')
    const byId=new Map(),routes=new Map()
    for(const p of list){
      p.regions=JSON.parse(p.regions);p.bands=parseBands(p.bands);p.links=[];p.kind='services';p.alias=p.category
      byId.set(p.id,p)
    }
    for(const link of all(`SELECT b.pid,b.local,b.project,b.active,l.name,l.listed,s.enabled AS available
      FROM project_links b LEFT JOIN links l ON l.pid=b.pid AND l.local=b.local AND l.kind='services'
      JOIN sources s ON s.id=b.pid ORDER BY s.priority,s.id`)){
      const p=byId.get(link.project)
      p.links.push(link)
      if(link.active&&link.listed&&link.available)routes.set(key(link.pid,link.local),p)
    }
    rev=registry.revision()
    cached={list,byId,routes}
    return cached
  }
  function library(b){
    const limit=[10,20,50,100].includes(+b.size)?+b.size:20
    const page=Number.isSafeInteger(+b.page)&&+b.page>0&&+b.page<=1e7?+b.page:1
    const args=[],q=String(b.q||'').trim().toLowerCase().slice(0,100)
    let from=` FROM links l JOIN sources s ON s.id=l.pid
      LEFT JOIN project_links m ON m.pid=l.pid AND m.local=l.local LEFT JOIN projects p ON p.id=m.project
      WHERE l.kind='services' AND l.listed=1 AND s.kind!='demo'`
    if(q){from+=" AND instr(lower(l.name||' '||l.local||' '||l.alias||' '||s.name),?)>0";args.push(q)}
    if(b.pid){from+=' AND l.pid=?';args.push(Number(b.pid))}
    if(b.state==='on')from+=' AND m.project IS NOT NULL'
    if(b.state==='off')from+=' AND m.project IS NULL'
    if(b.pick){from+=' AND (m.project IS NULL OR m.project=?)';args.push(Number(b.pick))}
    const total=one('SELECT count(*) n'+from,...args).n
    const rows=all(`SELECT l.pid,l.local,l.name,s.enabled,m.project,m.active,p.name attached,p.enabled published`+
      from+' ORDER BY l.name,l.pid,l.local LIMIT ? OFFSET ?',...args,limit,(page-1)*limit)
    return {total,rows}
  }
  function save(b){
    const current=b.id?index().byId.get(Number(b.id)):null
    if(b.id)check(current&&+b.version===current.version,'项目已被修改，请刷新后重试')
    const name=String(b.name||'').trim(),category=String(b.category||'').trim()
    check(name&&name.length<=100&&category.length<=32,'请检查项目名称和分类')
    check(!index().list.some(p=>p.id!==current?.id&&normalized(p.name)===normalized(name)),'前台项目名称已存在，请编辑已有项目')
    check(Array.isArray(b.regions)&&b.regions.length<=500,'请检查国家范围')
    const bands=normalizeBands(b.bands)
    check(bands.ok,bands.message)
    for(const code of b.regions)check(typeof code==='string'&&one("SELECT 1 FROM units WHERE kind='countries' AND code=?",code),'国家目录有变化，请重新选择')
    check(Array.isArray(b.links)&&b.links.length<=500,'请检查关联数量')
    const seen=new Set()
    let suggested
    for(const x of b.links){
      check(x&&Number.isSafeInteger(x.pid)&&typeof x.local==='string'&&typeof x.active==='boolean','请检查供应商或服务代码')
      const k=key(x.pid,x.local)
      check(!seen.has(k),'同一上游服务不能重复关联')
      seen.add(k)
      const entry=one("SELECT l.listed,u.code FROM links l JOIN units u ON u.id=l.unit WHERE l.kind='services' AND l.pid=? AND l.local=?",x.pid,x.local)
      const bound=one('SELECT project FROM project_links WHERE pid=? AND local=?',x.pid,x.local)
      check(!bound||bound.project===current?.id,'上游服务已关联其他项目，请先解除原关联')
      check(entry&&(entry.listed||bound),'上游服务已变更，请重新选择')
      suggested??=entry.code
    }
    const enabled=b.enabled===true?1:0
    check(!enabled||b.links.some(x=>x.active&&one("SELECT 1 FROM links WHERE pid=? AND kind='services' AND local=? AND listed=1",x.pid,x.local)),'上架前请至少启用一条有效上游关联')
    let icon
    if(b.icon!=null){
      check(typeof b.icon==='string'&&b.icon.length<=33000,'图标过大')
      icon=b.icon?Buffer.from(b.icon,'base64'):null
      if(icon)check(icon.length>=33&&icon.subarray(0,16).toString('hex')==='89504e470d0a1a0a0000000d49484452'&&
        icon.readUInt32BE(16)===64&&icon.readUInt32BE(20)===64&&icon.subarray(-8).toString('hex')==='49454e44ae426082','请重新选择有效图片')
    }
    const regions=JSON.stringify([...new Set(b.regions)])
    const bandJson=JSON.stringify(bands.value)
    return transaction(()=>{
      let id=current?.id
      if(id){
        run('UPDATE projects SET name=?,category=?,enabled=?,regions=?,bands=?,version=version+1 WHERE id=?',name,category,enabled,regions,bandJson,id)
        run('DELETE FROM project_links WHERE project=?',id)
      }else{
        const code=suggested&&!one('SELECT 1 FROM projects WHERE code=?',suggested)?suggested:'p'+randomBytes(8).toString('hex')
        id=run('INSERT INTO projects(code,name,category,enabled,regions,bands) VALUES(?,?,?,?,?,?)',code,name,category,enabled,regions,bandJson).lastInsertRowid
      }
      if(icon!==undefined)run('UPDATE projects SET icon=? WHERE id=?',icon,id)
      for(const x of b.links)run('INSERT INTO project_links VALUES(?,?,?,?)',x.pid,x.local,id,Number(x.active))
      return {id}
    })
  }
  function toggle(b){
    const p=index().byId.get(Number(b.id))
    check(p&&p.version===+b.version,'项目已变化，请刷新后重试')
    check(p.enabled||p.links.some(x=>x.active&&x.listed),'请先关联有效的上游服务')
    run('UPDATE projects SET enabled=1-enabled,version=version+1 WHERE id=?',p.id)
    registry.invalidate()
    return {ok:true}
  }
  const icon=id=>one('SELECT icon FROM projects WHERE id=?',id)?.icon
  return {index,library,save,toggle,icon,lookup:(pid,local)=>index().routes.get(key(pid,local))}
}

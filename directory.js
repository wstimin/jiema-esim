import {Problem} from './providers.js'

// A supplier code has meaning only within that supplier and directory.
export function openDirectory({db,all,one,run}){
  db.exec(`CREATE TABLE IF NOT EXISTS units(
    id INTEGER PRIMARY KEY,kind TEXT,code TEXT,name TEXT,enabled INTEGER DEFAULT 1,
    UNIQUE(kind,code));
    CREATE TABLE IF NOT EXISTS links(
    pid INTEGER,kind TEXT,local TEXT,unit INTEGER REFERENCES units(id),name TEXT,alias TEXT,listed INTEGER,
    PRIMARY KEY(pid,kind,local));
    CREATE TABLE IF NOT EXISTS routing(id INTEGER PRIMARY KEY, strategy TEXT);
    INSERT OR IGNORE INTO routing VALUES(1,'cost');`)
  let revision=0, snapshot
  const invalidate=()=>{snapshot=null;revision++}
  const match=s=>s.normalize('NFKC').toLowerCase().trim()
  const key=(pid,kind,code)=>[pid,kind,code].join(':')
  function ingest(pid,data){
    db.exec('BEGIN IMMEDIATE')
    try{
      const links=new Map(all('SELECT * FROM links WHERE pid=?',pid).map(x=>[key(pid,x.kind,x.local),x.unit]))
      run('UPDATE links SET listed=0 WHERE pid=?',pid)
      for(const kind of ['services','countries']){
        const units=all('SELECT * FROM units WHERE kind=?',kind)
        const names=new Map(units.map(x=>[match(x.name),x.id]))
        const codes=new Set(units.map(x=>x.code))
        let next=999999
        for(const item of data[kind]){
          const name=match(item.name)
          let unit=links.get(key(pid,kind,item.code))||names.get(name)
          if(!unit){
            let code=item.code
            while(codes.has(code))code=String(next--)
            unit=run('INSERT INTO units(kind,code,name) VALUES(?,?,?)',kind,code,item.name).lastInsertRowid
            codes.add(code);names.set(name,unit)
          }
          run('INSERT OR REPLACE INTO links VALUES(?,?,?,?,?,?,1)',pid,kind,item.code,unit,item.name,item.alias||'')
        }
      }
      db.exec('COMMIT')
      invalidate()
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  for(const row of all('SELECT * FROM directories WHERE pid NOT IN (SELECT pid FROM links)'))ingest(row.pid,JSON.parse(row.body))
  function index(){
    if(snapshot)return snapshot
    const units=new Map(all('SELECT * FROM units ORDER BY name').map(x=>[x.id,{...x,links:[]}]))
    const locals=new Map()
    for(const link of all('SELECT * FROM links')){
      const unit=units.get(link.unit)
      locals.set(key(link.pid,link.kind,link.local),unit)
      if(link.listed)unit.links.push(link)
    }
    const list=[...units.values()]
    for(const unit of list){
      unit.alias=[...new Set(unit.links.flatMap(x=>[x.name,x.alias,x.local]))].filter(x=>x&&x!==unit.name).join(' ')
    }
    snapshot={list,units,locals}
    return snapshot
  }
  const lookup=(pid,kind,code)=>index().locals.get(key(pid,kind,code))
  function manage(b){
    const unit=index().units.get(Number(b.id))
    if(unit?.kind!=='countries')throw new Problem('国家或地区不存在')
    if(b.action==='toggle')run('UPDATE units SET enabled=1-enabled WHERE id=?',unit.id)
    else if(b.action==='move'){
      const target=index().units.get(Number(b.target))
      if(!target||target.kind!==unit.kind)throw new Problem('请选择同类目录')
      const result=run('UPDATE links SET unit=? WHERE pid=? AND kind=? AND local=? AND unit=? AND listed=1',
        target.id,Number(b.pid),unit.kind,String(b.local),unit.id)
      if(!result.changes)throw new Problem('关联已变化，请刷新后重试')
    }else if(b.action==='rename'){
      const name=String(b.name||'').trim()
      if(!name||name.length>100||index().list.some(x=>x.kind===unit.kind&&x.id!==unit.id&&match(x.name)===match(name)))throw new Problem('名称无效或重复')
      run('UPDATE units SET name=? WHERE id=?',name,unit.id)
    }else throw new Problem('操作无效')
    invalidate()
    return {ok:true}
  }
  const strategy=()=>one('SELECT strategy FROM routing').strategy
  return {ingest,index,lookup,manage,invalidate,strategy,revision:()=>revision}
}

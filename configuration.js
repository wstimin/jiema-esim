import {Problem} from './providers.js'
import {createHash} from 'node:crypto'

const groups={
  exchangeRate:['fx'],proxy:['auto_proxy','auto_proxy_type','auto_proxy_enabled'],
  phone:['phone_verify','phone_channel','phone_service','phone_wait','phone_max'],
  concurrency:['auto_concurrency','tools_concurrency'],toolsSettings:['tools_enabled','tools_cdk','tools_price'],
  strategy:['strategy'],source:['name','kind','url','enabled','priority','secret',
    'price_manual_min','price_manual_max','price_auto_min','price_auto_max']
}
const ensure=(ok,message)=>{if(!ok)throw new Problem(message)}
function integer(value,min,max){
  ensure(['number','string'].includes(typeof value)&&/^\d+$/.test(value)&&Number(value)>=min&&Number(value)<=max,'请检查整数范围，未保存任何修改')
}
function flag(value){
  ensure([true,false,0,1,'on','',undefined].includes(value),'开关值无效')
  return !!value
}
export function openConfiguration({db,one,all,transaction,admin}){
  // Revisions contain no configuration payload. A balance refresh is not an edit.
  db.exec(`CREATE TABLE IF NOT EXISTS config_revisions(
    section TEXT NOT NULL, ref INTEGER NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(section,ref)
  );
  CREATE INDEX IF NOT EXISTS config_order_state ON orders(pid,state);
  CREATE INDEX IF NOT EXISTS config_phone_state ON phone_orders(pid,state);
  CREATE TABLE IF NOT EXISTS phone_supplier_history(
    record INTEGER PRIMARY KEY REFERENCES phone_orders(id) ON DELETE CASCADE, name TEXT NOT NULL);
  CREATE TEMP TRIGGER snapshot_supplier_name BEFORE UPDATE OF name ON main.sources
    WHEN OLD.name IS NOT NEW.name BEGIN
      INSERT OR IGNORE INTO phone_supplier_history(record,name)
        SELECT id,OLD.name FROM phone_orders WHERE pid=OLD.id;
    END;`)
  for(const [section,keys] of Object.entries(groups)){
    const source=section==='source'
    const table=source?'sources':section==='strategy'?'routing':'settings'
    db.exec(`CREATE TEMP TRIGGER revision_${section} AFTER UPDATE ON main.${table}
      WHEN ${keys.map(k=>'OLD.'+k+' IS NOT NEW.'+k).join(' OR ')}
      BEGIN
        INSERT INTO config_revisions(section,ref,version) VALUES('${section}',${source?'NEW.id':0},2)
          ON CONFLICT(section,ref) DO UPDATE SET version=version+1;
      END`)
  }
  const revision=(section,ref=0)=>one('SELECT version FROM config_revisions WHERE section=? AND ref=?',section,ref)?.version??1
  const versions=()=>Object.fromEntries(Object.keys(groups).filter(k=>k!=='source').map(k=>[k,revision(k)]))
  function current(section,version,id=0){
    ensure(version===revision(section,id),'配置已变更或页面版本过旧，请刷新后重新核对')
  }
  function pending(id){
    const counts=table=>one(`SELECT count(*) n FROM ${table} WHERE pid=? AND state IN ('buying','waiting','review','to_refund')`,id).n
    return {orders:counts('orders'),phones:counts('phone_orders')}
  }
  // Show explicit bindings separately from the shared pool. A project can lose
  // its last link only when the selected suppliers are considered together.
  function suppliers(){
    // Group references once for the entire list. UNION deduplicates pid + bind.
    const list=all(`WITH direct(id,pid) AS (
        SELECT id,pid FROM goods WHERE pid IS NOT NULL
        UNION SELECT id,CAST(bind AS INTEGER) FROM goods WHERE bind IS NOT NULL
      ), totals AS (SELECT pid,count(*) n FROM direct GROUP BY pid)
      SELECT s.id,s.name,s.enabled,coalesce(r.version,1) version,coalesce(t.n,0) goods,
        (SELECT count(DISTINCT project) FROM project_links WHERE pid=s.id) projects,
        (SELECT count(*) FROM orders WHERE pid=s.id AND state IN ('buying','waiting','review','to_refund')) orders,
        (SELECT count(*) FROM phone_orders WHERE pid=s.id AND state IN ('buying','waiting','review','to_refund')) phones
      FROM sources s LEFT JOIN totals t ON t.pid=s.id
      LEFT JOIN config_revisions r ON r.section='source' AND r.ref=s.id WHERE s.kind!='demo'`)
    return new Map(list.map(row=>[row.id,row]))
  }
  function preview({ids,enabled,versions:expected}){
    ensure(typeof enabled==='boolean'&&Array.isArray(ids)&&ids.length>0&&ids.length<=500&&
      ids.every(id=>Number.isSafeInteger(id)&&id>0)&&new Set(ids).size===ids.length,'请选择有效的供应商')
    const rows=suppliers()
    const selected=ids.map(id=>{
      const item=rows.get(id)
      ensure(item,'供应商列表已变化，请刷新')
      ensure(expected?.[id]===item.version,'供应商配置已变更，请刷新后核对')
      return item
    })
    const changed=selected.filter(s=>!!s.enabled!==enabled)
    ensure(changed.length,'选中供应商均已处于目标状态')
    const keys=changed.map(s=>s.id)
    const args=keys.map(()=>'?').join(',')
    const projects=enabled?[]:all(`SELECT p.id,p.name FROM projects p
      JOIN project_links b ON b.project=p.id JOIN sources s ON s.id=b.pid
      JOIN links l ON l.pid=b.pid AND l.local=b.local AND l.kind='services'
      WHERE p.enabled=1 AND b.active=1 AND l.listed=1 AND s.enabled=1 AND s.kind!='demo'
      GROUP BY p.id HAVING sum(CASE WHEN b.pid IN (${args}) THEN 0 ELSE 1 END)=0 ORDER BY p.id`,...keys)
    const goods=all(`SELECT id,name,enabled FROM goods WHERE pid IN (${args})
      OR CAST(bind AS INTEGER)
      IN (${args}) ORDER BY id`,...keys,...keys)
    const data={enabled,changed,projects,goods}
    return {...data,review:createHash('sha256').update(JSON.stringify(data)).digest('hex')}
  }
  function changeState(b){
    return transaction(()=>{
      const now=preview(b)
      ensure(b.review===now.review,'关联或未结记录已变化，请重新查看影响后确认')
      return admin('toggleMany',{type:'sources',ids:now.changed.map(s=>s.id),enabled:b.enabled},true)
    })
  }
  function validate(section,b){
    current(section,b.revision)
    if(section==='concurrency'){
      integer(b.auto_concurrency,1,20)
      integer(b.tools_concurrency,1,20)
    }else if(section==='phone'){
      flag(b.phone_verify)
      ensure(typeof b.phone_service==='string'&&b.phone_service.trim().length<=24&&
        ['code','haha_us','haha_intl','both'].includes(b.phone_channel),'请核对业务设置')
      integer(b.phone_wait,10,600)
      integer(b.phone_max,1,200)
    }else if(section==='proxy'){
      flag(b.auto_proxy_enabled)
      ensure(['dynamic','static'].includes(b.auto_proxy_type)&&typeof b.auto_proxy==='string','请核对网络设置')
      if(flag(b.clearNetwork)){
        ensure(!b.auto_proxy.trim()&&!b.auto_proxy_enabled,'清空地址前请关闭网络开关并留空输入框')
        b.auto_proxy=''
      }else if(!b.auto_proxy.trim())b.auto_proxy=one('SELECT auto_proxy FROM settings WHERE id=1').auto_proxy||''
      ensure(!b.auto_proxy_enabled||b.auto_proxy.trim(),'尚未保存地址，不能启用空配置')
    }else if(section==='toolsSettings'){
      ensure(typeof b.enabled==='boolean'&&typeof b.cdk==='boolean','请明确提交入口和收费开关，未保存任何修改')
      ensure(['number','string'].includes(typeof b.price)&&/^\d+(\.\d{1,2})?$/.test(String(b.price)),'价格最多保留两位小数')
    }
  }
  const networkStatus=rows=>rows.map(({ok,lastAt,fails},index)=>({url:'节点 '+(index+1),ok,lastAt,fails}))
  function overview(b){
    const data=admin('overview',b)
    delete data.auto_proxy
    if(b.view==='business'){
      data.proxyNodes=networkStatus(data.proxyNodes)
      return data
    }
    delete data.proxyNodes
    for(const row of data.sources||[]){
      if(row.haha){
        if(b.view==='sources'){
          row.haha.count=row.haha.cdks.length
          delete row.haha.cdks
        }else delete row.haha
      }
    }
    return data
  }
  // Browser writes go through this boundary. Legacy in-process migrations and
  // fixture imports keep their original store API and still advance revisions.
  function request(action,body){
    const b={...body}
    if(action==='overview')return overview(b)
    if(action==='proxyCheck')return admin(action,b).then(networkStatus)
    if(action==='sourceImpact')return preview(b)
    if(action==='toggle'||action==='toggleMany'){
      ensure(['goods','sources'].includes(b.type),'请选择有效的记录类型')
      if(b.type==='sources')return changeState(b)
    }
    if(action==='source')return transaction(()=>{
      if(b.id!=null){
        integer(b.id,1,Number.MAX_SAFE_INTEGER)
        current('source',b.revision,Number(b.id))
      }
      return admin(action,b)
    })
    if(['settings','exchangeRate','toolsSettings','strategy'].includes(action)){
      const section=action==='settings'?b.section:action
      if(action==='settings')ensure(['phone','proxy','concurrency'].includes(section),'请使用新版站点设置或业务设置')
      const result=transaction(()=>{
        validate(section,b)
        return admin(action,b,true)
      })
      const saved={...result,revision:revision(section)}
      if(action==='settings'||action==='exchangeRate')saved.business=overview({view:'business'})
      return saved
    }
    return admin(action,b)
  }
  return {request,suppliers,versions,pending,revision}
}

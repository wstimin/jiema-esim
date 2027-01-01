import {AsyncLocalStorage} from 'node:async_hooks'

// Connection-local triggers: activity shares the write's transaction and goes away
// on downgrade. Record account identifiers, never credentials or configuration payloads.
export function installSettingsAudit(db){
  db.exec(`CREATE TABLE IF NOT EXISTS settings_events(
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, category TEXT NOT NULL, ref INTEGER
  )`)
  const columns=db.prepare('PRAGMA table_info(settings_events)').all()
  for(const name of ['actor','subject','detail']){
    if(!columns.some(c=>c.name===name))db.exec('ALTER TABLE settings_events ADD COLUMN '+name+' TEXT')
  }
  const actors=new AsyncLocalStorage()
  db.function('mayu_actor',()=>actors.getStore()??null)
  function watch(category,table,event,when='1',ref='NULL',detail='NULL'){
    const subject=table==='admin_members'?'NEW.name':'NULL'
    db.exec(`CREATE TEMP TRIGGER audit_${category} AFTER ${event} ON main.${table}
      WHEN ${when} BEGIN
        INSERT INTO settings_events(at,category,ref,actor,subject,detail)
          VALUES(CAST(unixepoch('subsec')*1000 AS INTEGER),'${category}',${ref},mayu_actor(),${subject},${detail});
        DELETE FROM settings_events WHERE id <= (SELECT max(id)-1000 FROM settings_events);
      END`)
  }
  function changed(category,table,columns,ref){
    watch(category,table,'UPDATE',columns.map(k=>'OLD.'+k+' IS NOT NEW.'+k).join(' OR '),ref)
  }
  watch('login','sessions','INSERT','mayu_actor() IS NOT NULL')
  watch('memberLogin','member_sessions','INSERT','mayu_actor() IS NOT NULL')
  watch('expense','expenses','INSERT','1','NEW.id')
  watch('site','site_versions','INSERT','1','NEW.id')
  watch('password','admin_password','INSERT')
  changed('entrance','entrance',['slug'])
  changed('fx','settings',['fx'])
  changed('tools','settings',['tools_enabled','tools_cdk','tools_price'])
  changed('resources','settings',['auto_concurrency','tools_concurrency'])
  changed('service','settings',['phone_verify','phone_service','phone_channel','phone_wait','phone_max'])
  changed('network','settings',['auto_proxy','auto_proxy_type','auto_proxy_enabled'])
  watch('strategy','routing','UPDATE','OLD.strategy IS NOT NEW.strategy','NULL',"OLD.strategy || ' → ' || NEW.strategy")
  watch('supplierAdded','sources','INSERT','1','NEW.id')
  watch('supplierDeleted','sources','DELETE','1','OLD.id')
  changed('supplier','sources',['name','kind','url','enabled','secret','priority',
    'price_manual_min','price_manual_max','price_auto_min','price_auto_max'],'NEW.id')
  watch('memberAdded','admin_members','INSERT','1','NEW.id','NEW.role')
  watch('memberRole','admin_members','UPDATE','OLD.role IS NOT NEW.role','NEW.id',"OLD.role || ' → ' || NEW.role")
  watch('memberEnabled','admin_members','UPDATE','OLD.enabled=0 AND NEW.enabled=1','NEW.id')
  watch('memberDisabled','admin_members','UPDATE','OLD.enabled=1 AND NEW.enabled=0','NEW.id')
  watch('memberReset','admin_members','UPDATE','OLD.salt IS NOT NEW.salt AND NEW.reset=1','NEW.id')
  watch('memberPassword','admin_members','UPDATE','OLD.salt IS NOT NEW.salt AND NEW.reset=0','NEW.id')
  watch('memberRevoke','admin_members','UPDATE',
    'OLD.revision!=NEW.revision AND OLD.enabled=NEW.enabled AND OLD.role=NEW.role AND OLD.salt=NEW.salt','NEW.id')
  return (name,fn)=>actors.run(name,fn)
}

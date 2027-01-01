// Only the disposable, authenticated SQLite copy is opened in this worker.
// Never run app initialization, migrations, jobs or network clients against it.
import {workerData,parentPort} from 'node:worker_threads'
import {DatabaseSync} from 'node:sqlite'

const db=new DatabaseSync(workerData,{readOnly:true})
try{
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
  const result=db.prepare('PRAGMA integrity_check(1)').get()
  if(result.integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())throw Error('integrity')
  for(const table of ['settings','cards','orders','settings_events','admin_members',
    'sessions','member_sessions','backup_files','backup_policy','expenses','tools_orders']){
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))throw Error('schema')
  }
  if(!db.prepare('SELECT 1 FROM settings WHERE id=1 AND proof IS NOT NULL').get())throw Error('settings')
  // The offline recovery step must be able to revoke sessions and disarm pruning.
  if(!db.prepare('SELECT revision,enabled,due,failed,cleanup FROM backup_policy WHERE id=1').get())
    throw Error('backup policy')
  parentPort.postMessage(true)
}finally{db.close()}

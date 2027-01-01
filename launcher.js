import {createHash} from 'node:crypto'
import {closeSync,openSync,readSync,fsyncSync,mkdtempSync,lstatSync,chmodSync,rmdirSync} from 'node:fs'
import {fork} from 'node:child_process'
import {mkdirSync,readFileSync,renameSync,copyFileSync,existsSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readState,writeState,compare,version} from './updates.js'

// This supervisor stays in the read-only image. Only the application child is replaced.
const base=dirname(fileURLToPath(import.meta.url))
const data=resolve(process.env.DATA_DIR||'./data')
const root=resolve(process.env.RELEASE_DIR||join(data,'versions'))
mkdirSync(root,{recursive:true})
const state=readState(root)
const save=()=>writeState(root,state)
const database=join(data,'mayu.sqlite')
const snapshot=database+'.before-update'
if(Object.hasOwn(state,'rollback')){
  if(state.job?.state!=='running'||!/^[0-9a-f]{64}$/.test(state.rollback))throw Error('Invalid rollback state')
  // The candidate was never allowed to serve. Retain the failed files separately.
  restore()
  state.job={...state.job,state:'failed',message:'更新在开放访问前中断，已恢复升级前数据库和原版本'}
  save()
}else if(state.job?.state==='running'){
  state.job.state='failed'
  state.job.message='更新意外中断，已选择上次可用版本'
  save()
}
function current(){
  const dir=state.active
  if(typeof dir!=='string'||!dir||dirname(dir)!==root||!existsSync(join(dir,'package.json')))return base
  try{
    const pkg=JSON.parse(readFileSync(join(dir,'package.json')))
    return compare(pkg.version,version)>0?dir:base
  }catch{return base}
}
let worker,stopping=false
process.on('SIGTERM',()=>{
  stopping=true
  if(worker)worker.kill('SIGTERM')
  else process.exit(0)
})
function fingerprint(path){
  if(!lstatSync(path).isFile())throw Error('Invalid rollback file')
  const hash=createHash('sha256'),chunk=Buffer.alloc(1024*1024)
  const fd=openSync(path,'r')
  try{
    for(let n;(n=readSync(fd,chunk,0,chunk.length,null))>0;)hash.update(chunk.subarray(0,n))
    return hash.digest('hex')
  }finally{closeSync(fd)}
}
function checkedCopy(src,dest){
  copyFileSync(src,dest)
  chmodSync(dest,0o600)
  const fd=openSync(dest,'r+')
  try{fsyncSync(fd)}finally{closeSync(fd)}
  if(fingerprint(dest)!==fingerprint(src))throw Error('Database copy mismatch')
}
function backup(){
  if(!lstatSync(database).isFile())throw Error('Missing live database')
  const db=new DatabaseSync(database)
  try{
    const row=db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    if(row.busy||db.prepare('PRAGMA integrity_check(1)').get().integrity_check!=='ok'||
       db.prepare('PRAGMA foreign_key_check').get())throw Error('Database not ready')
  }finally{db.close()}
  const dir=mkdtempSync(join(data,'.preflight-')),temp=join(dir,'checked.sqlite')
  checkedCopy(database,temp)
  renameSync(temp,snapshot)
  rmdirSync(dir)
  return fingerprint(snapshot)
}
function restore(){
  // Fail closed if the checkpoint does not belong to this upgrade. Never
  // start an older program on top of an unconfirmed schema or its WAL.
  if(fingerprint(snapshot)!==state.rollback)throw Error('Upgrade copy mismatch. Recovery stopped.')
  const dir=mkdtempSync(join(data,'.failed-upgrade-'))
  const checked=join(dir,'restore.tmp')
  checkedCopy(snapshot,checked)
  if(fingerprint(checked)!==state.rollback)throw Error('Upgrade copy changed. Recovery stopped.')
  for(const suffix of ['-shm','-wal','-journal','']){
    const file=database+suffix
    if(existsSync(file))renameSync(file,join(dir,'mayu.sqlite'+suffix))
  }
  renameSync(checked,database)
  delete state.rollback
}
function launch(dir,candidate=false){
  const child=worker=fork(join(dir,'server.js'),[],{
    env:{...process.env,DATA_DIR:data,RELEASE_DIR:root,MAYU_DATABASE_GUARD:'1'},stdio:['ignore','inherit','inherit','ipc']
  })
  let pending,ready=false,confirmed=!candidate,healthy=null
  const timeout=setTimeout(()=>child.kill('SIGKILL'),30000)
  child.on('message',msg=>{
    if(stopping)return
    if(msg.type==='ready'&&!ready){
      if(candidate){
        if(msg.version!==state.job.version)return child.kill('SIGTERM')
        // Withhold "serve" during the entire observation window. No user
        // writes or scheduled jobs may run until rollback is disarmed.
        state.job={...state.job,percent:97,message:'新版本已启动，健康观察中'}
        save()
        healthy=setTimeout(()=>{
          healthy=null
          if(stopping||confirmed||!child.connected||child.exitCode!==null||child.signalCode!==null)return
          state.active=dir
          delete state.rollback
          state.job={...state.job,state:'done',percent:100,message:'新版本已启动'}
          save()
          confirmed=true
          child.send({type:'serve'})
        },5000)
      }
      ready=true
      clearTimeout(timeout)
      if(!candidate)child.send({type:'serve'})
    }
    if(msg.type==='activate'&&ready&&confirmed&&!pending&&dirname(msg.dir)===root){
      pending=msg.dir
      state.job=msg.job
      save()
      child.send({type:'drain'})
    }
  })
  child.on('exit',()=>{
    clearTimeout(timeout)
    if(healthy){clearTimeout(healthy);healthy=null}
    if(stopping)process.exit(0)
    if(pending){
      try{
        state.job.percent=82
        state.job.message='备份数据库'
        save()
        state.rollback=backup()
        state.job.percent=92
        state.job.message='正在启动并检查新版本'
        save()
        return launch(pending,true)
      }catch{
        state.job.message='备份或启动失败，保留原版'
      }
    }else if(candidate&&!confirmed){
      state.job.message=ready?'新版本启动后异常退出，已恢复上一版本':'新版本启动失败，已恢复原版本'
    }else process.exit(1)
    if(state.rollback){
      restore()
      state.job.message='新版本未通过启动检查，已恢复升级前数据库和原版本'
    }
    state.job.state='failed'
    save()
    launch(current())
  })
}
launch(current())

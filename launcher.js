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
if(state.job?.state==='running'){
  state.job.state='failed'
  state.job.message='更新意外中断，已选择上次可用版本'
  save()
}
function current(){
  const dir=state.active
  if(!dir||dirname(dir)!==root||!existsSync(join(dir,'package.json')))return base
  const pkg=JSON.parse(readFileSync(join(dir,'package.json')))
  return compare(pkg.version,version)>0?dir:base
}
let worker,stopping=false
process.on('SIGTERM',()=>{
  stopping=true
  if(worker)worker.kill('SIGTERM')
  else process.exit(0)
})
function backup(){
  const dbfile=join(data,'mayu.sqlite')
  const db=new DatabaseSync(dbfile)
  try{
    const row=db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    if(row.busy)throw Error('database busy')
  }finally{db.close()}
  copyFileSync(dbfile,dbfile+'.tmp')
  renameSync(dbfile+'.tmp',dbfile+'.before-update')
}
function launch(dir,candidate=false){
  const child=worker=fork(join(dir,'server.js'),[],{
    env:{...process.env,DATA_DIR:data,RELEASE_DIR:root},stdio:['ignore','inherit','inherit','ipc']
  })
  let pending,ready=false
  const timeout=setTimeout(()=>child.kill('SIGKILL'),30000)
  child.on('message',msg=>{
    if(stopping)return
    if(msg.type==='ready'&&!ready){
      if(candidate){
        if(msg.version!==state.job.version)return child.kill('SIGTERM')
        state.active=dir
        state.job={...state.job,state:'done',percent:100,message:'新版本已启动'}
        save()
      }
      ready=true
      clearTimeout(timeout)
      child.send({type:'serve'})
    }
    if(msg.type==='activate'&&ready&&!pending&&dirname(msg.dir)===root){
      pending=msg.dir
      state.job=msg.job
      save()
      child.send({type:'drain'})
    }
  })
  child.on('exit',()=>{
    clearTimeout(timeout)
    if(stopping)process.exit(0)
    if(pending){
      try{
        state.job.percent=82
        state.job.message='备份数据库'
        save()
        backup()
        state.job.percent=92
        state.job.message='正在启动并检查新版本'
        save()
        return launch(pending,true)
      }catch{
        state.job.message='备份或启动失败，保留原版'
      }
    }else if(candidate&&!ready){
      state.job.message='新版本启动失败，已恢复原版本'
    }else process.exit(1)
    state.job.state='failed'
    save()
    launch(current())
  })
}
launch(current())

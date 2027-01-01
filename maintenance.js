import {backup,DatabaseSync} from 'node:sqlite'
import {randomBytes,hkdfSync,createCipheriv,createDecipheriv} from 'node:crypto'
import {createReadStream,createWriteStream,existsSync,lstatSync,mkdirSync,mkdtempSync,
  renameSync,rmSync,statfsSync,unlinkSync} from 'node:fs'
import {open} from 'node:fs/promises'
import {resolve,join,dirname,basename} from 'node:path'
import {pathToFileURL} from 'node:url'
import {pipeline} from 'node:stream/promises'
import {Worker} from 'node:worker_threads'
import {Problem} from './providers.js'

const day=86400000, margin=32*1024*1024
const magic=Buffer.from('MYB1')
const derive=(key,salt)=>hkdfSync('sha256',key,salt,'mayu/sqlite/backup/v1',32)
const fileId=/^[a-f0-9]{32}$/
function regular(file){
  const entry=lstatSync(file)
  if(!entry.isFile()||entry.isSymbolicLink())throw Error('invalid file')
  return entry
}
async function seal(input,output,id,key){
  const salt=randomBytes(16),iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',derive(key,salt),iv)
  cipher.setAAD(Buffer.from(id))
  const stream=createWriteStream(output,{flags:'wx',mode:0o600})
  stream.write(Buffer.concat([magic,salt,iv]))
  await pipeline(createReadStream(input),cipher,stream)
  const fd=await open(output,'a')
  try{await fd.writeFile(cipher.getAuthTag());await fd.sync()}finally{await fd.close()}
}
async function rehearse(input,output,id,key){
  const size=regular(input).size
  if(size<=48)throw Error('truncated')
  const fd=await open(input,'r'),head=Buffer.alloc(32),tag=Buffer.alloc(16)
  try{
    if((await fd.read(head,0,32,0)).bytesRead!==32||!head.subarray(0,4).equals(magic)||
      (await fd.read(tag,0,16,size-16)).bytesRead!==16)throw Error('invalid header')
    const decoder=createDecipheriv('aes-256-gcm',derive(key,head.subarray(4,20)),head.subarray(20))
    decoder.setAAD(Buffer.from(id))
    decoder.setAuthTag(tag)
    await pipeline(fd.createReadStream({start:32,end:size-17,autoClose:false}),decoder,
      createWriteStream(output,{flags:'wx',mode:0o600}))
  }finally{await fd.close()}
  // Start SQLite only after GCM has authenticated the entire stream.
  await new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./backup-check.js',import.meta.url),{workerData:output,execArgv:[]})
    let valid=false
    worker.on('message',ok=>{valid=ok===true})
    worker.on('error',()=>{valid=false})
    worker.once('exit',code=>code===0&&valid?resolve():reject(Error('verification failed')))
  })
}
// Disaster recovery works with just the original filename and separately held
// DATA_KEY. No live connection, application boot or user-supplied output path.
export async function recoverCopy(file,key,parent){
  const id=basename(file,'.mayu')
  if(!fileId.test(id)||basename(file)!==id+'.mayu'||key.length!==32)throw Error('invalid archive')
  const {bavail,bsize}=statfsSync(parent)
  if(bavail*bsize<regular(file).size+margin)throw Error('space')
  const dir=mkdtempSync(join(parent,'mayu-recovery-')),copy=join(dir,'mayu.sqlite')
  try{
    await rehearse(file,copy,id,key)
    // An offline copy must not revive old sessions or prune original backups.
    const db=new DatabaseSync(copy)
    try{
      db.exec(`PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; BEGIN IMMEDIATE;
        DELETE FROM sessions; DELETE FROM member_sessions; DELETE FROM backup_files;
        UPDATE backup_policy SET enabled=0,due=NULL,failed=NULL,cleanup=0,revision=revision+1;
        COMMIT; PRAGMA wal_checkpoint(TRUNCATE)`)
    }finally{db.close()}
    return dir
  }catch(e){
    rmSync(dir,{recursive:true,force:true,maxRetries:3})
    throw e
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const value=process.env.DATA_KEY
  if(process.argv.length!==4||process.argv[2]!=='restore-copy'||!/^[a-f0-9]{64}$/i.test(value||'')){
    console.error('请设置原始 DATA_KEY 并运行 node maintenance.js restore-copy <备份文件>')
    process.exitCode=1
  }else{
    try{console.log('已验证并恢复到独立目录',await recoverCopy(process.argv[3],Buffer.from(value,'hex'),process.cwd()))}
    catch{console.error('恢复未完成，请检查原始文件名、密钥、文件完整性和空间');process.exitCode=1}
  }
}

export function openMaintenance({db,path,key,one,all,run,transaction}){
  const root=path&&path!==':memory:'?resolve(path)+'.backups':null
  db.exec(`CREATE TABLE IF NOT EXISTS backup_policy(
    id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
    retain INTEGER NOT NULL DEFAULT 7, revision INTEGER NOT NULL DEFAULT 1,
    due INTEGER, failed INTEGER, cleanup INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO backup_policy(id) VALUES(1);
  CREATE TABLE IF NOT EXISTS backup_files(
    id TEXT PRIMARY KEY, created INTEGER NOT NULL, automatic INTEGER NOT NULL,
    bytes INTEGER NOT NULL, checked INTEGER NOT NULL, valid INTEGER NOT NULL
  )`)
  let pending
  const policy=()=>one('SELECT enabled,retain,revision,due,failed,cleanup FROM backup_policy WHERE id=1')
  function space(location=dirname(root)){
    const bytes=one('SELECT page_count * page_size n FROM pragma_page_count,pragma_page_size').n
    const {bavail,bsize}=statfsSync(location)
    return {bytes,free:bavail*bsize,required:bytes*2+margin}
  }
  function directory(){
    if(!root)throw new Problem('内存数据库不支持文件备份')
    if(!existsSync(root))mkdirSync(root,{mode:0o700})
    const info=lstatSync(root)
    if(!info.isDirectory()||info.isSymbolicLink())throw Error('invalid directory')
  }
  function event(category,subject){
    run('INSERT INTO settings_events(at,category,actor,subject) VALUES(?,?,mayu_actor(),?)',Date.now(),category,subject)
    run('DELETE FROM settings_events WHERE id <= (SELECT max(id)-1000 FROM settings_events)')
  }
  function overview(){
    if(!root)return {available:false}
    const list=all('SELECT * FROM backup_files ORDER BY created DESC,rowid DESC')
    let unavailable=false,capacity
    try{
      if(existsSync(root)&&!lstatSync(root).isDirectory())unavailable=true
      capacity=space(!unavailable&&existsSync(root)?root:dirname(root))
    }catch{unavailable=true}
    for(const item of list){
      try{
        if(unavailable||!fileId.test(item.id)||regular(join(root,item.id+'.mayu')).size!==item.bytes)item.valid=0
      }catch{item.valid=0}
    }
    return {available:true,rollbackProtected:!!process.send&&process.env.MAYU_DATABASE_GUARD==='1',busy:!!pending,unavailable,...capacity,policy:policy(),list}
  }
  function idle(){
    if(pending)throw new Problem('正在备份或验证，请稍后再试')
  }
  function preflight(){
    idle()
    if(!root)return
    try{
      const {free,bytes}=space()
      // Keep room for both the checkpoint and its verified restore copy.
      if(free>=2*bytes+margin)return
    }catch{}
    throw new Problem('无法确认升级前数据库副本所需空间，请检查数据盘')
  }
  function configure({enabled,retain,revision}){
    idle()
    if(!root||typeof enabled!=='boolean'||!Number.isInteger(retain)||retain<1||retain>30||!Number.isSafeInteger(revision))
      throw new Problem('请检查备份设置，保留数量须为 1 至 30 的整数')
    transaction(()=>{
      const due=enabled?policy().due??Date.now():null
      if(!run('UPDATE backup_policy SET enabled=?,retain=?,revision=revision+1,due=? WHERE id=1 AND revision=?',
        +enabled,retain,due,revision).changes)throw new Problem('备份计划已更新，请刷新后重试')
      event('backupPolicy',enabled?'每 24 小时 · 保留 '+retain+' 份':'停用计划')
    })
    return {ok:true}
  }
  function prune(keep){
    // Only a new, verified automatic backup may retire earlier automatic copies.
    const old=all('SELECT id FROM backup_files WHERE automatic=1 AND id!=? ORDER BY created DESC,rowid DESC LIMIT -1 OFFSET ?',keep,policy().retain-1)
    let failed=0
    for(const {id} of old){
      try{
        if(!fileId.test(id))throw Error('invalid id')
        const file=join(root,id+'.mayu')
        if(existsSync(file)){regular(file);unlinkSync(file)}
        run('DELETE FROM backup_files WHERE id=?',id)
        event('backupPruned',id.slice(0,8))
      }catch{failed++}
    }
    run('UPDATE backup_policy SET cleanup=? WHERE id=1',failed)
  }
  async function perform(kind,id){
    const verify=kind==='verify',automatic=kind==='auto'
    const record=verify&&one('SELECT bytes FROM backup_files WHERE id=?',id)
    if(verify&&!record)throw new Problem('未找到备份记录')
    const subject=id.slice(0,8)
    let tmp
    try{
      directory()
      const {required,free}=space(root)
      if(free<(verify?record.bytes+margin:required))throw new Problem('备份所需空间不足')
      const file=join(root,id+'.mayu'),created=Date.now()
      tmp=mkdtempSync(join(root,'.work-'))
      const plain=join(tmp,'copy.sqlite'),sealed=join(tmp,'checked.mayu')
      if(!verify){
        if(existsSync(file))throw Error('duplicate')
        await backup(db,plain)
        await seal(plain,sealed,id,key)
        unlinkSync(plain)
      }else if(regular(file).size!==record.bytes)throw Error('size')
      await rehearse(verify?file:sealed,plain,id,key)
      unlinkSync(plain)
      const at=Date.now()
      if(!verify)renameSync(sealed,file)
      transaction(()=>{
        if(verify)run('UPDATE backup_files SET valid=1,checked=? WHERE id=?',at,id)
        else run('INSERT INTO backup_files VALUES(?,?,?,?,?,1)',id,created,+automatic,regular(file).size,at)
        if(automatic)run('UPDATE backup_policy SET due=?,failed=NULL WHERE id=1',at+day)
        event(verify?'backupVerified':automatic?'backupAuto':'backupManual',subject)
      })
      if(automatic)prune(id)
      return {ok:true,id}
    }catch(e){
      transaction(()=>{
        if(automatic)run('UPDATE backup_policy SET failed=?,due=? WHERE id=1',Date.now(),Date.now()+3600000)
        if(verify&&!(e instanceof Problem))run('UPDATE backup_files SET valid=0,checked=? WHERE id=?',Date.now(),id)
        event(verify?'backupVerifyFailed':'backupFailed',subject)
      })
      if(e instanceof Problem)throw e
      throw new Problem(verify?'隔离验证失败，请检查备份文件和原始数据密钥':'备份未完成，请检查目录权限、磁盘空间和数据库完整性')
    }finally{
      if(tmp)rmSync(tmp,{recursive:true,force:true,maxRetries:3})
    }
  }
  function start(kind,id=randomBytes(16).toString('hex')){
    idle()
    if(!root)throw new Problem('内存数据库不支持文件备份')
    if(typeof id!=='string'||!fileId.test(id))throw new Problem('备份编号无效')
    pending=perform(kind,id).finally(()=>{pending=null})
    return pending
  }
  function scheduled(now=Date.now()){
    if(!root||pending)return
    const p=policy()
    if(p.enabled&&p.due<=now)return start('auto')
  }
  return {overview,preflight,configure,scheduled,create:()=>start('manual'),
    verify:id=>start('verify',id??''),settled:()=>pending?.catch(()=>{})}
}

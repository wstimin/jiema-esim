import {createHash} from 'node:crypto'
import {readFileSync,existsSync,writeFileSync,renameSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {Problem} from './providers.js'

export const version=JSON.parse(readFileSync(new URL('./package.json',import.meta.url))).version
const repo='wstimin/jiema-esim'
const api='https://api.github.com/repos/'+repo
const stable=/^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/
const revision=/^[a-f0-9]{64}$/
export function compare(a,b){
  if(!stable.test(a)||!stable.test(b))throw new Problem('版本号无效')
  const x=a.split('.'),y=b.split('.')
  return x[0]-y[0]||x[1]-y[1]||x[2]-y[2]
}
export function latest(release){
  const tag=release.tag_name
  const asset=release.assets?.find(a=>a.name==='mayu-update.json')
  const sha=asset?.digest?.replace(/^sha256:/,'')
  if(release.draft||release.prerelease||!tag?.startsWith('v')||!stable.test(tag.slice(1))||!revision.test(sha))
    throw new Problem('未找到可校验的正式更新包')
  return {version:tag.slice(1),sha}
}
async function download(url,limit,onProgress){
  try{
    const res=await fetch(url,{headers:{'User-Agent':'Mayu-Updater/'+version},redirect:'follow',signal:AbortSignal.timeout(15000)})
    if(!['api.github.com','github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(new URL(res.url).hostname))throw new Problem('更新地址无效')
    if(!res.ok)throw new Problem('GitHub 返回 '+res.status+'，请检查访问权限或稍后再试')
    let size=0
    const total=Number(res.headers?.get('content-length'))
    const chunks=[]
    for await(const part of res.body){
      size+=part.byteLength
      if(size>limit)throw new Problem('更新文件过大')
      chunks.push(part)
      if(total>0)onProgress?.(Math.min(1,size/total))
    }
    return Buffer.concat(chunks)
  }catch(e){
    if(e instanceof Problem)throw e
    throw new Problem('连接 GitHub 失败，请检查服务器网络并重试')
  }
}
export async function findRelease(){
  return latest(JSON.parse(await download(api+'/releases/latest',1024*1024)))
}
const required=['maintenance.js','backup-check.js','accounting.js','team.js','settings-audit.js','configuration.js',
  'public-receipt.js','task-billing.js','review-desk.js','appearance.js','site-layout.js','server.js','providers.js','updates.js','store.js','package.json','public/index.html','public/admin.html','public/admin.js','public/site.js','public/style.css','public/admin.css','public/common.js']
export const allowed=name=>/^(?:package\.json|[a-zA-Z0-9_-]+\.js|public\/[a-zA-Z0-9_-]+\.(?:svg|html|js|css|txt|png|webp|woff2))$/.test(name)&&name!=='launcher.js'
export async function stage(root,target,report,read=download){
  if(!revision.test(target.sha)||compare(target.version,version)<=0)throw new Problem('无法安装此版本')
  report(12,'正在下载 GitHub 更新包')
  const raw=await read('https://github.com/'+repo+'/releases/download/v'+target.version+'/mayu-update.json',12*1024*1024,
    ratio=>report(12+Math.floor(28*ratio),'下载更新包 '+Math.floor(ratio*100)+'%'))
  report(42,'正在校验 SHA-256')
  if(createHash('sha256').update(raw).digest('hex')!==target.sha)throw new Problem('更新包校验失败')
  const bundle=JSON.parse(raw)
  const files=Object.keys(bundle.files)
  if(bundle.format!==1||bundle.version!==target.version||files.length>128||
     required.some(name=>!files.includes(name))||files.some(name=>!allowed(name)))
    throw new Problem('更新包文件清单无效')
  mkdirSync(root,{recursive:true})
  const dir=mkdtempSync(join(root,'app-'))
  try{
    mkdirSync(join(dir,'public'))
    for(const [i,file] of files.entries()){
      writeFileSync(join(dir,file),Buffer.from(bundle.files[file],'base64'),{flag:'wx'})
      report(45+Math.floor(27*(i+1)/files.length),'正在写入应用文件 '+(i+1)+' / '+files.length)
    }
    const pkg=JSON.parse(readFileSync(join(dir,'package.json')))
    if(pkg.name!=='mayu-sms'||pkg.version!==target.version||pkg.type!=='module'||Object.keys(pkg.dependencies||{}).length)
      throw new Problem('应用版本不匹配或需要重新构建镜像')
    return dir
  }catch(e){
    // 写入或校验失败时清掉临时目录，避免遗留半成品
    try{rmSync(dir,{recursive:true,force:true})}catch{}
    throw e
  }
}

export function readState(root){
  const file=join(root,'state.json')
  if(!existsSync(file))return {}
  try{
    const s=JSON.parse(readFileSync(file))
    // 状态文件损坏或格式不对时按空状态处理，不阻止启动
    return s&&typeof s==='object'&&!Array.isArray(s)?s:{}
  }catch{return {}}
}
export function writeState(root,state){
  const file=join(root,'state.json')
  writeFileSync(file+'.tmp',JSON.stringify(state))
  renameSync(file+'.tmp',file)
}

export function updater({root,activate,check=findRelease,prepare=stage,active,preflight}){
  let cached,checking,failedAt=0
  let job=null
  const running=()=>job?.state==='running'
  const status=()=>({current:version,enabled:!!activate,job:job||(root?readState(root).job:null),available:cached?compare(cached.version,version)>0:false,latest:cached?.version,sha:cached?.sha,checked:cached?.checked})
  async function inspect(force){
    if(running()||cached&&Date.now()-cached.checked<(force?10000:900000))return status()
    // 失败也冷却 60 秒，避免 GitHub 不通时每次进后台都重发一次 15 秒超时的请求
    if(!force&&failedAt&&Date.now()-failedAt<60000)return status()
    if(!checking)checking=check().then(t=>{cached={...t,checked:Date.now()};failedAt=0},e=>{failedAt=Date.now();throw e}).finally(()=>{checking=null})
    try{await checking}catch(e){throw e instanceof Problem?e:new Problem('版本检测失败，请稍后重试')}
    return status()
  }
  function start(b){
    if(!activate)throw new Problem('请通过安装包启动更新服务')
    if(running())throw new Problem('已有更新正在进行')
    if(!cached||cached.sha!==b.sha||cached.version!==b.version||compare(cached.version,version)<=0)
      throw new Problem('版本信息有变化，请重新检测')
    if(active())throw new Problem('尚有正在取号或等待短信的订单，请在订单结束后更新')
    preflight?.()
    const target=cached
    job={state:'running',version:target.version,percent:3,message:'正在复核版本标签'}
    const report=(percent,message)=>{if(running())Object.assign(job,{percent,message})}
    ;(async()=>{
      const release=await check()
      if(release.sha!==target.sha||release.version!==target.version)throw new Problem('版本标签已变化，请重新检测')
      report(9,'正在获取更新包')
      const dir=await prepare(root,target,report)
      try{
        if(active())throw new Problem('仍有任务在运行，本次更新已停止')
        preflight?.()
      }catch(e){
        // Only stage()'s own unpublished temporary directory is disposable.
        if(prepare===stage)try{rmSync(dir,{recursive:true,force:true})}catch{}
        throw e
      }
      report(78,'正在切换应用版本')
      activate({dir,job:{...job}})
    })().catch(e=>{
      job={...job,state:'failed',message:e instanceof Problem?e.message:'更新失败，原版本仍在运行'}
    })
    return status()
  }
  return {status,running,inspect,start}
}

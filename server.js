import {accessProfile,owner,permitted} from './team.js'
import {createServer} from 'node:http'
import {BlockList,isIP} from 'node:net'
import {randomBytes,timingSafeEqual,scrypt,createHash} from 'node:crypto'
import {gzipSync} from 'node:zlib'
import {promisify} from 'node:util'
import {readFileSync,mkdirSync,readdirSync} from 'node:fs'
import {extname} from 'node:path'
import {publicLayout} from './site-layout.js'
import {publicTaskBalance,publicTaskReceipt,publicToolReceipt,publicToolBalance} from './public-receipt.js'
import {openStore,digest} from './store.js'
import {Problem} from './providers.js'
import {pathToFileURL} from 'node:url'
import {updater,version} from './updates.js'

const manualStates=new Set(['buying','waiting','done','review','closed','void','refunded','declined','to_refund','cost','expired'])
const derive=promisify(scrypt)
const parameters={N:32768,r:8,p:3,maxmem:64*1024*1024}
const same=(a,b)=>timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)))

// 受信代理：只有来自本机或 TRUSTED_PROXIES 里列出的代理地址时才采信 x-real-ip / x-forwarded-for
const trustedProxies=new BlockList()
trustedProxies.addAddress('127.0.0.1','ipv4');trustedProxies.addAddress('::1','ipv6')
for(const t of String(process.env.TRUSTED_PROXIES||'').split(',').map(x=>x.trim()).filter(Boolean)){
  try{
    if(t.includes('/')){const [ip,n]=t.split('/');const v=isIP(ip)===6?'ipv6':'ipv4';trustedProxies.addSubnet(ip,Number(n),v)}
    else trustedProxies.addAddress(t,isIP(t)===6?'ipv6':'ipv4')
  }catch{}
}
const peerTrusted=addr=>{const a=String(addr||'').replace(/^::ffff:/,'');return !!a&&(trustedProxies.check(a,'ipv4')||trustedProxies.check(a,'ipv6'))}
const clientIp=(req,secure)=>{const remote=String(req.socket.remoteAddress||'');if(!secure||!peerTrusted(remote))return remote.replace(/^::ffff:/,'');const fwd=String(req.headers['x-real-ip']||String(req.headers['x-forwarded-for']||'').split(',')[0]||'').trim();return fwd||remote.replace(/^::ffff:/,'')}
export function createApp(store,adminKey,secure=true,options={}) {
  if(!adminKey || adminKey.length<8)throw new Error('管理密码必须至少 8 位')
  const {sessions,team}=store,limits=new Map()
  const updates=updater({...options,active:store.active,preflight:store.maintenance.preflight})
  const sessionHash=token=>digest(adminKey+':'+store.slug()+':'+token)
  function identify(cookie){
    if(!cookie)return null
    const key=sessionHash(cookie)
    return sessions.get(key)>Date.now()?owner:team.current(key)
  }
  const dummy={salt:randomBytes(16).toString('hex'),hash:randomBytes(32)}
  let hashing=0
  async function hash(password,salt){
    if(hashing>=2)throw new Problem('正在验证登录，请稍后重试')
    hashing++
    try{return await derive(password,salt,32,parameters)}
    finally{hashing--}
  }
  async function verify(password,record){
    if(typeof password!=='string'||password.length>4096)return false
    if(!record)return same(password,adminKey)
    return timingSafeEqual(await hash(password,record.salt),record.hash)
  }
  const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.txt':'text/plain','.png':'image/png','.json':'application/json'}
  const compressible=new Set(['.html','.css','.js','.svg','.txt','.json'])
  // Preload static assets once: raw bytes, gzip variant and ETag, so every request is a memory copy.
  const assets=new Map(readdirSync(new URL('./public/',import.meta.url)).map(f=>{
    const body=publicLayout(f,readFileSync(new URL('./public/'+f,import.meta.url)))
    const ext=extname(f)
    const gz=compressible.has(ext)&&body.length>1024?gzipSync(body):null
    return ['/'+f,{body,gz,html:ext==='.html',type:types[ext]||'application/octet-stream',etag:'"'+createHash('sha1').update(body).digest('hex').slice(0,16)+'"'}]
  }))
  // A disabled document must not be present in the HTML or its gzip variant.
  const docs=assets.get('/apidoc.html')
  const template=docs.body.toString('utf8')
  const start=template.indexOf('<section class="hero">')
  const end=template.indexOf('</main>')
  if(start<0||end<=start)throw Error('Missing API document layout')
  const closedDocs={...docs,gz:null,body:Buffer.from(template.slice(0,start)+
    '<section class="panel guide apidoc" id="closed"><h1>API 对接文档未开放</h1><p>请联系商家核对开放状态。</p></section></div>'+
    template.slice(end))}
  const wantsGzip=req=>/\bgzip\b/.test(String(req.headers['accept-encoding']||''))
  function limited(ip,mode,n){
    const minute=Math.floor(Date.now()/60000),key=ip+':'+mode
    if(limits.size>30000)for(const [k,v] of limits)if(v.minute!==minute)limits.delete(k)
    if(!limits.has(key)||limits.get(key).minute!==minute)limits.set(key,{minute,count:0})
    return ++limits.get(key).count>n
  }
  function sendDownload(res,file){
    res.writeHead(200,{'Content-Type':file.type,'Content-Disposition':'attachment;filename="'+file.filename+'"'})
    return res.end(file.body)
  }
  async function handleApi(req,res,url){
    const out=(status,payload)=>{
      const body=Buffer.from(JSON.stringify(payload))
      const headers={'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store','Vary':'Accept-Encoding'}
      if(body.length>1024&&wantsGzip(req)){const gz=gzipSync(body);headers['Content-Encoding']='gzip';headers['Vary']='Accept-Encoding';headers['Content-Length']=gz.length;res.writeHead(status,headers);return res.end(gz)}
      headers['Content-Length']=body.length
      res.writeHead(status,headers);res.end(body)
    }
    const ok=data=>out(200,{ok:true,data})
    const fail=(status,error,code)=>out(status,{ok:false,error,code:code||'error'})
    try{
      const auth=String(req.headers.authorization||'')
      const token=auth.startsWith('Bearer ')?auth.slice(7).trim():''
      if(!token)return fail(401,'缺少 API Key','unauthorized')
      const key=store.apiKeyAuth(token)
      if(!key)return fail(401,'API Key 无效','unauthorized')
      if(key.error)return fail(403,key.error,'forbidden')
      const ip=clientIp(req,secure)
      if(key.ip_whitelist&&!key.ip_whitelist.split(',').map(s=>s.trim()).filter(Boolean).includes(ip))return fail(403,'IP 不在白名单','forbidden')
      if(limited('key:'+key.id,'v1',120))return fail(429,'请求过于频繁','rate_limited')
      store.apiKeyTouch(key.id)
      const q=new URL(req.url,'http://x').searchParams
      let body={}
      if(req.method==='POST'){
        // 按字节收集再整体解码，避免多字节 UTF-8 跨 chunk 被切坏
        const chunks=[];let size=0
        for await(const chunk of req){size+=chunk.length;if(size>262144)return fail(413,'请求体过大','too_large');chunks.push(chunk)}
        const raw=Buffer.concat(chunks).toString('utf8')
        if(raw.trim()){try{body=JSON.parse(raw)}catch{return fail(400,'JSON 格式错误','bad_request')}}
        if(!body||typeof body!=='object'||Array.isArray(body))return fail(400,'JSON 格式错误','bad_request')
      }
      const m=req.method
      const isReseller=url.startsWith('/api/v1/reseller/')
      const isClientApi=url==='/api/v1/redeem'||url.startsWith('/api/v1/auto/')||url.startsWith('/api/v1/tools/')
      if(isReseller&&key.kind!=='reseller')return fail(403,'该密钥不能调用此接口','forbidden')
      if(isClientApi&&key.kind!=='client')return fail(403,'该密钥不能调用此接口','forbidden')
      if(m==='GET'&&url==='/api/v1/me')return ok(store.apiKeyInfo(key))
      if(m==='GET'&&url==='/api/v1/catalog')return ok(store.catalog())
      if(m==='POST'&&url==='/api/v1/redeem')return ok(await store.redeem(body))
      if(m==='POST'&&url==='/api/v1/auto/validate')return ok(await store.autoValidate(body))
      if(m==='POST'&&url==='/api/v1/auto/jobs')return ok(await store.autoSubmit(body))
      if(m==='POST'&&url==='/api/v1/tools/validate')return ok(await store.toolsValidate(body))
      if(m==='POST'&&url==='/api/v1/tools/jobs')return ok(await store.toolsSubmit(body))
      if(m==='POST'&&url==='/api/v1/tools/code')return ok(store.toolsCode(body))
      if(m==='POST'&&url==='/api/v1/reseller/cards')return ok(store.resellerIssue(key,body.order_no))
      if(m==='GET'&&url==='/api/v1/reseller/stock')return ok(store.resellerStock(key))
      let mm
      if(m==='GET'&&(mm=url.match(/^\/api\/v1\/auto\/jobs\/(\d+)$/))){
        const job=store.autoJob(Number(mm[1]),q.get('token')||'')
        return job?ok(job):fail(404,'作业不存在','not_found')
      }
      if(m==='POST'&&(mm=url.match(/^\/api\/v1\/auto\/jobs\/(\d+)\/confirm$/)))return ok(await store.autoConfirm({...body,job_id:Number(mm[1])}))
      if(m==='POST'&&(mm=url.match(/^\/api\/v1\/auto\/jobs\/(\d+)\/cancel$/)))return ok(await store.autoCancel({...body,job_id:Number(mm[1])}))
      if(m==='GET'&&(mm=url.match(/^\/api\/v1\/auto\/jobs\/(\d+)\/export$/))){
        const id=Number(mm[1]),fmt=String(q.get('format')||'txt').toLowerCase()
        const r=await store.autoExport(id,q.get('token')||'',fmt)
        return ok({format:fmt,filename:r.filename,mime:r.type,encoding:Buffer.isBuffer(r.body)?'base64':'utf8',content:Buffer.isBuffer(r.body)?r.body.toString('base64'):r.body})
      }
      if(m==='GET'&&(mm=url.match(/^\/api\/v1\/tools\/jobs\/(\d+)$/))){
        const job=store.toolsJob(Number(mm[1]),q.get('token')||'')
        return job?ok(job):fail(404,'作业不存在','not_found')
      }
      if(m==='GET'&&(mm=url.match(/^\/api\/v1\/tools\/jobs\/(\d+)\/export$/))){
        const id=Number(mm[1]),fmt=String(q.get('format')||'txt').toLowerCase()
        const r=await store.toolsExport(id,q.get('token')||'',fmt)
        if(typeof r==='string')return ok({format:fmt,filename:'tools-job-'+id+'.txt',mime:'text/plain;charset=utf-8',encoding:'utf8',content:r})
        return ok({format:fmt,filename:r.filename,mime:r.type,encoding:Buffer.isBuffer(r.body)?'base64':'utf8',content:Buffer.isBuffer(r.body)?r.body.toString('base64'):r.body})
      }
      return fail(404,'接口不存在','not_found')
    }catch(e){
      if(e instanceof Problem)return fail(400,e.message,'bad_request')
      console.error('api v1 error',e&&e.message)
      return fail(500,'服务器错误','server_error')
    }
  }
  const server=createServer(async(req,res)=>{
    const url=req.url.split('?')[0]
    const ip=clientIp(req,secure)
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    function json(data,status=200){
      const body=Buffer.from(JSON.stringify(data))
      const headers={'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store','Vary':'Accept-Encoding'}
      if(body.length>1024&&wantsGzip(req)){const gz=gzipSync(body);headers['Content-Encoding']='gzip';headers['Vary']='Accept-Encoding';headers['Content-Length']=gz.length;res.writeHead(status,headers);return res.end(gz)}
      headers['Content-Length']=body.length
      res.writeHead(status,headers);res.end(body)
    }
    try{
      if(url.startsWith('/api/')){
        if(limited(ip,'getapi',3000))return json({error:'请求过于频繁，请稍后再试'},429)
      }
      if(options.ready&&!options.ready())return json({error:'启动中'},503)
      if(url==='/health')return json({ok:true,version})
      if(/^\/project-icon\/\d+$/.test(url)){
        const png=store.projectIcon(Number(url.split('/').pop()))
        if(!png)return json({},404)
        res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public, max-age=3600'})
        return res.end(png)
      }
      if(url==='/api/site-load'&&req.method==='GET'){
        const data=store.resourceSummary()
        if(data.enabled&&updates.running())res.setHeader('X-Mayu-Maintenance','1')
        return json(data)
      }
      if(url==='/api/catalog'){
        const body=Buffer.from(JSON.stringify(store.catalog({fees:true})))
        const etag='"'+createHash('sha1').update(body).digest('hex').slice(0,16)+'"'
        const headers={'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-cache','ETag':etag,'Vary':'Accept-Encoding'}
        if(req.headers['if-none-match']===etag){res.writeHead(304,headers);return res.end()}
        const gzip=body.length>1024&&wantsGzip(req)
        const out=gzip?gzipSync(body):body
        if(gzip)headers['Content-Encoding']='gzip'
        headers['Content-Length']=out.length
        res.writeHead(200,headers)
        return res.end(out)
      }
      if(url.startsWith('/api/v1/'))return await handleApi(req,res,url)
      if(!url.startsWith('/api/')){
        if(url==='/admin.html')return json({},404)
        const file=url==='/'?'/index.html':url==='/'+store.slug()?'/admin.html':url==='/auto'?'/auto.html':url==='/tools'?'/tools.html':url==='/api-doc'?'/apidoc.html':url
        const asset=file==='/apidoc.html'&&!store.apiDocEnabled()?closedDocs:assets.get(file)
        if(!asset)return json({},404)
        // HTML stays no-store so a new release is picked up immediately; JS/CSS/SVG are cached and revalidated by ETag.
        const headers={'Content-Type':asset.type+';charset=utf-8','Cache-Control':asset.html?'no-store':'public, max-age=0, must-revalidate','ETag':asset.etag,'Vary':'Accept-Encoding'}
        if(!asset.html&&req.headers['if-none-match']===asset.etag){res.writeHead(304,headers);return res.end()}
        const gzip=asset.gz&&wantsGzip(req)
        if(gzip)headers['Content-Encoding']='gzip'
        const body=gzip?asset.gz:asset.body
        headers['Content-Length']=body.length
        res.writeHead(200,headers)
        return res.end(req.method==='HEAD'?undefined:body)
      }
      // 自动接码 API（允许 GET，但查询作业必须携带作业凭证 token）
      if(url==='/api/auto/export'){
        const q=new URL(req.url,'http://x').searchParams
        const fmt=String(q.get('format')||'txt').toLowerCase()
        const out=await store.autoExport(Number(q.get('job_id')),q.get('token'),fmt)
        return sendDownload(res,out)
      }
      const receipt=url.match(/^\/api\/(auto|tools)\/job\/(\d+)$/)
      if(receipt){
        const tokens=new URL(req.url,'http://x').searchParams.getAll('token')
        const id=Number(receipt[2])
        if(!Number.isSafeInteger(id)||id<1||tokens.length!==1||!tokens[0].trim())return json(null)
        return json(receipt[1]==='auto'
          ?publicTaskReceipt(store.autoJob(id,tokens[0],{receipt:true}))
          :publicToolReceipt(store.toolsJob(id,tokens[0],{receipt:true})))
      }
      if(url==='/api/tools/export'){
        const q=new URL(req.url,'http://x').searchParams
        const fmt=String(q.get('format')||'txt').toLowerCase()
        const out=await store.toolsExport(Number(q.get('job_id')),q.get('token'),fmt)
        if(typeof out!=='string')return sendDownload(res,out)
        res.writeHead(200,{'Content-Type':'text/plain;charset=utf-8','Content-Disposition':'attachment;filename="tools-job-'+Number(q.get('job_id')||0)+'.txt"'})
        return res.end(out)
      }
      // Old browsers must never receive a list of access credentials.
      if(url==='/api/auto/list')return json({error:'该历史查询入口已停用'},410)
      if(url==='/api/admin/autoExport'){
        const q=new URL(req.url,'http://x').searchParams
        const cookie=req.headers.cookie?.match(/(?:^|; *)mayu=([a-f0-9]+)/)?.[1]
        const user=identify(cookie)
        if(!user)return json({error:'请登录管理后台'},401)
        if(user.role!=='owner')return json({error:'当前账号无权导出'},403)
        return sendDownload(res,store.adminAutoExport(Number(q.get('job_id')),String(q.get('format')||'txt').toLowerCase()))
      }
      let originOk=true
      if(req.headers.origin){try{originOk=new URL(req.headers.origin).host===req.headers.host}catch{originOk=false}}
      if(req.method!=='POST'||req.headers['content-type']!=='application/json'||!originOk)return json({error:'请求来源不匹配'},403)
      if(limited(ip,'api',180))return json({error:'请求过于频繁，请稍后再试'},429)
      let raw=''
      req.setEncoding('utf8')
      for await(const s of req){raw+=s;if(raw.length>(url==='/api/admin/project'?98304:32768))return json({},413)}
      let b
      try{b=JSON.parse(raw);if(!b||typeof b!=='object')throw Error()}catch{return json({},400)}
      const session=req.headers.cookie?.match(/(?:^|; *)mayu=([a-f0-9]+)/)?.[1]
      function grant(member){
        const token=randomBytes(32).toString('hex')
        const key=sessionHash(token),expires=Date.now()+8*3600000
        if(member)team.grant(member,key,expires)
        else sessions.set(key,expires)
        res.setHeader('Set-Cookie','mayu='+token+'; Path=/api; HttpOnly; SameSite=Strict; Max-Age=28800'+(secure?'; Secure':''))
      }
      if(url==='/api/login'){
        if(limited(ip,'login',6))return json({error:'登录频繁，请稍后再试'},429)
        if((b.slug??'admin')!==store.slug())return json({error:'管理入口已变更'},404)
        if(typeof b.password!=='string')return json({error:'请输入管理密码'},401)
        if(b.username!==undefined&&typeof b.username!=='string')return json({error:'账号格式有误'},400)
        const name=b.username?.trim().toLowerCase()||owner.name
        if(name!==owner.name){
          const member=team.credential(name)
          if(!await verify(b.password,member||dummy)||!member||
            team.credential(name)?.revision!==member.revision||(b.slug??'admin')!==store.slug())
            return json({error:'账号或密码错误，或账号已停用'},401)
          store.auditAs(member.name,()=>grant(member))
          return json({ok:true})
        }
        const record=sessions.password()
        if(!await verify(b.password,record)||sessions.password()?.salt!==record?.salt||
          (b.slug??'admin')!==store.slug())return json({error:'管理密码错误或登录信息已变更'},401)
        store.auditAs(owner.name,()=>grant())
        return json({ok:true})
      }
      if(url==='/api/redeem'){
        if(updates.running()&&(b.claim||b.cancel))return json({error:'系统正在更新，请稍后操作'},503)
        if(b.claim&&typeof b.claim!=='boolean')return json({},400)
        if(b.claim&&limited(ip,'redeem',20))return json({error:'领取频率过高，请稍后再试'},429)
        // Browser history is a receipt. Keep the original order detail inside the store.
        try{
          const {history,note,id,tail,project,...view}=await store.redeem(b)
          view.tail=typeof tail==='string'&&tail.length>4?tail.slice(-4):''
          if(view.phone)view.project=project
          else if(view.custom||!view.canUse)delete view.region
          if(view.warning)view.warning='部分信息未更新，请以订单记录为准。'
          view.history=history.slice(0,20).map(({id,state,started})=>({
            id:Number.isSafeInteger(id)&&id>0?id:null,
            state:manualStates.has(state)?state:'unknown',
            started:Number.isSafeInteger(started)&&started>0?Math.floor(started/60000)*60000:null
          }))
          return json(view)
        }catch(e){
          if(e instanceof Problem)return json({error:'请求未完成，请核对卡片或订单状态。'},400)
          throw e
        }
      }
      if(url==='/api/auto/validate')return json(publicTaskBalance(await store.autoValidate(b)))
      if(url==='/api/auto/submit')return json(await store.autoSubmit(b))
      if(url==='/api/auto/cancel')return json(await store.autoCancel(b))
      if(url==='/api/auto/confirm')return json(await store.autoConfirm(b))
      if(url==='/api/auto/code')return json(await store.autoCode(b))
      if(url==='/api/tools/validate')return json(publicToolBalance(await store.toolsValidate(b)))
      if(url==='/api/tools/submit')return json(await store.toolsSubmit(b))
      if(url==='/api/tools/code')return json(await store.toolsCode(b))
      const user=identify(session)
      if(!user)return json({error:'请登录管理后台'},401)
      function endSession(){
        const key=sessionHash(session)
        sessions.signOut(key,user)
        res.setHeader('Set-Cookie','mayu=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0'+(secure?'; Secure':''))
      }
      if(url==='/api/logout'){endSession();return json({ok:true})}
      if(!url.startsWith('/api/admin/'))return json({},404)
      const action=url.slice(11)
      if(!permitted(user,action,b))return json({error:'当前账号无权执行此操作'},403)
      if(action==='identity')return json(accessProfile(user))
      if(user.role!=='owner'&&action==='overview')return json(store.limitedOverview(b))
      if(action==='autoJobs')return json(store.adminAutoJobs(b))
      if(action==='version')return json(updates.status())
      if(action==='check')return json(await updates.inspect(b.force))
      if(action==='update')return json(updates.start(b))
      if(updates.running()&&action!=='overview')return json({error:'更新中，请稍后操作'},409)
      const asActor=fn=>store.auditAs(user.name,fn)
      if(action==='backupPolicy')return json(asActor(()=>store.maintenance.configure(b)))
      if(action==='backupCreate')return json(await asActor(()=>store.maintenance.create()))
      if(action==='backupVerify')return json(await asActor(()=>store.maintenance.verify(b.id)))
      if(action==='member'){
        if(!['create','reset','enable','disable','role','revoke'].includes(b.operation))
          throw new Problem('账号操作无效')
        let secret
        if(['create','reset'].includes(b.operation)){
          const password=b.temporary
          if(typeof password!=='string'||password!==password.trim()||Array.from(password).length<12||password.length>128)
            throw new Problem('临时密码需为 12 至 128 位，首尾不能有空格')
          const salt=randomBytes(16).toString('hex')
          secret={salt,hash:await hash(password,salt)}
          if(identify(session)?.role!=='owner')return json({error:'登录已失效，请重新登录'},401)
          if(updates.running())return json({error:'正在更新，请稍后操作'},409)
        }
        asActor(()=>team.edit(b,secret))
        return json({ok:true})
      }
      if(action==='password'){
        if(limited(ip,'password',6))return json({error:'尝试过于频繁，请稍后再试'},429)
        const {current,next,confirm}=b
        if(typeof next!=='string'||Array.from(next).length<8||next.length>128||next!==next.trim())
          throw new Problem('新密码需为 8 至 128 位，首尾不能有空格')
        if(next!==confirm)throw new Problem('两次输入的新密码不一致')
        if(next===current)throw new Problem('新密码不能与当前密码相同')
        const main=user.role==='owner'
        const record=main?sessions.password():team.credential(user.name)
        if(!await verify(current,record))throw new Problem('当前密码不正确')
        const salt=randomBytes(16).toString('hex')
        const value=await hash(next,salt)
        // A concurrent rotation, logout or slug change must invalidate this request.
        if(identify(session)?.id!==user.id||(main?sessions.password():team.credential(user.name))?.salt!==record?.salt)
          return json({error:'登录已失效，请重新登录'},401)
        if(updates.running())return json({error:'正在更新，请稍后修改密码'},409)
        asActor(()=>main?sessions.changePassword(salt,value):team.edit(
          {operation:'rotate',id:user.id,revision:record.revision},{salt,hash:value}))
        endSession()
        return json({ok:true})
      }
      if(action==='entrance'){
        const old=sessionHash(session)
        const result=asActor(()=>store.admin(action,b))
        sessions.delete(old)
        grant()
        return json(result)
      }
      const result=await asActor(()=>store.adminRequest(action,b))
      // Do not deliver a delayed supplier or financial result after logout or revocation.
      const current=identify(session)
      if(!current||current.id!==user.id||!permitted(current,action,b))return json({error:'登录已失效，请重新登录'},401)
      return json(result)
    }catch(e){
      if(e instanceof Problem&&url.startsWith('/api/tools/'))return json({error:'请求未完成，请核对记录。'},400)
      if(e instanceof Problem)return json({error:e.message},400)
      console.error('request error',e.code||e.name)
      json({error:'操作失败，请检查输入或服务器状态'},500)
    }
  })
  let schedule
  server.on('listening',()=>{
    schedule=setInterval(async()=>{
      if(updates.running()||options.ready&&!options.ready())return
      try{await store.auditAs('系统计划',()=>store.maintenance.scheduled())}
      catch{console.error('scheduled backup failed')}
    },60000)
    schedule.unref()
  })
  server.on('close',()=>clearInterval(schedule))
  return server
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const {DATA_KEY,ADMIN_PASSWORD,DATA_DIR='./data',PORT=3000}=process.env
  if(!/^[0-9a-f]{64}$/i.test(DATA_KEY))throw Error('DATA_KEY 须为 32 字节随机十六进制密钥')
  mkdirSync(DATA_DIR,{recursive:true})
  const store=openStore(DATA_DIR+'/mayu.sqlite',Buffer.from(DATA_KEY,'hex'))
  let serving=!process.send,timer
  const options=process.send?{
    ready:()=>serving,root:process.env.RELEASE_DIR,
    activate:payload=>process.send({type:'activate',...payload})
  }:{}
  const server=createApp(store,ADMIN_PASSWORD,true,options)
  function serve(){
    serving=true
    timer=setInterval(()=>store.tick().catch(()=>console.error('order sync failed')),3000)
  }
  function drain(){
    clearInterval(timer)
    serving=false
    server.close(async()=>{await store.maintenance.settled();store.close();process.exit(0)})
    setTimeout(()=>process.exit(1),18000).unref()
  }
  process.on('message',msg=>{
    if(msg.type==='drain')drain()
    if(msg.type==='serve')serve()
  })
  process.on('SIGTERM',drain)
  process.on('disconnect',()=>process.exit(1))
  server.listen(Number(PORT),'0.0.0.0',()=>{
    if(process.send)process.send({type:'ready',version})
    else serve()
  })
}

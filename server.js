import {createServer} from 'node:http'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {readFileSync,mkdirSync,readdirSync} from 'node:fs'
import {extname} from 'node:path'
import {openStore,digest} from './store.js'
import {Problem} from './providers.js'
import {pathToFileURL} from 'node:url'
import {updater,version} from './updates.js'

export function createApp(store,adminKey,secure=true,options={}) {
  if(!adminKey || adminKey.length<16)throw new Error('管理密码必须至少 16 位')
  const {sessions}=store,limits=new Map()
  const updates=updater({...options,active:store.active})
  const sessionHash=token=>digest(adminKey+':'+store.slug()+':'+token)
  const assets=new Map(readdirSync(new URL('./public/',import.meta.url)).map(f=>['/'+f,readFileSync(new URL('./public/'+f,import.meta.url))]))
  const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.txt':'text/plain'}
  function limited(ip,mode,n){
    const minute=Math.floor(Date.now()/60000),key=ip+':'+mode
    if(limits.size>30000)for(const [k,v] of limits)if(v.minute!==minute)limits.delete(k)
    if(!limits.has(key)||limits.get(key).minute!==minute)limits.set(key,{minute,count:0})
    return ++limits.get(key).count>n
  }
  return createServer(async(req,res)=>{
    const url=req.url.split('?')[0]
    const ip=secure?req.headers['x-real-ip']||req.socket.remoteAddress:req.socket.remoteAddress
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cache-Control','no-store')
    function json(data,status=200){
      res.writeHead(status,{'Content-Type':'application/json;charset=utf-8'})
      res.end(JSON.stringify(data))
    }
    try{
      if(options.ready&&!options.ready())return json({error:'启动中'},503)
      if(url==='/health')return json({ok:true,version})
      if(/^\/project-icon\/\d+$/.test(url)){
        const png=store.projectIcon(Number(url.split('/').pop()))
        if(!png)return json({},404)
        res.writeHead(200,{'Content-Type':'image/png'})
        return res.end(png)
      }
      if(url==='/api/catalog')return json(store.catalog())
      if(!url.startsWith('/api/')){
        if(url==='/admin.html')return json({},404)
        const file=url==='/'?'/index.html':url==='/'+store.slug()?'/admin.html':url
        if(!assets.has(file))return json({},404)
        res.writeHead(200,{'Content-Type':types[extname(file)]+';charset=utf-8'})
        return res.end(assets.get(file))
      }
      if(req.method!=='POST'||req.headers['content-type']!=='application/json'||
        (req.headers.origin && new URL(req.headers.origin).host!==req.headers.host))return json({error:'请求来源不匹配'},403)
      if(limited(ip,'api',180))return json({error:'请求过于频繁，请稍后再试'},429)
      let raw=''
      req.setEncoding('utf8')
      for await(const s of req){raw+=s;if(raw.length>(url==='/api/admin/project'?98304:32768))return json({},413)}
      let b
      try{b=JSON.parse(raw);if(!b||typeof b!=='object')throw Error()}catch{return json({},400)}
      if(url==='/api/redeem'){
        if(updates.running()&&(b.claim||b.cancel))return json({error:'系统正在更新，请稍后操作'},503)
        if(b.claim&&typeof b.claim!=='boolean')return json({},400)
        if(b.claim&&limited(ip,'redeem',20))return json({error:'领取频率过高，请稍后再试'},429)
        return json(await store.redeem(b))
      }
      const session=req.headers.cookie?.match(/(?:^|; *)mayu=([a-f0-9]+)/)?.[1]
      function grant(){
        const token=randomBytes(32).toString('hex')
        sessions.set(sessionHash(token),Date.now()+8*3600000)
        res.setHeader('Set-Cookie','mayu='+token+'; Path=/api; HttpOnly; SameSite=Strict; Max-Age=28800'+(secure?'; Secure':''))
      }
      if(url==='/api/login'){
        if(limited(ip,'login',6))return json({error:'登录频繁，请稍后再试'},429)
        if((b.slug??'admin')!==store.slug())return json({error:'管理入口已变更'},404)
        if(typeof b.password!=='string')return json({error:'请输入管理密码'},401)
        if(!timingSafeEqual(Buffer.from(digest(String(b.password))),Buffer.from(digest(adminKey))))return json({error:'管理密码错误'},401)
        grant()
        return json({ok:true})
      }
      if(!session||!(sessions.get(sessionHash(session))>Date.now()))return json({error:'请登录管理后台'},401)
      if(url==='/api/logout'){sessions.delete(sessionHash(session));return json({ok:true})}
      if(!url.startsWith('/api/admin/'))return json({},404)
      const action=url.slice(11)
      if(action==='version')return json(updates.status())
      if(action==='check')return json(await updates.inspect(b.force))
      if(action==='update')return json(updates.start(b))
      if(updates.running()&&action!=='overview')return json({error:'更新中，请稍后操作'},409)
      if(action==='entrance'){
        const old=sessionHash(session)
        const result=store.admin(action,b)
        sessions.delete(old)
        grant()
        return json(result)
      }
      return json(await store.admin(action,b))
    }catch(e){
      if(e instanceof Problem)return json({error:e.message},400)
      console.error('request error',e.code||e.name)
      json({error:'操作失败，请检查输入或服务器状态'},500)
    }
  })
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
    server.close(()=>{store.close();process.exit(0)})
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

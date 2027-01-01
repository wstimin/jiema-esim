// Public presentation only. Never serialise the settings row or provider credentials.
import {Problem} from './providers.js'

const defaults={
  brand:'码屿', title:'', footer:'', contact:'', buy_url:'', notice:'', api_doc:true,
  announcement:'', announce:false, theme:'mint', particles:true, mobileParticles:false, loadPanel:false
}
const lengths={brand:16,title:48,footer:100,contact:300,buy_url:500,notice:300,announcement:240}
function normalize(draft){
  if(!draft || typeof draft!=='object' || Object.keys(draft).some(k=>!Object.hasOwn(defaults,k)))
    throw new Problem('站点设置字段无效')
  const next={}
  for(const [key,base] of Object.entries(defaults)){
    const value=draft[key]
    if(typeof value!==typeof base)throw new Problem('请完整提交站点设置')
    if(typeof base==='boolean'){next[key]=value;continue}
    if(value.length>(lengths[key]??16))throw new Problem('站点信息过长，请检查输入')
    next[key]=value.trim()
  }
  if(!next.brand)throw new Problem('请填写站点名称')
  if(!['mint','ocean','pine'].includes(next.theme))throw new Problem('请选择有效的主题色')
  if(next.announce&&!next.announcement)throw new Problem('开启公告前请填写公告内容')
  if(next.buy_url){
    let u
    try{u=new URL(next.buy_url)}catch{}
    if(!u||!['https:','http:'].includes(u.protocol)||u.username||u.password)
      throw new Problem('请填写不含账号密码的 HTTP 或 HTTPS 购买链接')
  }
  return next
}

export function openAppearance({db,one,all,run}){
  db.exec('CREATE TABLE IF NOT EXISTS site_versions(id INTEGER PRIMARY KEY, saved INTEGER NOT NULL, source TEXT NOT NULL, body TEXT NOT NULL)')
  const latest=()=>one('SELECT * FROM site_versions ORDER BY id DESC LIMIT 1')
  // Older releases write the original columns. Keep those fields authoritative across downgrades.
  function read(row=latest()){
    const {brand,contact,notice,buy_url,api_doc}=one('SELECT brand,contact,notice,buy_url,api_doc FROM settings WHERE id=1')
    return {...defaults,...(row?JSON.parse(row.body):{}),brand,contact:contact||'',notice:notice||'',buy_url:buy_url||'',api_doc:!!api_doc}
  }
  function append(source,body){
    run('INSERT INTO site_versions(saved,source,body) VALUES(?,?,?)',Date.now(),source,body)
    run('DELETE FROM site_versions WHERE id <= (SELECT max(id)-30 FROM site_versions)')
  }
  function record(source){
    const last=latest(),body=JSON.stringify(read(last))
    if(last?.body!==body)append(source,body)
  }
  record(latest()?'legacy':'baseline')
  function manage(){
    const history=all('SELECT * FROM site_versions ORDER BY id DESC LIMIT 30').map(({body,...r})=>({...r,values:JSON.parse(body)}))
    return {revision:history[0].id,values:read(),defaults,history}
  }
  // Caller holds the same IMMEDIATE transaction as the legacy writes.
  function save({revision,values}){
    if(revision!==latest().id)throw new Problem('站点设置已在其他窗口更新，请刷新后再修改')
    const next=normalize(values)
    if(JSON.stringify(next)===JSON.stringify(read()))return manage()
    run('UPDATE settings SET brand=?,contact=?,notice=?,buy_url=?,api_doc=? WHERE id=1',
      next.brand,next.contact,next.notice,next.buy_url,Number(next.api_doc))
    append('admin',JSON.stringify(next))
    return manage()
  }
  function catalog(){
    const {brand,title,footer,contact,buy_url,notice,api_doc,announcement,announce,theme,particles,mobileParticles,loadPanel}=read()
    return {brand,title,footer,contact,buyUrl:buy_url,notice,apiDoc:api_doc,announcement:announce?announcement:'',
      theme,particles,mobileParticles,loadPanel}
  }
  return {catalog,manage,save,record}
}

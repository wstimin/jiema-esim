import {$,icons,api,notify} from './common.js'
import {applySite} from './site-frame.js'
icons()
let site
async function load(){
  site=await api('catalog')
  applySite(site,'API 对接文档')
  const doc=$('#doc')
  const on=site.apiDoc===true&&!!doc
  if(doc){
    if(!on)doc.remove()
    else doc.hidden=false
  }
  $('#closed').hidden=on
  const base=$('#apiBase')
  if(base)base.textContent=location.origin
}
load().catch(()=>{
  $('#closed').hidden=false
  notify('暂时无法连接服务器')
})

import {$,icons,api,notify} from './common.js'
icons()
let site
async function load(){
  site=await api('catalog')
  $('#brand').textContent=site.brand
  const on=!!site.apiDoc
  $('#doc').hidden=!on
  $('#closed').hidden=on
  const base=$('#apiBase')
  if(base)base.textContent=location.origin
  const buy=$('#buy')
  if(buy){buy.hidden=!site.buyUrl;if(site.buyUrl)buy.href=site.buyUrl}
  document.title=site.brand+' · API 对接文档'
}
load().catch(()=>{
  $('#closed').hidden=false
  notify('暂时无法连接服务器')
})

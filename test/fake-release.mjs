import {readFileSync} from 'node:fs'
// Only preloaded in the child processes of the isolated upgrade test.
globalThis.fetch=async url=>{
  const {v,sha,data}=JSON.parse(readFileSync(process.env.FIXTURE))
  const meta={tag_name:'v'+v,assets:[{name:'mayu-update.json',digest:'sha256:'+sha}]}
  const body=url.endsWith('/releases/latest')?JSON.stringify(meta):data
  return {url,ok:true,body:[Buffer.from(body)]}
}

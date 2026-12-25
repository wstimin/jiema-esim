import {readFileSync,writeFileSync,mkdirSync,readdirSync,copyFileSync} from 'node:fs'
import {join} from 'node:path'
import {version,allowed} from '../updates.js'

const dest='dist/install'
mkdirSync(dest+'/public',{recursive:true})
mkdirSync(dest+'/deploy',{recursive:true})
mkdirSync(dest+'/test',{recursive:true})
const names=['package.json',...readdirSync('.').filter(n=>n.endsWith('.js'))]
for(const dir of ['public','deploy','test']){
  for(const name of readdirSync(dir))names.push(dir+'/'+name)
}
const files=Object.create(null)
for(const path of [...names,'README.md','Dockerfile','compose.yaml','install.sh','.dockerignore','.gitignore','.gitattributes']){
  copyFileSync(path,join(dest,path))
  if(allowed(path))files[path]=readFileSync(path).toString('base64')
}
writeFileSync('dist/mayu-update.json',JSON.stringify({format:1,version,files}))
console.log('Built v'+version+' with '+Object.keys(files).length+' runtime files')

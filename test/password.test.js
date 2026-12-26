import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {openStore} from '../store.js'
import {createApp} from '../server.js'

test('password rotation revokes all sessions, rejects invalid changes and survives reopen',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mayu-auth-')),path=join(dir,'store.sqlite')
  const key=randomBytes(32),secret=()=>randomBytes(18).toString('hex')
  const original=secret(),next=secret()
  let store,server
  async function boot(){
    store=openStore(path,key)
    server=createApp(store,original,false)
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
  }
  async function close(){
    if(server?.listening)await new Promise(resolve=>server.close(resolve))
    store?.close()
    store=null
  }
  t.after(async()=>{await close();unlinkSync(path);rmdirSync(dir)})
  const post=async(action,data={},cookie='')=>fetch('http://127.0.0.1:'+server.address().port+'/api/'+action,{
    method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(data)})
  const login=async password=>(await post('login',{password})).headers.get('set-cookie')?.split(';')[0]
  const payload={current:original,next,confirm:next}
  await boot()
  const a=await login(original),b=await login(original)
  assert(a&&b&&a!==b)
  assert.equal((await post('admin/password',payload)).status,401)
  for(const bad of [{current:'wrong'},{confirm:'different'},{next:'short',confirm:'short'},{next:original,confirm:original}]){
    assert.equal((await post('admin/password',{...payload,...bad},a)).status,400)
  }
  assert.equal((await post('admin/overview',{},b)).status,200)
  const res=await post('admin/password',payload,a)
  assert.equal(res.status,200)
  assert.match(res.headers.get('set-cookie'),/Max-Age=0/)
  for(const cookie of [a,b])assert.equal((await post('admin/overview',{},cookie)).status,401)
  assert.equal(await login(original),undefined)
  assert(await login(next))
  await close()
  assert(!readFileSync(path).includes(next))
  await boot()
  assert.equal(await login(original),undefined)
  const cookie=await login(next)
  assert(cookie)
  const overview=await (await post('admin/overview',{},cookie)).text()
  assert(!overview.includes(next))
  assert(!overview.includes(store.sessions.password().salt))
  const changes=await Promise.all([a,b].map(async()=>{
    const pwd=secret()
    const response=await post('admin/password',{current:next,next:pwd,confirm:pwd},cookie)
    return response.status
  }))
  assert.deepEqual(changes.sort(),[200,401])
})

import {Problem,dollars} from './providers.js'

export const chinaDay=t=>new Date(t+8*3600000).toISOString().slice(0,10)
export function limitUSD(amount,currency,fx){
  return currency==='CNY'?Math.floor(amount*10000/Math.round(fx*10000)):amount
}
export function planDetails(b,fx){
  const uses=Number(b.uses),days=b.validity==='forever'?0:Number(b.days)
  const amount=dollars(b.cap),currency=b.currency
  if(!Number.isInteger(uses)||uses<1||uses>10000)throw new Problem('次数请填写 1 到 10000 的整数')
  if(!['forever','issue','first'].includes(b.validity)||!Number.isInteger(days)||days<0||days>3650||(!days&&b.validity!=='forever'))
    throw new Problem('请选择有效期并填写 1 到 3650 天')
  if(!['CNY','USD'].includes(currency)||limitUSD(amount,currency,fx)<1)throw new Problem('请设置有效采购上限')
  function scope(list,re){
    if(!Array.isArray(list)||list.length>500||list.some(x=>typeof x!=='string'||!re.test(x)))throw new Problem('项目或地区范围无效')
    return [...new Set(list)]
  }
  const services=scope(b.services??[],/^[\w-]{1,24}$/),countries=scope(b.countries??[],/^\d{1,6}$/)
  if(!services.length&&!b.allServices)throw new Problem('请选择至少一个项目或勾选全部项目')
  if(!countries.length&&!b.allCountries)throw new Problem('请选择至少一个国家或勾选全部国家')
  return {uses,days,validity:b.validity,manual:b.manual===true,amount,currency,
    services:b.allServices?[]:services,countries:b.allCountries?[]:countries}
}

export function market({source,all,run,one}){
  const pending=new Map(),cache=new Map()
  function cached(key,ms,force,load){
    const hit=cache.get(key)
    if(hit&&!force&&Date.now()-hit.time<ms)return Promise.resolve(hit.value)
    if(pending.has(key))return pending.get(key)
    const task=Promise.resolve().then(load).then(value=>{
      cache.set(key,{time:Date.now(),value})
      if(cache.size>256)cache.delete(cache.keys().next().value)
      return value
    }).finally(()=>pending.delete(key))
    pending.set(key,task)
    return task
  }
  function invalidate(pid){
    for(const k of cache.keys())if(k.startsWith(pid+':'))cache.delete(k)
    run('DELETE FROM directories WHERE pid=?',pid)
  }
  async function directory(pid,force=false){
    const old=one('SELECT * FROM directories WHERE pid=?',pid)
    if(!force&&old&&Date.now()-old.synced<6*3600000)return {...JSON.parse(old.body),synced:old.synced}
    try{
      return await cached(pid+':dir',60000,force,async()=>{
        const data=await source(pid).directory()
        const synced=Date.now()
        run('INSERT OR REPLACE INTO directories VALUES(?,?,?)',pid,JSON.stringify(data),synced)
        return {...data,synced}
      })
    }catch(e){
      if(old&&!force)return {...JSON.parse(old.body),synced:old.synced,stale:true}
      throw e
    }
  }
  function prices(pid,service='',force=false){
    return cached(pid+':price:'+service,60000,force,()=>source(pid).prices(service))
  }
  async function rows(pid,services,force){
    if(!services.length||services.length>8)return prices(pid,'',force)
    const results=await Promise.allSettled(services.map(s=>prices(pid,s,force)))
    const ok=results.filter(r=>r.status==='fulfilled')
    if(!ok.length)throw results[0].reason
    return ok.flatMap(r=>r.value)
  }
  // Never send costs, provider IDs or a rejected choice to a card holder.
  async function choices(r,plan,fx){
    const cap=limitUSD(plan.amount,plan.currency,fx)
    const selected=new Set(plan.services),regions=new Set(plan.countries)
    const [{services,countries},quotes]=await Promise.all([directory(r.pid),rows(r.pid,plan.services,false)])
    const sm=new Map(services.map(s=>[s.code,s])),cm=new Map(countries.map(c=>[c.code,c]))
    const result=[]
    for(const item of quotes){
      if(!sm.has(item.service)||!cm.has(item.country)||item.stock<=0||item.cost>cap||
        selected.size&&!selected.has(item.service)||regions.size&&!regions.has(item.country))continue
      result.push({...item,project:sm.get(item.service),region:cm.get(item.country)})
    }
    return result
  }
  function publicOptions(rows,manual,only){
    const services=new Map()
    for(const row of rows){
      if(!services.has(row.service))services.set(row.service,{...row.project,stock:0})
      services.get(row.service).stock+=row.stock
    }
    return {services:[...services.values()],countries:manual&&only?rows.filter(r=>r.service===only).map(r=>({...r.region,stock:r.stock})):[]}
  }
  let next=0
  async function sync(){
    if(Date.now()<next)return
    next=Date.now()+6*3600000
    for(const {id} of all("SELECT id FROM sources WHERE enabled=1 AND kind!='demo'")){
      try{await directory(id)}catch{}
    }
  }
  return {directory,prices,choices,publicOptions,sync,invalidate}
}

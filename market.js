import {Problem,dollars} from './providers.js'

export const chinaDay=t=>new Date(t+8*3600000).toISOString().slice(0,10)
// 未设置价格上限时的兜底上限（99999 美元）
export const NO_CAP=99999*1000000
export function limitUSD(amount,currency,fx){
  return currency==='CNY'?Math.floor(amount*10000/Math.round(fx*10000)):amount
}
// 每个上游（供应商）自己的价格区间（sources.price_<kind>_min/max，美元字符串，空=不限）：返回微美元，0 表示不限
export function sourceRange(p,kind){
  const parse=v=>{if(v==null)return 0;const s=String(v).trim();if(!s)return 0;try{return dollars(s)}catch{return 0}}
  return {min:parse(p&&p['price_'+kind+'_min']),max:parse(p&&p['price_'+kind+'_max'])}
}
export function planDetails(b,fx){
  const uses=Number(b.uses),days=b.validity==='forever'?0:Number(b.days)
  if(!Number.isInteger(uses)||uses<1||uses>10000)throw new Problem('次数请填写 1 到 10000 的整数')
  if(!['forever','issue','first'].includes(b.validity)||!Number.isInteger(days)||days<0||days>3650||(!days&&b.validity!=='forever'))
    throw new Problem('请选择有效期并填写 1 到 3650 天')
  function scope(list,re){
    if(!Array.isArray(list)||list.length>500||list.some(x=>typeof x!=='string'||!re.test(x)))throw new Problem('项目或地区范围无效')
    return [...new Set(list)]
  }
  const services=scope(b.services??[],/^[\w-]{1,24}$/),countries=scope(b.countries??[],/^[\w:.-]{1,40}$/)
  if(!services.length&&!b.allServices)throw new Problem('请选择至少一个项目或勾选全部项目')
  if(!countries.length&&!b.allCountries)throw new Problem('请选择至少一个国家或勾选全部国家')
  return {uses,days,validity:b.validity,manual:b.manual===true,
    services:b.allServices?[]:services,countries:b.allCountries?[]:countries}
}

export function market({source,all,run,one,registry,projects}){
  const epochs=new Map(),pending=new Map(),cache=new Map()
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
    epochs.set(pid,(epochs.get(pid)||0)+1)
    registry.invalidate()
    for(const k of cache.keys())if(k.startsWith(pid+':'))cache.delete(k)
    run('DELETE FROM directories WHERE pid=?',pid)
  }
  async function directory(pid,force=false){
    const old=one('SELECT * FROM directories WHERE pid=?',pid)
    if(!force&&old&&Date.now()-old.synced<6*3600000)return {...JSON.parse(old.body),synced:old.synced}
    // 缓存键带上配置版本：切换配置后不会拿到旧版本的目录或误用旧目录兜底
    const epoch=epochs.get(pid)
    try{
      return await cached(pid+':dir:'+epoch,60000,force,async()=>{
        const data=await source(pid).directory()
        if(epoch!==epochs.get(pid))throw new Problem('供应商配置已变更')
        registry.ingest(pid,data)
        const synced=Date.now()
        run('INSERT OR REPLACE INTO directories VALUES(?,?,?)',pid,JSON.stringify(data),synced)
        return {...data,synced}
      })
    }catch(e){
      if(old&&!force&&epoch===epochs.get(pid))return {...JSON.parse(old.body),synced:old.synced,stale:true}
      throw e
    }
  }
  function prices(pid,service='',force=false){
    return cached(pid+':price:'+epochs.get(pid)+':'+service,60000,force,()=>source(pid).prices(service))
  }
  async function rows(pid,services,force){
    if(!services.length||services.length>8)return prices(pid,'',force)
    const results=await Promise.allSettled(services.map(s=>prices(pid,s,force)))
    const ok=results.filter(r=>r.status==='fulfilled')
    if(!ok.length)throw results[0].reason
    return ok.flatMap(r=>r.value)
  }
  // Translate legacy plan restrictions using only their original source's codes.
  function scope(origin,kind,codes){
    if(!codes.length)return null
    return new Set(codes.map(code=>origin?registry.lookup(origin,kind,code)?.code:code).filter(Boolean))
  }
  async function choices(r,plan,fx,force=false,filter=true){
    const relevant=new Set(projects.index().list.filter(x=>x.enabled).flatMap(x=>x.links.filter(l=>l.active).map(l=>l.pid)))
    // 卡种绑定了上游（供应商 pid，或 haha 的 pid:渠道）：只从这条上游取号
    const bind=String(r.bind||'').trim()
    const [bindPid,bindChannel]=bind?bind.split(':'):[]
    const bindCountry=bindChannel?'haha:'+bindChannel:''
    const providers=all("SELECT id FROM sources WHERE enabled=1 AND kind!='demo'").filter(p=>relevant.has(p.id)&&(!bindPid||String(p.id)===String(bindPid)))
    const synced=await Promise.allSettled(providers.map(p=>directory(p.id)))
    const selected=scope(r.pid,'services',plan.services),regions=scope(r.pid,'countries',plan.countries)
    const revision=registry.revision()
    const results=await Promise.allSettled(providers.map(async({id},i)=>{
      const p=one('SELECT id,name,priority,price_manual_min,price_manual_max FROM sources WHERE id=? AND enabled=1',id)
      if(!p)return []
      // 手动接码价格区间按上游各自设置（留空=不限）
      const range=filter?sourceRange(p,'manual'):{min:0,max:0}
      const cap=range.max||NO_CAP
      if(synced[i].status==='rejected')throw synced[i].reason
      const {services,countries}=synced[i].value
      function allowed(items,kind,restriction){
        const map=new Map()
        for(const x of items){
          const unit=kind==='services'?projects.lookup(p.id,x.code):registry.lookup(p.id,kind,x.code)
          if(unit?.enabled&&(!restriction||restriction.has(unit.code)))map.set(x.code,unit)
        }
        return map
      }
      const sm=allowed(services,'services',selected),cm=allowed(countries,'countries',regions)
      if(!sm.size||!cm.size)return []
      const quotes=await rows(p.id,[...sm.keys()],force)
      const result=[]
      for(const item of quotes){
        const project=sm.get(item.service),region=cm.get(item.country)
        if(!project||!region||item.stock<=0||item.cost>cap)continue
        if(bindCountry&&region.code!==bindCountry)continue
        if(project.regions.length&&!project.regions.includes(region.code))continue
        // 该上游的手动价格区间：低于下限或高于上限的档位不选
        if(range.min&&item.cost<range.min)continue
        result.push({pid:p.id,priority:p.priority,provider:p.name,localService:item.service,localCountry:item.country,
          service:project.code,country:region.code,stock:item.stock,cost:item.cost,cap,min:range.min,project,region,revision})
      }
      return result
    }))
    const ok=results.filter(r=>r.status==='fulfilled')
    if(!ok.length&&providers.length)throw new Problem('上游暂无可用报价')
    const byPrice=(a,b)=>a.cost-b.cost||b.stock-a.stock||a.pid-b.pid
    const priority=registry.strategy()==='priority'
    return ok.flatMap(x=>x.value).sort((a,b)=>(priority?a.priority-b.priority:0)||byPrice(a,b))
  }
  function publicOptions(rows,manual,only){
    function group(key){
      const map=new Map()
      for(const row of rows){
        if(key==='region'&&only!==row.service)continue
        const {code,name,alias}=row[key]
        if(!map.has(code)){
          const info={code,name,alias:alias.slice(0,240),stock:0}
          if(key==='project'){
            info.category=row.project.category
            if(row.project.hasIcon)info.icon='/project-icon/'+row.project.id
          }
          map.set(code,info)
        }
        map.get(code).stock+=row.stock
      }
      return [...map.values()]
    }
    return {services:group('project'),countries:manual&&only?group('region'):[]}
  }
  async function quotes(service,force){
    // 后台「报价与库存」展示全部上游档位，不受全局价格区间过滤
    const data=await choices({}, {services:[service],countries:[]},1,force,false)
    return data.map(x=>({provider:x.provider,country:x.region.name,cost:x.cost,stock:x.stock}))
  }
  let next=0
  async function sync(){
    if(Date.now()<next)return
    next=Date.now()+6*3600000
    for(const {id} of all("SELECT id FROM sources WHERE enabled=1 AND kind!='demo'")){
      try{await directory(id)}catch{}
    }
  }
  return {directory,prices,choices,publicOptions,sync,invalidate,quotes}
}

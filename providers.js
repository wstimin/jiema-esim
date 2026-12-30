import https from 'node:https'
import {lookup} from 'node:dns'
import {BlockList} from 'node:net'

export const grizzly = 'https://api.grizzlysms.com/stubs/handler_api.php'
export class Problem extends Error {}
export class Declined extends Problem {}

const blocked = new BlockList()
for (const cidr of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [ip,n]=cidr.split('/')
  blocked.addSubnet(ip,Number(n))
}
export function endpoint(input) {
  let u
  try {u=new URL(input)} catch {throw new Problem('请输入完整的 HTTPS 接口地址')}
  if(u.protocol!=='https:' || u.username || u.password || u.search || u.hash || u.port ||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)) throw new Problem('接口仅支持公网 HTTPS 域名，请去掉查询参数和端口')
  return u.href
}
const RETRY_CODES=new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE','ECONNABORTED','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH'])
function networkError(e){
  if(!e)return false
  if(e.name==='TimeoutError'||e.name==='AbortError')return true
  return RETRY_CODES.has(e.code)
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
function request(url,timeout=12000) {
  return new Promise((resolve,reject)=>{
    const req=https.get(url,{agent:false,family:4,signal:AbortSignal.timeout(timeout),
      lookup(host,opts,cb) {
        lookup(host,{family:4},(err,ip)=>{
          if(err || blocked.check(ip)){const e=new Error('address');e.noRetry=true;return cb(e)}
          cb(null,ip,4)
        })
      }
    },res=>{
      let body='',aborted=false
      res.setEncoding('utf8')
      res.on('data',s=>{body+=s;if(body.length>24*1024*1024){aborted=true;const e=new Error('size');e.noRetry=true;req.destroy(e)}})
      res.on('error',reject)
      res.on('close',()=>{if(!res.complete&&!aborted){const e=new Error('响应中断');e.code='ECONNRESET';reject(e)}})
      res.on('end',()=>res.statusCode===200?resolve(body.trim()):reject(new Error('status')))
    })
    req.on('error',reject)
  })
}

const errors={
  BAD_KEY:'接口密钥无效',NO_BALANCE:'供应商余额不足',NO_NUMBERS:'当前库存不足或成本超过上限',
  BAD_SERVICE:'服务代码无效',BAD_ACTION:'供应商不支持此方法',BAD_COUNTRY:'国家代码无效',
  SERVICE_UNAVAILABLE_REGION:'供应商限制当前地区', 'The service is prohibited for sale by administration':'该服务禁止销售'
}
export function dollars(value) {
  if(!/^\d{1,5}(\.\d{1,6})?$/.test(String(value))) throw new Problem('美元金额格式有误')
  return Math.round(Number(value)*1e6)
}
export function adapter(p,send=request) {
  async function call(action,params={},url=p.url,{retries=1,timeout=12000}={}) {
    const u=new URL(url)
    u.search=new URLSearchParams({api_key:p.secret,action,...params})
    let raw
    for(let attempt=0;;attempt++){
      try{raw=await send(u,timeout);break}
      catch(e){
        // 网络类异常（超时、断连）自动再问一次；响应类错误（address/size/status）不重试
        if(attempt<retries&&networkError(e)){await sleep(400);continue}
        throw new Problem('供应商连接异常，请检查地址或网络')
      }
    }
    if(Object.hasOwn(errors,raw)) throw new Declined(errors[raw])
    return raw
  }
  function parse(raw) {
    try {return JSON.parse(raw)} catch {throw new Problem('供应商响应格式不匹配')}
  }
  return {
    async directory(){
      const host=p.kind==='grizzly'?'https://grizzlysms.com/stubs/handler_api.php':p.url
      async function services(){
        try{return parse(await call('getServicesList',{},host))}
        catch(e){if(host===p.url)throw e;return parse(await call('getServicesList'))}
      }
      const [ss,cs]=await Promise.all([services(),call('getCountries').then(parse)])
      const list=(data,country)=>Object.entries(data||{}).flatMap(([k,v])=>{
        const code=String(v?.code??k)
        const id=country?String(v?.id??k):code
        const name=String((typeof v==='string'?v:v?.chn||v?.name||v?.eng||v?.rus)||'').trim().slice(0,100)
        if(!name||!(country?/^\d{1,6}$/:/^[A-Za-z0-9_-]{1,24}$/).test(id))return []
        const synonym=country?({'12':'美国 USA United States','16':'英国 UK United Kingdom','36':'加拿大 Canada'}[id]||''):
          ({dr:'AI 聊天 OpenAI ChatGPT',acz:'Claude 克劳德',go:'Google Gmail 谷歌',tg:'Telegram 电报',lf:'TikTok 抖音'}[id]||'')
        return [{code:id,name,alias:[v.eng,v.chn,v.name,synonym].filter(x=>x&&x!==name).join(' ').slice(0,160)}]
      })
      const result={services:list(ss?.services??ss,false),countries:list(cs?.countries??cs,true)}
      if(!result.services.length||!result.countries.length)throw new Problem('上游未返回有效的项目或国家目录')
      return result
    },
    async prices(service){
      // 灰熊 getPricesV2 返回分档价格：{country:{service:{price:count}}}，每档一条记录
      if(p.kind==='grizzly'){
        try{
          const json=parse(await call('getPricesV2',service?{service}:{}))
          const rows=[]
          for(const [country,items] of Object.entries(json||{})){
            if(!/^\d+$/.test(country))continue
            for(const [key,tiers] of Object.entries(items||{})){
              if(service&&key!==service)continue
              if(!tiers||typeof tiers!=='object')continue
              for(const [price,count] of Object.entries(tiers)){
                if(!/^\d+$/.test(String(count)))continue
                try{
                  const cost=dollars(price)
                  if(cost>0&&Number(count)>0)rows.push({country,service:key,cost,stock:Number(count)})
                }catch{}
              }
            }
          }
          if(rows.length)return rows
        }catch{}
      }
      const json=parse(await call('getPrices',service?{service}:{}))
      const rows=[]
      for(const [country,items] of Object.entries(json||{})){
        if(!/^\d+$/.test(country))continue
        for(const [key,item] of Object.entries(items||{})){
          if(service&&key!==service)continue
          if(!/^\d+$/.test(String(item?.count)))continue
          try{
            const cost=dollars(item.cost)
            if(cost>0)rows.push({country,service:key,cost,stock:Number(item.count)})
          }catch{}
        }
      }
      if(!rows.length&&Object.keys(json||{}).length)throw new Problem('上游价格格式不匹配')
      return rows
    },
    async balance(){
      const m=/^ACCESS_BALANCE:(\d+(?:\.\d+)?)$/.exec(await call('getBalance'))
      if(!m) throw new Problem('未返回兼容的余额数据')
      return Number(m[1])
    },
    async quote({service,country}){
      const json=parse(await call('getPrices',{service,country}))
      const item=json?.[country]?.[service]
      if(!item || !/^\d+$/.test(String(item.count))) throw new Problem('无匹配报价，请核对服务和国家代码')
      return {stock:Number(item.count),cost:dollars(item.cost)}
    },
    async buy({service,country,cap,min=0}){
      // 买号不重发（上游可能已开号扣费），只把等待时间放宽到 25 秒
      // 灰熊支持 minPrice：价格区间下限会传给上游，只分配区间内的档位
      const params={service,country,maxPrice:String(cap/1e6)}
      if(p.kind==='grizzly'&&min>0)params.minPrice=String(min/1e6)
      const res=parse(await call('getNumberV2',params,p.url,{retries:0,timeout:25000}))
      const cost=dollars(res?.activationCost)
      const ref=String(res.activationId)
      if(Number(res.currency)!==840 || cost>cap || (min>0&&cost<min) || !/^\d{1,24}$/.test(ref) || !/^\+?\d{5,16}$/.test(String(res.phoneNumber)))
        throw new Problem('订单币种、成本或号码信息不符')
      const duration=Date.parse(res.activationEnd)-Date.parse(res.activationTime)
      const delay=Date.parse(res.activationCancel)-Date.parse(res.activationTime)
      return {ref,cost,phone:'+'+String(res.phoneNumber).replace(/^\+/,''),ttl:duration>0?Math.min(duration,86400000):1200000,
        ...(Number.isFinite(delay)?{cancelDelay:Math.max(delay,0)}:{})}
    },
    async cancel(id){
      const raw=await call('setStatus',{id,status:8})
      if(raw==='EARLY_CANCEL_DENIED'||raw==='CANCEL_TOO_EARLY')throw new Problem('上游暂不允许取消，请稍后再试')
      if(raw==='ACCESS_CANCEL'||raw==='STATUS_CANCEL')return {state:p.kind==='grizzly'?'refunded':'review'}
      throw new Problem('上游尚未确认取消，请刷新查询')
    },
    async poll(id) {
      const raw=await call('getStatus',{id})
      if(raw.startsWith('STATUS_OK:') && raw.slice(10).trim()) return {state:'done',sms:raw.slice(10).trim().slice(0,1000)}
      if(/^STATUS_WAIT/.test(raw)) return {state:'waiting'}
      if(raw==='STATUS_CANCEL') return {state:p.kind==='grizzly'?'refunded':'review'}
      if(raw==='STATUS_REFUNDED')return {state:'refunded'}
      throw new Problem('上游状态待确认')
    }
  }
}

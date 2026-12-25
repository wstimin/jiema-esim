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
function request(url) {
  return new Promise((resolve,reject)=>{
    const req=https.get(url,{agent:false,family:4,signal:AbortSignal.timeout(12000),
      lookup(host,opts,cb) {
        lookup(host,{family:4},(err,ip)=>{
          if(err || blocked.check(ip)) return cb(new Error('address'))
          cb(null,ip,4)
        })
      }
    },res=>{
      let body=''
      res.setEncoding('utf8')
      res.on('data',s=>{body+=s;if(body.length>262144)req.destroy(new Error('size'))})
      res.on('error',reject)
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
  if (p.kind==='demo') return {
    balance:async()=>100, quote:async()=>({stock:100,cost:200000}),
    buy:async()=>({ref:String(Date.now()),phone:'+1 202 555 0148',cost:200000,ttl:1200000}),
    poll:async ref=>Date.now()-Number(ref)>8500?{state:'done',sms:'628 451'}:{state:'waiting'}
  }
  async function call(action,params={}) {
    const u=new URL(p.url)
    u.search=new URLSearchParams({api_key:p.secret,action,...params})
    let raw
    try {raw=await send(u)} catch {throw new Problem('供应商连接异常，请检查地址或网络')}
    if(Object.hasOwn(errors,raw)) throw new Declined(errors[raw])
    return raw
  }
  function parse(raw) {
    try {return JSON.parse(raw)} catch {throw new Problem('供应商响应格式不匹配')}
  }
  return {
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
    async buy({service,country,cap}){
      const res=parse(await call('getNumberV2',{service,country,maxPrice:String(cap/1e6)}))
      const cost=dollars(res?.activationCost)
      const ref=String(res.activationId)
      if(Number(res.currency)!==840 || cost>cap || !/^\d{1,24}$/.test(ref) || !/^\+?\d{5,16}$/.test(String(res.phoneNumber)))
        throw new Problem('订单币种、成本或号码信息不符')
      const duration=Date.parse(res.activationEnd)-Date.parse(res.activationTime)
      return {ref,cost,phone:'+'+String(res.phoneNumber).replace(/^\+/,''),ttl:duration>0?Math.min(duration,86400000):1200000}
    },
    async poll(id) {
      const raw=await call('getStatus',{id})
      if(raw.startsWith('STATUS_OK:') && raw.length>10) return {state:'done',sms:raw.slice(10,1010)}
      if(/^STATUS_WAIT/.test(raw)) return {state:'waiting'}
      if(raw==='STATUS_CANCEL') return {state:'closed'}
      throw new Problem('上游状态待确认')
    }
  }
}

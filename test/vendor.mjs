export function fakeVendor(){
  return {
    directory:async()=>({
      services:[{code:'chat',name:'智能对话',alias:'AI Chat'},{code:'mail',name:'云端邮箱',alias:'Mail'},{code:'video',name:'短视频',alias:'Video'}],
      countries:[{code:'12',name:'美国',alias:'United States USA'},{code:'16',name:'英国',alias:'United Kingdom UK'},{code:'36',name:'加拿大',alias:'Canada'}]
    }),
    prices:async service=>['chat','mail','video'].filter(s=>!service||s===service).flatMap((s,i)=>
      ['12','16','36'].map((country,j)=>({service:s,country,stock:80-i*10+j*8,cost:200000+j*50000}))),
    cancel:async ref=>Date.now()-Number(ref)>8500?{state:'done',sms:'628 451'}:{state:'refunded'},
    balance:async()=>100, quote:async()=>({stock:100,cost:200000}),
    buy:async({country})=>({ref:String(Date.now()),phone:country==='16'?'+44 7700 900123':country==='36'?'+1 416 555 0123':'+1 202 555 0148',cost:country==='16'?250000:country==='36'?300000:200000,ttl:1200000,cancelDelay:3000}),
    poll:async ref=>Date.now()-Number(ref)>8500?{state:'done',sms:'628 451'}:{state:'waiting'}
  }
}

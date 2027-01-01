// Both dashboards report measured load, not availability guarantees.
export function resourceState(data,maintenance=false){
  if(maintenance)return '更新维护中'
  if(!data||!Number.isFinite(data.at)||!['capacity','free','used','queued','waiting','confirm']
    .every(k=>Number.isSafeInteger(data[k])&&data[k]>=0))return '数据异常'
  if(!data.capacity)return '暂无容量'
  if(data.queued>0)return '正在排队'
  if(!data.free)return '资源繁忙'
  return '有空闲资源'
}

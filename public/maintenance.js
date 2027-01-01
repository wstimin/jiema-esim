import {esc as e,icon,time,notify} from './common.js'

function size(n){
  if(!Number.isFinite(n))return '未知'
  const i=Math.min(4,Math.max(0,Math.floor(Math.log(n||1)/Math.log(1024))))
  return (n/1024**i).toFixed(i>0?1:0)+' '+['B','KiB','MiB','GiB','TiB'][i]
}
export function maintenance({maintenance:m,active},panel,table){
  if(!m.available)return panel('History','备份与恢复','<p>当前使用内存数据库，无法创建持久备份。</p>')
  const p=m.policy,low=m.free<m.required,busy=m.busy?'disabled':''
  const warning=m.unavailable?'无法读取备份目录或磁盘，请检查数据盘。':low?'磁盘可用空间不足，暂时无法创建备份。':m.busy?'备份或验证正在进行，请稍后刷新。':''
  const metrics=[['数据库大小',size(m.bytes)],['磁盘可用',size(m.free)],['备份所需空间',size(m.required)],['上次验证通过',time(m.list.reduce((v,r)=>r.valid?Math.max(v,r.checked):v,0))]]
  const rows=m.list.map(r=>[
    time(r.created),r.automatic?'自动':'手动',e(r.id.slice(0,8)),size(r.bytes),
    '<span class="tag '+(r.valid?'done':'cost')+'">'+(r.valid?'已通过':'需检查')+'</span>',time(r.checked),
    `<button type="button" class="link" data-verify="${e(r.id)}" ${busy}>隔离验证</button>`])
  return `<div id="backupDesk">`+panel('ShieldCheck','数据保护',`
    <div class="backupStats">${metrics.map(([k,v])=>'<div><small>'+k+'</small><strong>'+v+'</strong></div>').join('')}</div>
    <div class="row"><div><p>每份新备份都会加密并在临时目录还原检查。请单独保管原始数据密钥。</p>
      <p id="backupProgress" role="status">${warning||'隔离验证不会替换当前数据库。'}</p></div>
      <button type="button" id="backupNow" class="primary" ${warning?'disabled':''}>${icon('Plus',16)}立即备份</button></div>`)+
    panel('History','自动备份计划',`
      <form id="backupPlan"><div class="tools">
        <label class="tick"><input type="checkbox" name="enabled" ${p.enabled?'checked':''}>每 24 小时备份</label>
        <label class="backupKeep">保留最近 <input type="number" name="retain" required min="1" max="30" step="1" value="${p.retain}"> 份自动备份</label>
        <button class="outline" ${busy}>保存计划</button>
      </div></form>
      <p>${p.enabled?'下次计划时间 '+time(p.due):'计划已关闭。首次启用后约 1 分钟内开始备份。'} 新自动备份通过验证后才清理旧份，手动备份始终保留。</p>
      ${p.failed&&p.enabled?'<p role="alert">上次自动备份失败，请检查磁盘与目录权限。系统将在计划时间重试。</p>':''}
      ${p.cleanup?'<p role="alert">有 '+p.cleanup+' 份旧备份尚未清理，请检查目录权限。</p>':''}`)+
    panel('Layers3','备份记录 · '+rows.length+' 份',table('创建时间|方式|编号|文件大小|状态|上次检查|操作',rows,'还没有备份，点击「立即备份」创建第一份'))+
    panel('RefreshCw','升级与回退',`<p>${active?'当前有任务在运行，请等任务结束后再升级。':'当前无运行中的任务。'} 更新前会再次检查任务和数据盘空间。${m.rollbackProtected?'新版本在开放访问前有 5 秒观察期。启动或观察失败时，校验副本后恢复升级前的数据库和程序。副本异常时停止启动，开放访问后不自动覆盖数据。':'当前启动器未确认数据库回退保护。请提前保留独立备份，程序回退后仍需核对数据库。'}</p>
      <div class="tools"><a class="link" href="#updates">系统更新 ${icon('ArrowRight',16)}</a><a class="link" href="#audit">配置日志 ${icon('ArrowRight',16)}</a></div>`)+
    '</div>'
}

export function bindMaintenance(m,post,refresh,safe){
  const desk=document.querySelector('#backupDesk')
  if(!desk)return
  const plan=desk.querySelector('form'),status=desk.querySelector('#backupProgress')
  function send(action,body,message,done){
    const controls=Array.from(desk.querySelectorAll('button,input')).filter(x=>!x.disabled)
    for(const el of controls)el.disabled=true
    status.textContent=message
    safe(async()=>{
      try{
        await post(action,body)
        notify(done)
        if(desk.isConnected)await refresh()
      }catch(err){
        status.textContent=err.message
        if(action==='backupVerify'&&err.status===400&&desk.isConnected)await refresh()
        throw err
      }finally{for(const el of controls)el.disabled=false}
    })
  }
  plan.onsubmit=ev=>{
    ev.preventDefault()
    ev.stopPropagation()
    send('backupPolicy',{enabled:plan.elements.enabled.checked,retain:plan.elements.retain.valueAsNumber,
      revision:m.policy.revision},'正在保存计划…','备份计划已保存')
  }
  desk.querySelector('#backupNow').onclick=()=>send('backupCreate',{},'正在创建加密备份并隔离验证…','备份已创建，隔离验证通过')
  for(const b of desk.querySelectorAll('[data-verify]')){
    b.onclick=()=>send('backupVerify',{id:b.dataset.verify},'正在临时目录中验证备份…','隔离验证通过，当前数据库未替换')
  }
}

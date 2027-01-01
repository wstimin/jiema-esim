import {esc,icon,time,notify} from './common.js'

export const roles={
  owner:['主管理员','管理全部后台功能与成员权限'],
  operations:['运营','编辑前台展示、联系与购买信息，恢复站点版本'],
  finance:['财务','只读经营报表和汇总数据，可下载核销日报'],
  support:['客服','查看待处理数量、已发布公告和商家联系方式'],
  viewer:['只读审计','查看配置日志、变更时间和操作账号']
}
const delegated=Object.entries(roles).filter(([key])=>key!=='owner')
const roleName=key=>roles[key]?.[0]||'未分配'
const inputPassword=(name,label,temporary=false)=>`<label>${label}<input type="password" required name="${name}" autocomplete="${name==='current'?'current':'new'}-password" minlength="${temporary?12:name==='current'?1:8}" maxlength="128" placeholder="${temporary?'至少 12 位，首次登录后需修改':'请输入'+label}"></label>`

export function profile(user){
  return `<section class="panel personal">
    <h2>${icon('ShieldCheck')} ${esc(user.name)} · ${roleName(user.role)}</h2>
    <p>${roles[user.role][1]}</p>
    <h3>${user.changeRequired?'请先更换临时密码':'修改我的密码'}</h3>
    <p>${user.changeRequired?'更换后重新登录，才能进入已授权的页面。':'修改后，本账号的所有会话将退出。'}新密码为 8 至 128 位，首尾不能有空格。</p>
    <form id="password">${inputPassword('current',user.changeRequired?'临时密码':'当前密码')}
      <div class="teamPair">${inputPassword('next','新密码')}${inputPassword('confirm','确认新密码')}</div>
      <button class="primary">保存并重新登录</button>
    </form>
  </section>`
}

export function support(data){
  const totals=[['waiting','等待中'],['review','待核对'],['to_refund','待退款']]
  return `<section class="panel helpDesk"><h2>${icon('Headphones')} 订单状态汇总</h2>
    <div>${totals.map(([k,text])=>`<div><small>${text}</small><strong>${data.counts[k]??0}</strong></div>`).join('')}</div>
    <p>仅展示订单数量，不包含用户信息。点击顶部刷新获取最新数据。</p></section>
    <section class="panel helpDesk"><h2>当前前台信息</h2>${[['announcement','公告'],['notice','购买说明'],['contact','联系方式']].map(([k,text])=>
      `<h3>${text}</h3><p>${esc(data[k]||'暂无内容')}</p>`).join('')}</section>`
}

const chooseRole=current=>`<fieldset class="teamRoles"><legend>角色与权限</legend>${delegated.map(([k,[title,detail]])=>
  `<label><input type="radio" name="role" value="${k}" required ${current===k?'checked':''}><span><strong>${title}</strong><small>${detail}</small></span></label>`).join('')}</fieldset>`
const choice=(operation,label,extra='')=>`<button class="outline" type="button" data-op="${operation}" ${extra}>${label}</button>`
export function members(data){
  const rows=data.members,enabled=rows.filter(r=>r.enabled).length
  return `<div class="teamGrid">
    <section class="panel teamList">
      <div class="row"><h2>成员账号</h2>${choice('create','新增账号')}</div>
      <p>共 ${rows.length} 人 · 启用 ${enabled} 人 · 停用 ${rows.length-enabled} 人</p>
      <div class="teamOwner">${icon('ShieldCheck',20)}<div><strong>admin</strong><small>主管理员 · 保留账号</small></div></div>
      ${rows.map(m=>`<button type="button" class="teamRow" data-member="${m.id}">
        <span><strong>${esc(m.name)}</strong><small>${roleName(m.role)} · ${m.active} 个有效会话</small></span>
        <span class="tag ${!m.enabled?'closed':m.reset?'waiting':'done'}">${!m.enabled?'已停用':m.reset?'待改密':'已启用'}</span>${icon('ChevronRight',15)}</button>`).join('')||'<p class="teamEmpty">尚未添加成员，主管理员可在此分配独立账号。</p>'}
    </section>
    <section class="panel teamDetail" id="memberArea" tabindex="-1"></section>
  </div>`
}

export function bindMembers(data,post,refresh,onAuthError){
  const grid=document.querySelector('.teamGrid'),area=grid.querySelector('#memberArea')
  let selected=null,busy=false
  function show(m,scroll=true){
    selected=m
    for(const b of grid.querySelectorAll('[data-member]'))b.setAttribute('aria-pressed',String(Number(b.dataset.member)===m?.id))
    area.innerHTML=m?`<div class="row"><h2>${esc(m.name)} · ${roleName(m.role)}</h2><small>版本 ${m.revision}</small></div>
      <p>创建于 ${time(m.created)} · 最近登录 ${m.last_login?time(m.last_login):'暂无'}</p>
      <form data-operation="role">${chooseRole(m.role)}
        <p>保存角色后，该账号的全部会话都会退出。</p><button class="primary" disabled>保存角色</button></form>
      <div class="teamActions"><h3>账号与会话</h3><div class="tools">
        ${choice('reset','重置密码')}${choice('revoke','退出全部会话',m.active?'':'disabled')}
        ${choice(m.enabled?'disable':'enable',m.enabled?'停用账号':'启用账号')}</div><div id="memberAction"></div></div>`:
      `<h2>新增成员</h2><p>每人使用独立账号。操作记录将关联登录名，创建后不可更改。</p>
      <form data-operation="create">
        <div class="teamPair"><label>登录名<input name="name" required autocomplete="off" minlength="3" maxlength="32" placeholder="例如 lin_ops"></label>
        ${inputPassword('temporary','临时密码',true)}</div><small>登录名以英文字母开头，允许字母、数字、短横线和下划线，长度 3 至 32 位。</small>
        ${chooseRole('viewer')}
        <p>首次登录必须更换临时密码。请通过安全渠道交付账号，系统不会再次展示密码。</p>
        <button class="primary">创建账号</button>
      </form>`
    area.insertAdjacentHTML('beforeend','<p class="teamError" role="alert"></p>')
    if(scroll&&window.matchMedia('(max-width: 1050px)').matches)area.focus()
  }
  grid.onchange=ev=>{
    if(selected&&ev.target.name==='role')area.querySelector('[data-operation=role] button').disabled=ev.target.value===selected.role
  }
  grid.onclick=ev=>{
    if(busy)return
    const b=ev.target.closest('button[type=button]')
    if(!b)return
    if(b.dataset.member)return show(data.members.find(m=>m.id===Number(b.dataset.member)))
    const op=b.dataset.op
    if(op==='create')return show(null)
    const messages={reset:'原密码将立即失效，所有会话退出，下次登录需重新改密。',disable:'账号将无法登录，当前会话会立即退出。',enable:'账号恢复登录权限，原会话保持失效。',revoke:'该账号在所有设备上退出，密码保持不变。'}
    if(!Object.hasOwn(messages,op))return
    area.querySelector('#memberAction').innerHTML=`<form data-operation="${op}"><p>${esc(selected.name)} · ${messages[op]}</p>
      ${op==='reset'?inputPassword('temporary','新临时密码',true):''}
      <div class="tools"><button class="primary">确认${esc(b.textContent)}</button><button type="button" class="link" data-op="cancel">取消</button></div></form>`
    const action=area.querySelector('#memberAction')
    action.querySelector('[data-op=cancel]').onclick=()=>action.replaceChildren()
    action.querySelector('input,button').focus()
  }
  grid.onsubmit=async ev=>{
    ev.preventDefault();ev.stopPropagation()
    if(busy)return
    const form=ev.target,operation=form.dataset.operation
    const payload={operation,id:selected?.id,revision:selected?.revision,...Object.fromEntries(new FormData(form))}
    busy=grid.inert=true
    try{
      await post('member',payload)
      form.reset()
      notify(operation==='create'?'账号已创建，首次登录需改密':'账号设置已生效')
      if(grid.isConnected)await refresh(payload.name?.trim().toLowerCase()||selected.name)
    }catch(error){
      if(error.status===401)onAuthError(error)
      else area.querySelector('.teamError').textContent=error.message
    }finally{busy=grid.inert=false}
  }
  show(null,false)
}

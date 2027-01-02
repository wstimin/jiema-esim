import {esc,time,notify} from './common.js'
import {mountSky} from './sky.js'

const fields={
  brand:'站点名称',title:'浏览器标题前缀',footer:'页脚补充信息',contact:'联系方式',buy_url:'购买链接',notice:'购买说明',
  api_doc:'API 文档页',announcement:'公告正文',announce:'显示公告',theme:'主题色',particles:'3D 粒子',mobileParticles:'移动端粒子',loadPanel:'公开资源概览'
}
const tones={mint:'薄荷绿',pine:'松石绿',ocean:'海湾蓝'}
const display=(k,v)=>typeof v==='boolean'?(v?'开启':'关闭'):k==='theme'?tones[v]:v||'未填写'
const changes=(a,b)=>Object.keys(fields).filter(k=>a[k]!==b[k])

export function siteForm({values:v,history,revision}){
  const input=(k,max,placeholder='',rows=0)=>`<label>${fields[k]}${rows
    ?`<textarea rows="${rows}" name="${k}" maxlength="${max}" placeholder="${placeholder}">${esc(v[k])}</textarea>`
    :`<input name="${k}" maxlength="${max}" placeholder="${placeholder}" value="${esc(v[k])}" ${k==='brand'?'required':''} ${k==='buy_url'?'type="url"':''}>`}</label>`
  const toggle=(k,description)=>`<label class="siteToggle"><span>${fields[k]}<small>${description}</small></span><input name="${k}" type="checkbox" role="switch" ${v[k]?'checked':''}></label>`
  const part=(n,title,content)=>`<section class="sitePart"><h3><span>${n}</span>${title}</h3>${content}</section>`
  return `<form id="siteForm" class="panel">
    <div class="siteTop"><div><h2>前台展示</h2><p>保存后刷新前台即可查看，无需重启。已有订单与汇率保持不变。</p></div>
      <div><strong>已生效 · V${revision}</strong><small>${time(history[0].saved)}</small></div></div>
    <div class="siteGrid">
      <div class="siteControls">
        ${part('01','品牌与页面',`<div class="sitePair">${input('brand',16)}${input('title',48,'默认使用站点名称')}</div>
          ${input('footer',100,'显示在原有使用声明下方')}
          <fieldset><legend>主题色</legend><div class="toneList">${Object.entries(tones).map(([key,label])=>
            `<label data-tone="${key}"><input type="radio" name="theme" value="${key}" ${v.theme===key?'checked':''}>${label}</label>`).join('')}</div></fieldset>
          ${toggle('particles','前台标题区，系统要求减少动态时停止动画')}${toggle('mobileParticles','屏幕宽度不超过 700 像素时适用')}`)}
        ${part('02','公告与入口',`${toggle('announce','所有前台页面均可看到，关闭后保留草稿')}${input('announcement',240,'例如每周维护时间、客服在线时间',3)}
          ${toggle('api_doc','控制文档页和首页入口，不影响接口授权')}
          ${toggle('loadPanel','向访客展示全站汇总数量，不含订单明细')}`)}
        ${part('03','联系与购买',`${input('contact',300,'显示在首页的联系商家区域',2)}
          ${input('buy_url',500,'https://example.com/buy，留空隐藏购买按钮')}
          ${input('notice',300,'只显示在服务价格中，与全站公告分开',3)}`)}
      </div>
      <div><section class="sitePreview">
        <div class="row"><strong>前台预览</strong><small id="previewState"></small></div>
        <div class="siteMini">
          <div class="miniTab"><img src="/logo.svg" width="15" alt=""><span data-preview="title"></span></div>
          <div class="miniHero"><div><img src="/logo.svg" width="36" alt=""><strong data-preview="brand"></strong></div></div>
          <p data-preview="announcement"></p><small data-preview="links"></small>
          <small data-preview="footer"></small>
        </div>
        <h3>修改对照</h3><p id="changeHint"></p><ul id="siteDiff"></ul>
        <div class="tools"><button type="button" class="link" id="resetSite">撤销编辑</button><button type="button" class="link" id="defaultSite">载入默认值</button></div>
      </section></div>
    </div>
    <div class="siteSave"><span role="status" id="saveInfo"></span><button class="primary" disabled>保存并应用</button></div>
  </form>`
}

// Version history is rendered separately so it can stay at the bottom of the settings page.
export function siteHistory(history){
  return `<section class="panel" id="siteHistory"><h2>站点版本记录</h2><p>保留最近 30 版。载入后先核对变更，保存才会发布。</p>
    ${history.map((h,i)=>`<div class="versionRow"><strong>V${h.id}</strong><div>${h.source==='baseline'?'初始设置':h.source==='legacy'?'旧版设置同步':'管理员保存'}
      <small>${time(h.saved)} · ${history[i+1]?changes(h.values,history[i+1].values).map(k=>fields[k]).join('、'):'最早保留的版本'}</small></div>
      ${i?`<button type="button" class="link" data-version="${h.id}">载入对照</button>`:'<b>当前生效</b>'}</div>`).join('')}
  </section>`
}

export function bindSite(config,post,done,fail){
  const f=document.querySelector('#siteForm'),el=k=>f.elements.namedItem(k)
  const button=f.querySelector('.primary'),info=f.querySelector('#saveInfo'),preview=f.querySelector('.siteMini')
  const read=()=>Object.fromEntries(Object.keys(fields).map(k=>[k,typeof config.values[k]==='boolean'?el(k).checked:el(k).value.trim()]))
  let stop=()=>{},skyMode,dirty=false,saving=false
  const setText=(k,s)=>{const box=f.querySelector('[data-preview="'+k+'"]');box.textContent=s;box.hidden=!s}
  function paint(){
    const v=read(),delta=changes(config.values,v)
    dirty=delta.length>0
    el('announcement').required=v.announce
    el('mobileParticles').disabled=!v.particles
    preview.dataset.tone=v.theme
    setText('brand',v.brand||'站点名称')
    setText('title',(v.title||v.brand)+' · 首页')
    setText('announcement',v.announce?v.announcement:'')
    setText('links',[v.api_doc&&'API 文档',v.loadPanel&&'全局资源',v.buy_url&&'购买 CDK'].filter(Boolean).join('　·　'))
    setText('footer',v.footer)
    const mode=[v.particles,v.mobileParticles,v.theme].join('-')
    if(skyMode!==mode){stop();stop=mountSky(f.querySelector('.miniHero'),v);skyMode=mode}
    f.querySelector('#previewState').textContent=dirty?'未发布草稿':'当前生效'
    f.querySelector('#changeHint').textContent=dirty?'当前值 → 草稿值':'当前内容与已发布版本一致。'
    f.querySelector('#siteDiff').innerHTML=delta.map(k=>`<li><strong>${fields[k]}</strong><div>${esc(display(k,config.values[k]))} → <b>${esc(display(k,v[k]))}</b></div></li>`).join('')
    info.textContent=dirty?delta.length+' 项未保存':'已同步 · V'+config.revision
    button.disabled=!dirty||saving
  }
  function load(values){
    if(saving)return
    if(dirty&&!confirm('用所选版本替换未保存的编辑？'))return
    for(const [k,v] of Object.entries(values)){
      if(typeof v==='boolean')el(k).checked=v
      else el(k).value=v
    }
    paint()
    f.scrollIntoView({block:'start'})
  }
  f.oninput=paint
  f.querySelector('#resetSite').onclick=()=>load(config.values)
  f.querySelector('#defaultSite').onclick=()=>load(config.defaults)
  for(const row of document.querySelectorAll('[data-version]'))row.onclick=()=>load(config.history.find(h=>h.id===Number(row.dataset.version)).values)
  f.onsubmit=async ev=>{
    ev.preventDefault();ev.stopPropagation()
    if(saving||!dirty)return
    const values=read()
    button.disabled=saving=true
    f.querySelector('.siteGrid').inert=true
    info.textContent='正在保存并核对…'
    try{
      const result=await post('saveSite',{revision:config.revision,values})
      if(changes(result.values,values).length)throw Error('生效值已变化，请刷新核对')
      dirty=false
      if(f.isConnected){done(result);notify('已应用站点设置 · V'+result.revision)}
    }catch(err){
      info.textContent=err.message
      if(err.status===401)fail(err)
    }finally{
      f.querySelector('.siteGrid').inert=false
      saving=false;button.disabled=!dirty
    }
  }
  paint()
  return {dirty:()=>dirty,canLeave:()=>!saving&&(!dirty||confirm('放弃尚未保存的站点设置？')),stop:()=>stop()}
}

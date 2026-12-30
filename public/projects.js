import {$,esc as e,icon,notify} from './common.js'

import {localPages} from './pager.js'
const codeOf=x=>x.pid+':'+x.local
const projectIcon=(name,src)=>src?`<img class="symbol" alt="" src="${e(src)}">`:`<i class="symbol">${e(Array.from(name.trim())[0]||'项')}</i>`
const picture=x=>x?.hasIcon?'/project-icon/'+x.id:''
const sourceOptions=(sources,option)=>option('','全部供应商')+sources.map(x=>option(x.id,x.name)).join('')
const asLink=x=>({pid:x.pid,local:x.local,active:true,name:x.name,listed:1,available:x.enabled})
const empty='<p class="nothing">没有匹配的上游服务，试试其他名称或代码。</p>'

async function png(file){
  if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024)throw Error('请选择 5 MB 以内的 PNG、JPG 或 WebP 图片')
  const image=await createImageBitmap(file)
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=64
  const scale=64/Math.max(image.width,image.height),w=scale*image.width,h=scale*image.height
  canvas.getContext('2d').drawImage(image,(64-w)/2,(64-h)/2,w,h)
  image.close()
  return canvas.toDataURL('image/png')
}

export function workbench({sources,units,library,pager,option,post,btn,mainButton,toolbar,block,table,directoryList,pagination,openSheet,picker,initPicker}){
  const projects=units.filter(x=>x.kind==='services')
  const byId=id=>projects.find(p=>p.id===+id)
  const names=new Map(sources.map(x=>[x.id,x.name]))
  const bySource=x=>e(names.get(x.pid))
  const active=x=>x.links.filter(l=>l.listed&&l.active&&l.available)
  const badge=(on,warning=false)=>`<span class="tag ${warning?'review':on?'done':'closed'}">${warning?'通道不可用':on?'已上架':'未上架'}</span>`
  function storefront(){
    const online=projects.filter(x=>x.enabled)
    const warning=online.filter(x=>!active(x).length).length
    const head=`<div class="row store-head"><div class="tally"><strong>${online.length}</strong> 已上架<span></span>${projects.length-online.length} 未上架${warning?' · '+warning+' 个缺少通道':''}</div>
      <div class="tools"><a class="outline" href="#library">${icon('Layers3',16)}上游项目库</a>${mainButton('newProject','新增项目')}</div></div>`
    const list=directoryList(projects,p=>[p.name,p.category,p.code,...p.links.map(l=>[l.local,l.name,names.get(l.pid)].join(' '))].join(' '),
      '前台项目|供应商|国家范围|上架状态|操作',p=>{
        const links=active(p),n=new Set(links.map(x=>x.pid)).size
        return [`<div class="identity">${projectIcon(p.name,picture(p))}<div><strong>${e(p.name)}</strong><small>${e(p.category||'未分类')}</small></div></div>`,
        `<strong>${n} 家可用</strong><small>${[...new Set(p.links.map(bySource))].slice(0,2).join('、')||'未关联'}${p.links.length>2?'…':''}</small>`,
        p.regions.length?p.regions.length+' 个国家或地区':'全部已启用',badge(p.enabled,p.enabled&&!n),
        btn('editProject',p.id,'编辑')+(p.enabled?btn('quotes',p.id,'报价'):'')+btn('publish',p.id,p.enabled?'下架':'上架')]
      },'还没有前台项目。点击「新增项目」选择上游服务，保存并上架后用户才能看到。')
    return head+block(toolbar('项目、分类、供应商或代码','',{on:'已上架',off:'未上架'})+list)
  }
  function upstream(){
    const rows=library.rows.map((x,i)=>[
      '<strong>'+e(x.name)+'</strong><small>'+e(x.local)+'</small>',bySource(x)+(x.enabled?'':'<small>供应商已停用</small>'),
      x.project?e(x.attached):'—',x.project?'<span class="tag '+(x.active?'done':'closed')+'">'+(x.active?'已关联':'关联暂停')+'</span>':'<span class="tag closed">未关联</span>',
      btn('rawQuote',i,'报价')+(x.project?btn('editProject',x.project,'管理关联'):btn('attach',i,'关联项目'))])
    return `<div class="row store-head"><p>同步仅更新此处的服务目录，前台只展示手动上架的项目。</p><div class="tools"><a class="link" href="#projects">前台项目 ${icon('ArrowRight',16)}</a>${btn('syncAll',0,'同步全部目录')}</div></div>`+
      block(toolbar('搜索上游名称或服务代码','',{on:'已关联',off:'未关联'}).replace('<select aria-label="筛选状态"',`<select aria-label="供应商" name="pid">${sourceOptions(sources,option)}</select><select aria-label="筛选状态"`)+
      table('上游服务 / 代码|供应商|前台项目|关联状态|操作',rows,'没有匹配的上游服务，请检查筛选条件或先同步供应商。')+pagination(library.total))
  }
  function attach(i){
    const x=library.rows[i]
    if(!projects.length)return editor(null,asLink(x))
    openSheet('关联前台项目',`<div class="identity picked">${icon('Cable')}<div><strong>${e(x.name)}</strong><small>${bySource(x)} · ${e(x.local)}</small></div></div>
      <label>查找已有项目<input type="search" id="target" placeholder="输入前台名称或分类"></label><div id="targets"></div>
      <button class="outline wide" type="button" id="fromLibrary">${icon('Plus')}新建前台项目</button>`)
    const query=$('#target'),list=$('#targets')
    query.oninput=()=>{
      list.innerHTML=projects.filter(p=>(p.name+' '+p.category).toLowerCase().includes(query.value.toLowerCase().trim())).map(p=>`<button type="button" data-pick="${p.id}">${projectIcon(p.name,picture(p))}<span>${e(p.name)}</span>${icon('ChevronRight',16)}</button>`).join('')||'<p>未找到项目，可直接新建。</p>'
      localPages(list,':scope > button',{small:true,reset:true})
    }
    query.oninput()
    list.onclick=ev=>{const b=ev.target.closest('[data-pick]');if(b)editor(b.dataset.pick,asLink(x))}
    $('#fromLibrary').onclick=()=>editor(null,asLink(x))
    query.focus()
  }
  function editor(id,extra){
    const project=byId(id),links=(project?.links||[]).map(x=>({...x,active:!!x.active}))
    if(extra)links.push(extra)
    const title=project?'编辑前台项目':'新增前台项目'
    const value=project?.name||extra?.name||''
    openSheet(title,`<form id="project">
      <div class="preview">
        <button type="button" id="pickIcon" aria-label="上传项目图标"></button>
        <input type="file" hidden id="picture" accept="image/png,image/webp,image/jpeg">
        <div><strong id="example"></strong><small id="caption"></small></div>
        <div class="tools"><button class="link" type="button" id="replaceIcon">上传图标</button><button class="link" type="button" id="clearIcon">移除</button></div>
      </div>
      <div class="fields"><label>前台名称<input name="name" required maxlength="100" value="${e(value)}" placeholder="用户看到的名称"></label>
      <label>项目分类<input name="category" maxlength="32" list="categories" value="${e(project?.category)}" placeholder="可选，如 AI 服务"></label></div>
      <datalist id="categories">${[...new Set(projects.map(x=>x.category).filter(Boolean))].map(c=>option(c,c)).join('')}</datalist>
      <section class="mapping"><div class="row"><h3>关联上游服务 <small id="numLinks"></small></h3>
        <button type="button" class="link" id="addLink" aria-expanded="false">${icon('Plus',16)}添加关联</button></div>
        <div id="bindings"></div>
        <div id="finder" hidden>
          <div class="findLine"><select aria-label="筛选供应商" id="providerFilter">${sourceOptions(sources,option)}</select>
          <input type="search" id="findService" aria-label="搜索上游服务" placeholder="搜索服务名称或代码" autocomplete="off"></div>
          <div id="results"></div>
          <div class="row resultNav"><small id="hits"></small><div class="tools"><button type="button" class="link" id="backResults">上一页</button><button type="button" class="link" id="moreResults">下一页</button></div></div>
        </div>
      </section>
      <details id="scopePanel"><summary>国家与地区 <span id="scopeCount"></span></summary>
        ${picker('countries','允许的国家或地区')}<div id="bands" hidden></div><p>留空允许全部已启用地区。实际可选范围还受卡片、库存和采购上限约束。选中国家后可单独设置该国的接码价下限到上限（美元，留空不限）。</p></details>
      <div class="row publishLine"><div><strong>前台上架</strong><p>关闭后暂停新领取，已取号订单不受影响。</p></div>
        <label class="projectSwitch"><input type="checkbox" name="enabled" role="switch" aria-label="前台上架" ${project&&!project.enabled?'':'checked'}><span></span></label></div>
      <div class="sheetActions"><small id="routeHint" role="status"></small><button class="primary" type="submit"></button></div>
    </form>`)
    const f=$('#project'),{name,category,enabled}=f.elements
    const regions=initPicker(f.querySelector('.pick'),project?.regions||[])
    const bands=JSON.parse(JSON.stringify(project?.bands||{}))
    const bandBox=$('#bands')
    const countryName=code=>units.find(x=>x.kind==='countries'&&x.code===code)?.name||code
    function renderBands(){
      const list=[...regions]
      bandBox.hidden=!list.length
      bandBox.innerHTML=list.length?'<h3>按国家设置接码价区间（美元）</h3>'+list.map(code=>{
        const b=bands[code]||{}
        return '<div class="bandRow" data-code="'+e(code)+'"><span>'+e(countryName(code))+'</span><label>下限<input type="number" min="0" step="0.000001" data-band="min" value="'+(b.min??'')+'" placeholder="不限"></label><label>上限<input type="number" min="0" step="0.000001" data-band="max" value="'+(b.max??'')+'" placeholder="不限"></label></div>'
      }).join(''):''
    }
    bandBox.oninput=ev=>{
      const row=ev.target.closest('.bandRow')
      if(!row||!ev.target.dataset.band)return
      const code=row.dataset.code,b=bands[code]||(bands[code]={})
      const v=ev.target.value.trim()
      b[ev.target.dataset.band]=v===''?'':Number(v)
    }
    renderBands()
    const photo=$('#picture'),apply=f.querySelector('.primary'),finder=$('#finder')
    const input=$('#findService'),select=$('#providerFilter'),results=$('#results')
    let changed=!!extra,src=picture(project),upload,query='',page=1,request=0,data,timer,reading=false
    f.dirty=()=>changed
    const refreshPreview=()=>{
      $('#pickIcon').innerHTML=projectIcon(name.value,src)
      $('#example').textContent=name.value.trim()||'项目前台预览'
      $('#caption').textContent=category.value.trim()||'点击左侧图标可更换图片'
      $('#clearIcon').hidden=!src
      $('#replaceIcon').textContent=src?'更换图标':'上传图标'
    }
    function changedState(){
      changed=true
      $('#error').hidden=true
    }
    name.oninput=category.oninput=refreshPreview
    f.oninput=ev=>{if(!finder.contains(ev.target)&&ev.target.type!=='search')changedState()}
    f.onkeydown=ev=>{if(ev.key==='Enter'&&ev.target.type==='search')ev.preventDefault()}
    refreshPreview()
    $('#pickIcon').onclick=$('#replaceIcon').onclick=()=>photo.click()
    $('#clearIcon').onclick=()=>{src=upload='';changedState();refreshPreview()}
    photo.onchange=async()=>{
      if(!photo.files.length)return
      reading=apply.disabled=true
      try{
        const result=await png(photo.files[0])
        if(!f.isConnected)return
        src=result;upload=result.split(',')[1];changedState();refreshPreview()
      }catch(err){
        if(f.isConnected){$('#error').textContent=err.message;$('#error').hidden=false;$('#error').scrollIntoView({block:'nearest'})}
      }finally{photo.value='';reading=apply.disabled=false}
    }
    function showScope(){
      $('#scopeCount').textContent=regions.size?'已选 '+regions.size+' 个':'全部已启用'
    }
    f.querySelector('.pick').addEventListener('selection',()=>{changedState();showScope();renderBands()})
    showScope()
    function update(){
      const count=new Set(links.filter(x=>x.active&&x.listed&&x.available).map(x=>x.pid)).size
      $('#numLinks').textContent=links.length?'('+links.length+')':''
      $('#bindings').innerHTML=links.map((x,i)=>`<div class="binding">
        <div><strong>${bySource(x)}</strong><small>${e(x.name)} · ${e(x.local)}${!x.listed?' · 上游已移除':!x.available?' · 供应商已停用':''}</small></div>
        <label class="tick"><input type="checkbox" data-enable="${i}" ${x.active?'checked':''}>启用</label>
        <button type="button" class="remove" data-drop="${i}" aria-label="移除 ${bySource(x)} 的 ${e(x.local)}">${icon('Trash2',16)}</button></div>`).join('')||'<p>从下方选择一家或多家供应商的对应服务。</p>'
      localPages($('#bindings'),':scope > .binding',{small:true})
      $('#routeHint').textContent=count?count+' 家供应商可用':'暂无可用通道'
      apply.textContent=enabled.checked?(project?.enabled?'保存更改':'保存并上架'):(project?.enabled?'保存并下架':'保存草稿')
      renderResults()
    }
    enabled.onchange=update
    $('#bindings').onchange=ev=>{links[+ev.target.dataset.enable].active=ev.target.checked;changedState();update()}
    $('#bindings').onclick=ev=>{
      const b=ev.target.closest('[data-drop]')
      if(!b)return
      links.splice(+b.dataset.drop,1);changedState();update()
      if(!links.length&&finder.hidden)toggle()
    }
    function renderResults(){
      if(!data)return
      results.innerHTML=data.rows.map((x,i)=>{
        const selected=links.some(l=>codeOf(l)===codeOf(x))
        return `<button type="button" data-link="${i}" aria-pressed="${selected}"><span>${e(x.name)} <small>${e(x.local)}</small><small>${bySource(x)}${x.enabled?'':' · 已停用'}</small></span>${icon(selected?'CircleCheck':'Plus',18)}</button>`
      }).join('')||empty
      $('#hits').textContent=data.total+' 项 · '+page+' / '+Math.max(1,Math.ceil(data.total/10))
      $('#backResults').disabled=page===1
      $('#moreResults').disabled=page*10>=data.total
    }
    results.onclick=ev=>{
      const b=ev.target.closest('[data-link]')
      if(!b||!data)return
      const x=data.rows[+b.dataset.link],i=links.findIndex(l=>codeOf(l)===codeOf(x))
      if(i>=0)links.splice(i,1)
      else links.push(asLink(x))
      changedState();update()
    }
    function search(delay=0){
      clearTimeout(timer)
      const token=++request
      data=null
      results.textContent='正在查找上游服务…'
      $('#backResults').disabled=$('#moreResults').disabled=true
      timer=setTimeout(async()=>{
        try{
          const res=await post('library',{pick:project?.id||-1,pid:select.value,q:query,page,size:10})
          if(!f.isConnected||request!==token)return
          data=res;renderResults()
        }catch(err){if(f.isConnected&&request===token)results.textContent=err.message}
      },delay)
    }
    input.oninput=()=>{page=1;query=input.value;search(220)}
    select.onchange=()=>{page=1;search()}
    $('#backResults').onclick=()=>{page--;search()}
    $('#moreResults').onclick=()=>{page++;search()}
    function toggle(){
      finder.hidden=!finder.hidden
      $('#addLink').setAttribute('aria-expanded',String(!finder.hidden))
      $('#addLink').innerHTML=finder.hidden?icon('Plus',16)+'添加关联':'收起选择'
      if(!finder.hidden){search();if(name.value)input.focus()}
    }
    $('#addLink').onclick=toggle
    update()
    if(!links.length)toggle()
    if(!project&&!extra)name.focus()
    f.payload=()=>{
      if(reading)throw Error('请等待图标处理完成')
      if(enabled.checked&&!links.some(x=>x.active&&x.listed)){
        if(finder.hidden)toggle()
        throw Error('请至少启用一条有效关联，或关闭上架保存草稿')
      }
      return {id:project?.id,version:project?.version,name:name.value,category:category.value,enabled:enabled.checked,
        icon:upload,regions:[...regions],bands:Object.fromEntries([...regions].map(code=>{const b=bands[code]||{};const min=b.min===''||b.min==null?0:Number(b.min),max=b.max===''||b.max==null?0:Number(b.max);return [code,{min:Number.isFinite(min)?min:0,max:Number.isFinite(max)?max:0}]}).filter(([,b])=>b.min>0||b.max>0)),links:links.map(({pid,local,active})=>({pid,local,active}))}
    }
  }
  async function publish(id){
    const p=byId(id)
    if(p.enabled&&!confirm('下架「'+p.name+'」？所有卡片将暂停该项目的新领取，进行中的订单仍可完成。'))return false
    await post('publish',{id:p.id,version:p.version})
    notify(p.enabled?'已下架':'已上架')
    return true
  }
  return {storefront,upstream,attach,rawItem:i=>library.rows[i],editProject:editor,newProject:()=>editor(),publish}
}

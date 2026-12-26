// A single navigation control for remote collections and independent local lists.
export function pageBar(root,total,state,change,{main=false,small=false}={}){
  const {number:n,size}=state,last=Math.max(1,Math.ceil(total/size))
  const sizes=small?[5,10,20,50,100]:[10,20,50,100]
  const step=(value,title,disabled)=>`<button type="button" class="outline" data-goto="${value}" ${main?'data-action="'+(value<n?'prev':'next')+'"':''} ${disabled?'disabled':''}>${title}</button>`
  const first=Math.max(1,Math.min(n-2,last-4))
  const numbers=Array.from({length:Math.min(last,5)},(_,i)=>first+i)
  root.innerHTML=`<small>共 ${total} 条</small><select ${main?'id="size"':''} aria-label="每页条数">${sizes.map(s=>`<option value="${s}" ${s===size?'selected':''}>${s} 条 / 页</option>`).join('')}</select>
    <div class="tools">${step(n-1,'上一页',n<=1)}
      ${last>1&&!small?`<div class="numbers">${numbers.map(p=>`<button type="button" data-goto="${p}" ${p===n?'aria-current="page"':''}>${p}</button>`).join('')}</div>`:''}
      <span class="pagePosition" aria-live="polite">${n} / ${last}</span>${step(n+1,'下一页',n>=last)}</div>
    ${last>1?`<div class="jump"><input type="text" inputmode="numeric" aria-label="跳转页码" maxlength="8" placeholder="页码"><button class="link" type="button" data-jump>跳转</button></div>`:''}`
  function go(number,size=state.size){
    if(!Number.isInteger(number)||number<1||number>last)return
    if(size===state.size&&number===state.number)return
    Object.assign(state,{size,number})
    change()
  }
  const input=root.querySelector('input')
  function jump(){
    if(!/^\d+$/.test(input.value)||+input.value<1||+input.value>last){
      input.value=String(n);input.focus();input.select();return
    }
    go(+input.value)
  }
  root.onkeydown=ev=>{if(ev.target===input&&ev.key==='Enter'){ev.preventDefault();ev.stopPropagation();jump()}}
  root.onclick=ev=>{
    ev.stopPropagation()
    const b=ev.target.closest('button')
    if(!b)return
    if(b.hasAttribute('data-jump'))jump()
    else go(+b.dataset.goto)
  }
  root.onchange=ev=>{ev.stopPropagation();if(ev.target.tagName==='SELECT')go(1,+ev.target.value)}
}

const states=new WeakMap()
export function localPages(container,selector,{small=false,reset=false,always=false,remember}={}){
  if(!container)return
  const items=Array.from(container.querySelectorAll(selector))
  const previous=states.get(container)
  previous?.bar.remove()
  const state=remember||previous?.state||{size:small?5:20,number:1}
  if(reset)state.number=1
  const bar=document.createElement('div')
  bar.className='pager row localPager'+(small?' reduced':'')
  states.set(container,{bar,state})
  if(!always&&items.length<=(small?5:10)){
    for(const item of items)item.hidden=false
    return
  }
  container.after(bar)
  function draw(){
    state.number=Math.min(state.number,Math.max(1,Math.ceil(items.length/state.size)))
    const start=(state.number-1)*state.size
    items.forEach((item,i)=>{item.hidden=i<start||i>=start+state.size})
    pageBar(bar,items.length,state,()=>{
      draw()
      container.scrollTop=0
      if(container.getBoundingClientRect().top<0)container.scrollIntoView({block:'start'})
    },{small})
  }
  draw()
}

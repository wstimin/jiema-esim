// Perspective ribbon. A small host, including the settings preview, gets the mobile budget.
export function skyBudget(width,height,dpr,compact=false){
  const small=compact||width<360
  const ratio=Math.min(small?1.5:2,Math.max(1,dpr||1),
    Math.sqrt((small?100000:480000)/(width*height)))
  return {
    width:Math.max(1,Math.floor(width*ratio)),
    height:Math.max(1,Math.floor(height*ratio)),
    columns:Math.max(12,Math.min(small?32:72,Math.ceil(width/7))),
    rows:small?6:11,
    fps:small?15:24
  }
}

// Each row follows the same curve in space. Rotate its cross-section along the wave,
// then project it with a depth-dependent scale, including the radius of each point.
function ribbon(ctx,w,h,grid,phase,color){
  const {columns,rows}=grid
  const size=Math.min(1.85,Math.max(1.42,w/310))
  ctx.clearRect(0,0,w,h)
  ctx.fillStyle=color
  for(let j=0;j<rows;j++){
    const v=j/(rows-1)-.5
    ctx.globalAlpha=.28+.5*(v+.5)
    ctx.beginPath()
    for(let i=0;i<=columns;i++){
      const u=i/columns,t=u*6.6+phase
      const angle=t*.86+phase*.18
      const depth=.46+v*.68*Math.cos(angle)+.11*Math.sin(t)
      const k=1/(1+.6*depth)
      const lift=.24*Math.sin(t)+.068*Math.sin(t*1.82-phase*.67)+v*.39*Math.sin(angle)
      const x=w*(.5+(u-.5)*k*1.08),y=h*(.51+lift*k)
      const radius=size*k*(.55+.45*u)
      ctx.moveTo(x+radius,y)
      ctx.arc(x,y,radius,0,Math.PI*2)
    }
    ctx.fill()
  }
}

export function mountSky(host,site){
  const noop=()=>{}
  if(!host||!site.particles||!window.ResizeObserver||!window.matchMedia)return noop
  const small=matchMedia('(max-width:700px)')
  const reduced=matchMedia('(prefers-reduced-motion:reduce)')
  const contrast=matchMedia('(forced-colors:active)')
  const connection=navigator.connection
  const color=({pine:'#09675d',mint:'#0c977c',ocean:'#296ca8'})[site.theme]||'#0c977c'
  const canvas=document.createElement('canvas')
  canvas.className='sky'
  canvas.setAttribute('aria-hidden','true')
  let ctx,frame,timer,grid,w,h,last=0,phase=0,visible=!window.IntersectionObserver
  let disposed=false,suspended=false
  host.append(canvas)

  function cancel(){
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    last=0
  }
  function draw(time){
    if(disposed||suspended||document.hidden||!visible||canvas.hidden)return
    if(last)phase+=Math.min(100,time-last)*.00038
    last=time
    ribbon(ctx,w,h,grid,phase,color)
    // Schedule only one wakeup. Avoid polling the display at 60/120 Hz.
    timer=setTimeout(()=>{frame=requestAnimationFrame(draw)},Math.ceil(1000/grid.fps))
  }
  function sync(){
    cancel()
    if(disposed)return
    canvas.hidden=reduced.matches||contrast.matches||!!connection?.saveData||
      (small.matches&&!site.mobileParticles)
    if(canvas.hidden||suspended||document.hidden||!visible)return
    w=canvas.clientWidth;h=canvas.clientHeight
    if(!w||!h)return
    try{ctx??=canvas.getContext('2d')}catch{dispose();return}
    if(!ctx){dispose();return}
    grid=skyBudget(w,h,window.devicePixelRatio,small.matches)
    if(canvas.width!==grid.width||canvas.height!==grid.height){
      canvas.width=grid.width
      canvas.height=grid.height
    }
    ctx.setTransform(grid.width/w,0,0,grid.height/h,0,0)
    if(!window.IntersectionObserver||navigator.hardwareConcurrency<=2){
      ribbon(ctx,w,h,grid,phase,color)
      return
    }
    frame=requestAnimationFrame(draw)
  }
  function page(event){
    suspended=event.type==='pagehide'
    sync()
  }
  const resize=new ResizeObserver(sync)
  const intersection=window.IntersectionObserver&&new IntersectionObserver(entries=>{
    visible=entries[entries.length-1].isIntersecting
    sync()
  })
  const events=[[document,'visibilitychange',sync],[window,'pagehide',page],[window,'pageshow',page],
    [reduced,'change',sync],[small,'change',sync],[contrast,'change',sync]]
  if(connection?.addEventListener)events.push([connection,'change',sync])
  function dispose(){
    if(disposed)return
    disposed=true
    cancel()
    resize.disconnect()
    intersection?.disconnect()
    for(const [node,type,handler] of events)node.removeEventListener(type,handler)
    canvas.remove()
  }
  for(const [node,type,handler] of events)node.addEventListener(type,handler)
  resize.observe(host)
  intersection?.observe(host)
  sync()
  return dispose
}

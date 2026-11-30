window.createAtmosphere=function(root,getState){
const $=s=>root.querySelector(s);let state=getState(),backgroundDirty=true,ink='222,225,240';
const canvas=$('.lp-particles'),ctx=canvas.getContext('2d');
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
let w=0,h=0,frame,lastFrame=0,sceneTime=4800,previousTime=0;
let seed=2837;
function random(){seed=(seed*16807)%2147483647;return(seed-1)/2147483646}
const points=Array.from({length:100},()=>({x:random(),y:random(),r:random()*.85+.35,phase:random()*6.28,speed:.2+random()*.3}));
const meteors=Array.from({length:12},(_,i)=>({x:random(),phase:i*815+random()*800,period:7600+random()*3600,flight:2600+random()*1800,length:60+random()*95}));
const ro=new ResizeObserver(()=>{
  w=root.clientWidth;h=root.clientHeight;
  const scale=Math.min(window.devicePixelRatio||1,1.5);
  canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
  ctx.setTransform(scale,0,0,scale,0,0);backgroundDirty=true;
});ro.observe(root);
function dot(x,y,r,alpha){ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fillStyle='rgba('+ink+','+alpha+')';ctx.fill()}
function dust(t,count=36,alpha=1){
  for(const p of points.slice(0,count)){
    const y=((p.y-t*.000004*p.speed)%1+1)%1;
    dot(p.x*w+Math.sin(t*.0001+p.phase)*9,y*h,p.r,(.1+(.5+.5*Math.sin(t*.0005+p.phase))*.17)*alpha);
  }
}
function entwine(t){
  dust(t,68,1.1);
  const sec=t*.00025;
  for(let band=0;band<2;band++){
    const base=h*(band===0?.16:.73),amp=Math.min(65,w*.12);
    for(let strand=0;strand<3;strand++){
      const offset=strand*Math.PI*2/3;
      const coords=[];
      for(let j=0;j<=100;j++){
        const u=j/100,angle=u*Math.PI*3.5+sec+offset;
        coords.push({x:u*w,y:base+Math.sin(angle)*amp+(u-.5)*h*.13,z:(Math.cos(angle)+1)/2});
      }
      ctx.beginPath();coords.forEach((p,j)=>j?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));
      ctx.lineWidth=.6;ctx.strokeStyle='rgba('+ink+',.12)';ctx.stroke();
      coords.forEach((p,j)=>{if(j%2===0)dot(p.x,p.y,.65+p.z*.85,.12+p.z*.47)});
      for(let bead=0;bead<3;bead++){
        const u=((sec*.07+bead/3+strand*.11)%1+1)%1,angle=u*Math.PI*3.5+sec+offset;
        ctx.shadowBlur=9;ctx.shadowColor='rgba('+ink+',.6)';
        dot(u*w,base+Math.sin(angle)*amp+(u-.5)*h*.13,1.6,.72);ctx.shadowBlur=0;
      }
    }
  }
}
function meteorShower(t){
  dust(t*.3,100,1.5);
  for(const m of meteors){
    const age=(t+m.phase)%m.period;if(age>m.flight)continue;
    const u=age/m.flight,travel=h+220;
    const x=w*(.18+m.x*1.15)-u*travel*.52,y=-100+u*travel;
    const alpha=Math.sin(u*Math.PI)*.82;
    const tx=x+m.length*.52,ty=y-m.length;
    const trail=ctx.createLinearGradient(tx,ty,x,y);
    trail.addColorStop(0,'rgba('+ink+',0)');trail.addColorStop(.75,'rgba('+ink+','+(alpha*.35)+')');trail.addColorStop(1,'rgba('+ink+','+alpha+')');
    ctx.beginPath();ctx.moveTo(tx,ty);ctx.lineTo(x,y);ctx.strokeStyle=trail;ctx.lineWidth=.9;ctx.stroke();
    ctx.shadowBlur=8;ctx.shadowColor='rgba('+ink+',.5)';dot(x,y,1.1,alpha);ctx.shadowBlur=0;
  }
}
function ripples(t){
  dust(t,45,.7);
  const sec=t*.00018;
  for(let band=0;band<2;band++){
    const base=h*(band===0?.13:.76);
    for(let line=0;line<22;line++){
      ctx.beginPath();
      for(let j=0;j<=100;j++){
        const u=j/100;
        const y=base+(line-11)*4+Math.sin(u*6+sec+line*.09)*18+Math.sin(u*2.8-sec)*30+(u-.5)*h*.11;
        j?ctx.lineTo(u*w,y):ctx.moveTo(u*w,y);
      }
      const fade=1-Math.abs(line-10.5)/12;
      ctx.strokeStyle='rgba('+ink+','+(.035+fade*.17)+')';ctx.lineWidth=.65;ctx.stroke();
    }
  }
}
function draw(t){
  state=getState();
  if(!root.isConnected){cancelAnimationFrame(frame);ro.disconnect();return}
  frame=requestAnimationFrame(draw);
  if(t-lastFrame<40)return;
  const dt=previousTime?Math.min(t-previousTime,100):0;previousTime=t;lastFrame=t;
  if(!state.particles||!$('.lp-sleep').hidden||document.hidden||!w)return;
  ink=root.dataset.theme==='light'?'52,58,79':'222,225,240';
  const animated=state.motion&&!reduced;
  if(!animated&&!backgroundDirty)return;
  if(animated)sceneTime+=dt;
  ctx.clearRect(0,0,w,h);
  if(state.background==='entangle')entwine(sceneTime);
  else if(state.background==='meteor')meteorShower(sceneTime);
  else if(state.background==='ripple')ripples(sceneTime);
  else dust(sceneTime);
  backgroundDirty=false;
}
frame=requestAnimationFrame(draw);

return{invalidate(){backgroundDirty=true}};
};

window.createAtmosphere=function(root,getState){
const $=s=>root.querySelector(s);let state=getState(),backgroundDirty=true,ink='222,225,240';
const canvas=$('.lp-particles'),ctx=canvas.getContext('2d');
const motionMedia=matchMedia('(prefers-reduced-motion: reduce)');
let reduced=motionMedia.matches;
let w=0,h=0,frame,timer,suspended=false,sceneTime=4800,previousTime=0;
let seed=2837;
function random(){seed=(seed*16807)%2147483647;return(seed-1)/2147483646}
const points=Array.from({length:100},()=>({x:random(),y:random(),r:random()*.85+.35,phase:random()*6.28,speed:.2+random()*.3}));
const meteors=Array.from({length:6},(_,i)=>({x:random(),phase:i*815+random()*800,period:7600+random()*3600,flight:2600+random()*1800,length:60+random()*95}));
const ro=new ResizeObserver(()=>{
  w=root.clientWidth;h=root.clientHeight;
  const scale=Math.min(window.devicePixelRatio||1,1.5);
  canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
  ctx.setTransform(scale,0,0,scale,0,0);invalidate();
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
  dust(t*.3,36,.8);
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
function glow(x,y,r,color,alpha){
  const gradient=ctx.createRadialGradient(x,y,0,x,y,r);
  gradient.addColorStop(0,'rgba('+color+','+alpha+')');gradient.addColorStop(1,'rgba('+color+',0)');
  ctx.fillStyle=gradient;ctx.fillRect(0,0,w,h);
}
function aurora(t){
  const light=root.dataset.theme==='light',alpha=light?.12:.19,phase=t*.00012;
  glow(w*(.23+Math.sin(phase)*.09),h*.24,Math.max(w,h)*.65,'45,194,157',alpha);
  glow(w*(.78+Math.cos(phase*.8)*.08),h*.38,Math.max(w,h)*.58,'117,84,235',alpha*1.25);
  ctx.save();ctx.globalAlpha=light?.1:.16;
  for(let band=0;band<3;band++){
    const gradient=ctx.createLinearGradient(0,h*.08,w,h*.52);
    gradient.addColorStop(0,'rgba(45,194,157,0)');gradient.addColorStop(.3,'#329e8b');gradient.addColorStop(.7,'#7262d9');gradient.addColorStop(1,'rgba(117,84,235,0)');
    ctx.beginPath();ctx.moveTo(-50,h*.16);
    ctx.bezierCurveTo(w*.25,h*(.08+band*.06)+Math.sin(phase)*50,w*.6,h*.46,w+50,h*.2);
    ctx.bezierCurveTo(w*.6,h*.58,w*.25,h*(.18+band*.05),-50,h*.32);
    ctx.fillStyle=gradient;ctx.fill();
  }
  ctx.restore();dust(t,20,.4);
}
function prism(t){
  const phase=t*.00009,alpha=root.dataset.theme==='light'?.1:.16;
  glow(w*(.72+Math.sin(phase)*.13),h*.3,Math.max(w,h)*.65,'118,91,239',alpha*1.4);
  glow(w*.2,h*(.64+Math.cos(phase)*.08),Math.max(w,h)*.55,'37,163,155',alpha);
  ctx.save();ctx.translate(w*.52,h*.4);ctx.rotate(Math.sin(phase)*.08);
  const gradient=ctx.createLinearGradient(-w*.4,-h*.2,w*.4,h*.3);
  gradient.addColorStop(0,'rgba(112,87,225,0)');gradient.addColorStop(.5,'rgba(112,87,225,.07)');gradient.addColorStop(1,'rgba(54,163,152,.1)');
  ctx.beginPath();ctx.moveTo(-w*.42,-h*.2);ctx.lineTo(w*.3,-h*.3);ctx.lineTo(w*.44,h*.24);ctx.lineTo(-w*.2,h*.37);ctx.closePath();
  ctx.fillStyle=gradient;ctx.fill();ctx.strokeStyle='rgba('+ink+',.025)';ctx.stroke();ctx.restore();
}
function orbit(t){
  const phase=t*.00006;
  ctx.save();ctx.translate(w*.5,h*.42);ctx.rotate(-.28+Math.sin(phase)*.06);
  for(let i=0;i<5;i++){
    ctx.beginPath();ctx.ellipse(0,0,w*(.28+i*.045),h*(.09+i*.016),0,0,Math.PI*2);
    ctx.strokeStyle='rgba(156,139,239,'+(.13-i*.018)+')';ctx.lineWidth=i===1?1:.65;ctx.stroke();
    const angle=phase+i*1.2,x=Math.cos(angle)*w*(.28+i*.045),y=Math.sin(angle)*h*(.09+i*.016);
    ctx.shadowColor='#a797f5';ctx.shadowBlur=9;dot(x,y,i===1?1.5:.9,.5);ctx.shadowBlur=0;
  }
  ctx.restore();dust(t,25,.5);
}
function draw(t){
  frame=undefined;
  state=getState();
  if(!root.isConnected){cancelAnimationFrame(frame);ro.disconnect();return}
  if(suspended||!state.particles||!$('.lp-sleep').hidden||document.hidden||!w)return;
  const dt=previousTime?Math.min(t-previousTime,100):0;previousTime=t;
  ink=root.dataset.theme==='light'?'52,58,79':'222,225,240';
  const animated=state.motion&&!reduced;
  if(!animated&&!backgroundDirty)return;
  if(animated)sceneTime+=dt;
  ctx.clearRect(0,0,w,h);
  if(state.background==='aurora')aurora(sceneTime);
  else if(state.background==='prism')prism(sceneTime);
  else if(state.background==='orbit')orbit(sceneTime);
  else if(state.background==='entangle')entwine(sceneTime);
  else if(state.background==='meteor')meteorShower(sceneTime);
  else if(state.background==='ripple')ripples(sceneTime);
  else dust(sceneTime);
  backgroundDirty=false;
  // Limit actual callbacks as well as canvas paints on high-refresh displays.
  if(animated)timer=setTimeout(()=>{timer=undefined;frame=requestAnimationFrame(draw)},40);
}
function stop(){clearTimeout(timer);cancelAnimationFrame(frame);timer=frame=undefined;previousTime=0}
function invalidate(){
  stop();backgroundDirty=true;state=getState();
  if(!suspended&&state.particles&&$('.lp-sleep').hidden&&!document.hidden)frame=requestAnimationFrame(draw);
}
motionMedia.addEventListener('change',()=>{reduced=motionMedia.matches;invalidate()});
document.addEventListener('visibilitychange',invalidate);
invalidate();
return{invalidate,suspend(){suspended=true;stop()},resume(){suspended=false;invalidate()}};
};

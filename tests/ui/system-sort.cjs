const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.resolve(__dirname,'../../web/system-sort.js'),'utf8');
function setup(order){
 const dom=new JSDOM('<div id="lp-dark"><div class="lp-system-actions"><div class="sf-tools"><button aria-label="唤醒屏幕">唤醒屏幕</button><div class="lp-actions"><button data-action="锁屏">锁屏</button><button data-action="截图">截图</button><button data-action="显示桌面">显示桌面</button></div><button aria-label="网络开机">网络开机</button><button aria-label="关机">关机</button><button aria-label="麦克风静音">麦克风静音</button><button aria-label="文字剪贴板">文字剪贴板</button><button aria-label="文件传输">文件传输</button></div></div></div>',{url:'https://fixture.test',runScripts:'outside-only'});
 const w=dom.window,root=w.document.querySelector('#lp-dark'),state={systemActionOrder:order,workspaceState:{preserve:'configuration'}},timers=new Map(),actions=[],writes=[],notices=[],scroll=[];let at=1000,sequence=0,scope='default:mac',hit,fail=false;
 w.structuredClone=structuredClone;w.Date.now=()=>at;w.setTimeout=(fn,delay)=>{const id=++sequence;timers.set(id,{fn,at:at+delay});return id;};w.clearTimeout=id=>timers.delete(id);w.scrollTo=input=>scroll.push(input);
 for(const button of root.querySelectorAll('button'))button.addEventListener('click',()=>actions.push(button.dataset.action||button.getAttribute('aria-label')));
 w.document.elementsFromPoint=()=>hit?[hit]:[];
 w.eval(source);const ui=w.createLaunchpadSystemSort({root,state,scope:()=>scope,touch(){},toast:(...args)=>notices.push(args),save(){if(fail){state.workspaceState.preserve='unconfirmed';throw new Error('磁盘已满');}writes.push(structuredClone(state.systemActionOrder));}});
 const slot=id=>root.querySelector('.sf-tools>.lp-system-slot[data-system-id="'+id+'"]'),button=id=>slot(id).firstElementChild;
 const pointer=(target,type,x=10,y=10,mouse=false)=>{const event=new w.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0});Object.defineProperties(event,{pointerId:{value:1},pointerType:{value:mouse?'mouse':'touch'}});target.dispatchEvent(event);};
 return {dom,w,root,state,actions,writes,notices,scroll,ui,slot,button,pointer,order:()=>[...root.querySelectorAll('.sf-tools>.lp-system-slot')].map(el=>el.dataset.systemId),hit:id=>{hit=button(id);},scope:value=>{scope=value;},fail:()=>{fail=true;},advance(ms){at+=ms;for(const [id,timer]of [...timers])if(timer.at<=at){timers.delete(id);timer.fn();}},close:()=>dom.window.close()};
}
test('normal taps still execute the original button once without saving an order',()=>{
 const x=setup();try{for(const mouse of [false,true]){x.pointer(x.button('lock'),'pointerdown',10,10,mouse);x.pointer(x.button('lock'),'pointerup',10,10,mouse);x.button('lock').click();}assert.deepEqual(x.actions,['锁屏','锁屏']);assert.equal(x.writes.length,0);assert.equal(x.root.querySelectorAll('.sf-tools>.lp-system-slot').length,9);}finally{x.close();}
});
test('mouse dragging reorders the actual DOM and suppresses the resulting click',()=>{
 const x=setup();try{x.hit('desktop');x.pointer(x.button('lock'),'pointerdown',10,10,true);x.pointer(x.button('lock'),'pointermove',200,10,true);x.pointer(x.button('lock'),'pointerup',200,10,true);x.button('lock').click();assert.deepEqual(x.order().slice(0,4),['wake','screenshot','desktop','lock']);assert.deepEqual([...x.state.systemActionOrder],x.order());assert.equal(x.writes.length,1);assert.equal(x.actions.length,0);assert.equal(x.root.querySelector('.lp-system-drag-layer'),null);x.advance(3600000);x.button('lock').click();assert.equal(x.actions.length,0,'a delayed synthetic click remains suppressed after a long pause');x.pointer(x.button('lock'),'pointerdown',10,10,true);x.pointer(x.button('lock'),'pointerup',10,10,true);x.button('lock').click();assert.equal(x.actions.length,1);}finally{x.close();}
});
test('a horizontal finger swipe scrolls the compact toolbar without sorting or executing an operation',()=>{
 const x=setup();try{const bar=x.root.querySelector('.lp-system-actions'),before=x.order();bar.scrollLeft=50;x.pointer(x.button('lock'),'pointerdown',200,10);x.advance(100);x.pointer(x.button('lock'),'pointermove',100,14);x.advance(600);x.pointer(x.button('lock'),'pointerup',100,14);x.button('lock').click();assert.equal(bar.scrollLeft,150);assert.deepEqual(x.order(),before);assert.equal(x.actions.length,0);assert.equal(x.writes.length,0);assert.equal(x.scroll.length,0);}finally{x.close();}
});
test('touch requires a long hold and then a deliberate drop before saving',()=>{
 const x=setup();try{x.hit('desktop');x.pointer(x.button('lock'),'pointerdown');x.advance(449);assert.notEqual(x.root.dataset.systemSorting,'true');x.advance(1);assert.equal(x.root.dataset.systemSorting,'true');x.pointer(x.button('lock'),'pointermove',200,10);x.pointer(x.button('lock'),'pointerup',200,10);x.button('lock').click();assert.equal(x.writes.length,1);assert.equal(x.actions.length,0);assert.equal(x.root.dataset.systemSorting,'false');assert.equal(x.root.querySelector('.lp-system-drop-target'),null);}finally{x.close();}
});
test('ordinary vertical scrolling neither sorts nor executes the touched system operation',()=>{
 const x=setup();try{const before=x.order();x.pointer(x.button('lock'),'pointerdown');x.pointer(x.button('lock'),'pointermove',10,90);x.advance(500);assert.notEqual(x.root.dataset.systemSorting,'true');x.pointer(x.button('lock'),'pointerup',10,90);x.button('lock').click();assert.deepEqual(x.order(),before);assert.equal(x.writes.length,0);assert.equal(x.actions.length,0);assert.equal(x.scroll.length,1);}finally{x.close();}
});
test('cancellation, lost capture, Escape, blur and scope changes leave no operation or reordered state',()=>{
 for(const kind of ['pointercancel','lostpointercapture','escape','blur','resize','scope','explicit']){const x=setup();try{const before=x.order();x.hit('desktop');x.pointer(x.button('lock'),'pointerdown');x.advance(450);x.pointer(x.button('lock'),'pointermove',200,10);
  if(['pointercancel','lostpointercapture'].includes(kind))x.pointer(x.button('lock'),kind,200,10);
  else if(kind==='escape')x.button('lock').dispatchEvent(new x.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  else if(['blur','resize'].includes(kind))x.w.dispatchEvent(new x.w.Event(kind));
  else if(kind==='scope'){x.scope('other-scene:mac');x.ui.update();}else x.ui.cancel();
  x.pointer(x.button('lock'),'pointerup',200,10);x.button('lock').click();assert.deepEqual(x.order(),before,kind);assert.equal(x.writes.length,0,kind);assert.equal(x.actions.length,0,kind);assert.equal(x.ui.busy,false);assert.equal(x.root.querySelector('.lp-system-drag-layer'),null);
 }finally{x.close();}}
});
test('offline disabled controls can be sorted and keyboard moves do not execute actions',()=>{
 const x=setup();try{x.button('lock').disabled=true;x.ui.update();assert.equal(x.slot('lock').tabIndex,0);x.hit('desktop');x.pointer(x.slot('lock'),'pointerdown');x.advance(450);x.pointer(x.slot('lock'),'pointermove',200,10);x.pointer(x.slot('lock'),'pointerup',200,10);assert.equal(x.writes.length,1);x.slot('lock').dispatchEvent(new x.w.KeyboardEvent('keydown',{altKey:true,key:'ArrowLeft',bubbles:true}));assert.equal(x.writes.length,2);assert.equal(x.actions.length,0);}finally{x.close();}
});
test('new operations append after saved order, unknown future IDs survive, and save failure rolls back configuration',()=>{
 const x=setup(['desktop','lock','future-action']);try{assert.deepEqual(x.order().slice(0,2),['desktop','lock']);x.button('lock').dispatchEvent(new x.w.KeyboardEvent('keydown',{altKey:true,key:'ArrowLeft',bubbles:true}));assert.equal(x.state.systemActionOrder.at(-1),'future-action');const before=x.order(),stored=structuredClone(x.state.systemActionOrder);x.fail();x.button('lock').dispatchEvent(new x.w.KeyboardEvent('keydown',{altKey:true,key:'ArrowRight',bubbles:true}));assert.deepEqual(x.order(),before);assert.deepEqual([...x.state.systemActionOrder],stored);assert.equal(x.state.workspaceState.preserve,'configuration');assert.match(x.notices.at(-1)[0],/磁盘/);}finally{x.close();}
});

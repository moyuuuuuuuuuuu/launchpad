window.createLaunchpadSystemSort = function (context) {
  'use strict';
  const {root,state,save,scope,touch,toast}=context,container=root.querySelector('.lp-system-actions'),tools=container.querySelector('.sf-tools');
  const builtin=tools.querySelector('.lp-actions');
  // All grid items share a parent so visual, keyboard and screen-reader order agree.
  const builtins=new Set(builtin?.querySelectorAll('button')||[]);
  if(builtin){for(const button of [...builtin.children])tools.insertBefore(button,builtin);builtin.remove();}
  tools.classList.add('lp-actions');
  const ids={唤醒屏幕:'wake',开机:'wake-on-lan',网络开机:'wake-on-lan',锁屏:'lock',截图:'screenshot',显示桌面:'desktop',关机:'shutdown',麦克风静音:'microphone',文字剪贴板:'clipboard',文件传输:'files'};
  const slots=new Map();let drag=null,suppressClick=false,signature='';
  for(const button of [...tools.children]){
    if(button.tagName!=='BUTTON')continue;
    const id=ids[button.dataset.action||button.getAttribute('aria-label')];if(!id)continue;
    const slot=document.createElement('div');slot.className='lp-system-slot';slot.dataset.systemId=id;slot.dataset.builtIn=String(builtins.has(button));
    button.before(slot);slot.append(button);slots.set(id,slot);
    button.title=button.getAttribute('aria-label')||button.dataset.action;
    button.setAttribute('aria-description','点击执行；手机长按后拖动排序；电脑直接拖动；Alt 加方向键调整位置');
    button.setAttribute('aria-keyshortcuts','Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown');
    slot.setAttribute('aria-keyshortcuts','Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown');
    slot.setAttribute('aria-label',(button.dataset.action||button.getAttribute('aria-label'))+'，可排序');
    slot.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&drag){event.preventDefault();finish();return;}
      const delta=['ArrowLeft','ArrowUp'].includes(event.key)?-1:['ArrowRight','ArrowDown'].includes(event.key)?1:0;
      if(!event.altKey||!delta)return;event.preventDefault();event.stopImmediatePropagation();
      const order=currentOrder(),visible=order.filter(value=>getComputedStyle(slots.get(value)).display!=='none');
      const target=visible[visible.indexOf(id)+delta];if(target)reorder(id,target);
    });
  }
  const defaults=[...slots.keys()];
  const savedOrder=()=>Array.isArray(state.systemActionOrder)?state.systemActionOrder.filter(id=>typeof id==='string'&&/^[a-z][a-z0-9-]{0,39}$/.test(id)).slice(0,64):[];
  const currentOrder=()=>[...new Set([...savedOrder().filter(id=>slots.has(id)),...defaults])];
  function update(){
    const order=currentOrder(),next=JSON.stringify(order);
    if(drag&&(drag.scope!==scope()||drag.order!==next))finish();
    if(next!==signature){for(const id of order)tools.append(slots.get(id));signature=next;}
    for(const slot of slots.values()){
      const button=slot.firstElementChild;slot.tabIndex=button.disabled?0:-1;slot.dataset.disabled=String(button.disabled);
    }
  }
  function reorder(from,target){
    const order=currentOrder(),a=order.indexOf(from),b=order.indexOf(target);if(a<0||b<0||a===b)return;
    order.splice(b,0,order.splice(a,1)[0]);
    const previous=state.systemActionOrder,workspace=state.workspaceState===undefined?undefined:structuredClone(state.workspaceState);
    state.systemActionOrder=[...order,...savedOrder().filter(id=>!slots.has(id))];
    try{save();update();const slot=slots.get(from);(slot.firstElementChild.disabled?slot:slot.firstElementChild).focus({preventScroll:true});touch();toast('已保存系统操作顺序','success');}
    catch(error){state.systemActionOrder=previous;if(workspace!==undefined)state.workspaceState=workspace;signature='';update();toast(error.message||'保存失败，原顺序已保留','error');}
  }
  function clearTargets(){for(const slot of slots.values())slot.classList.remove('lp-system-drop-target');}
  function finish(commit=false){
    if(!drag)return;const previous=drag;drag=null;clearTimeout(previous.timer);previous.layer?.remove();
    previous.slot.classList.remove('lp-system-dragging');clearTargets();root.dataset.systemSorting='false';
    if(previous.capture.hasPointerCapture?.(previous.pointer))previous.capture.releasePointerCapture(previous.pointer);
    if(previous.active||previous.moved||!commit)suppressClick=true;
    if(commit&&previous.active&&previous.target&&previous.scope===scope()&&previous.order===JSON.stringify(currentOrder()))reorder(previous.id,previous.target);
  }
  function hit(){
    if(!drag?.active)return;const found=document.elementsFromPoint?document.elementsFromPoint(drag.x,drag.y):[document.elementFromPoint?.(drag.x,drag.y)];
    const slot=found.map(node=>node?.closest('.lp-system-slot')).find(node=>node?.parentElement===tools);
    clearTargets();drag.target=slot&&slot!==drag.slot?slot.dataset.systemId:null;if(drag.target)slot.classList.add('lp-system-drop-target');
  }
  function activate(){
    if(!drag||drag.scope!==scope()||!drag.slot.isConnected||drag.slot.closest('[hidden],[inert]')||drag.moved&&!drag.mouse)return finish();
    context.cancelOther?.();drag.active=true;touch();document.getSelection()?.removeAllRanges();
    drag.slot.classList.add('lp-system-dragging');root.dataset.systemSorting='true';
    const rect=drag.slot.getBoundingClientRect(),layer=document.createElement('div'),group=document.createElement('div'),preview=drag.slot.cloneNode(true);
    layer.className='lp-system-actions lp-system-drag-layer';group.className='sf-tools lp-actions';layer.inert=true;layer.setAttribute('aria-hidden','true');
    preview.classList.remove('lp-system-dragging');preview.removeAttribute('data-system-id');
    preview.style.cssText=`position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;`;
    group.append(preview);layer.append(group);root.append(layer);drag.layer=layer;drag.preview=preview;
  }
  container.addEventListener('pointerdown',event=>{
    const slot=event.target.closest('.lp-system-slot');if(!slot||slot.parentElement!==tools||event.button!==0||event.isPrimary===false)return;
    finish();context.cancelOther?.();suppressClick=false;touch();
    drag={slot,id:slot.dataset.systemId,pointer:event.pointerId,startX:event.clientX,startY:event.clientY,x:event.clientX,y:event.clientY,pageScroll:window.scrollY,scroll:container.scrollLeft,pan:null,mouse:event.pointerType==='mouse',active:false,moved:false,target:null,scope:scope(),order:JSON.stringify(currentOrder())};
    drag.capture=event.target.closest('button')||slot;drag.capture.setPointerCapture?.(event.pointerId);
    if(!drag.mouse)drag.timer=setTimeout(activate,450);
  });
  container.addEventListener('pointermove',event=>{
    if(!drag||drag.pointer!==event.pointerId)return;
    if(drag.scope!==scope())return finish();
    drag.x=event.clientX;drag.y=event.clientY;
    if(Math.hypot(drag.x-drag.startX,drag.y-drag.startY)>8){drag.moved=true;if(!drag.active){clearTimeout(drag.timer);if(drag.mouse)activate();}}
    if(!drag)return;
    if(drag.active){event.preventDefault();touch();drag.preview.style.transform=`translate(${drag.x-drag.startX}px,${drag.y-drag.startY}px)`;hit();}
    else if(drag.moved&&!drag.mouse){event.preventDefault();touch();drag.pan ||= Math.abs(drag.x-drag.startX)>Math.abs(drag.y-drag.startY)?'x':'y';if(drag.pan==='x')container.scrollLeft=drag.scroll-(drag.x-drag.startX);else window.scrollTo({top:drag.pageScroll-(drag.y-drag.startY),behavior:'instant'});}
  });
  container.addEventListener('pointerup',event=>{if(drag?.pointer===event.pointerId){if(drag.active){drag.x=event.clientX;drag.y=event.clientY;hit();}finish(true);}});
  for(const event of ['pointercancel','lostpointercapture'])container.addEventListener(event,input=>{if(drag?.pointer===input.pointerId)finish();});
  // A delayed click may arrive after a long background pause. Only fresh input
  // clears suppression; elapsed wall time alone never authorizes an operation.
  root.addEventListener('pointerdown',()=>{if(!drag)suppressClick=false;},true);
  root.addEventListener('keydown',event=>{if(!drag&&['Enter',' '].includes(event.key))suppressClick=false;},true);
  container.addEventListener('click',event=>{if(drag||suppressClick){event.preventDefault();event.stopImmediatePropagation();}},true);
  container.addEventListener('contextmenu',event=>{event.preventDefault();if(drag)finish();});
  container.addEventListener('touchmove',event=>{if(drag?.active)event.preventDefault();},{passive:false});
  container.addEventListener('dragstart',event=>event.preventDefault());
  window.addEventListener('blur',()=>finish());window.addEventListener('pagehide',()=>finish());window.addEventListener('resize',()=>finish());
  document.addEventListener('visibilitychange',()=>{if(document.hidden)finish();});
  update();return {update,cancel:()=>finish(),get busy(){return !!drag;}};
};

const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
const bridge=fs.readFileSync(path.resolve(__dirname,'../../ios/IOSBridge.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function boot(status={schema:1,ready:true,state:'{"theme":"dark"}'}){
 const dom=new JSDOM('<div id="lp-dark"></div>',{url:'https://launchpad.local',runScripts:'outside-only'}),w=dom.window,calls=[],notices=[];
 w.__launchpadStateStatus=status;
 w.webkit={messageHandlers:{launchpad:{postMessage:data=>calls.push(data)}}};
 w.addEventListener('launchpad-native-error',event=>notices.push(event.detail));w.eval(bridge);
 return {dom,w,calls,notices,n:w.LaunchpadNative};
}
test('iOS unreadable injected state stops shared page before loading defaults or sending messages',()=>{
 for(const status of [null,{schema:1,ready:false},{schema:2,ready:true,state:'{}'},{schema:1,ready:true}]){
  const x=boot(status);try{
   assert.equal(JSON.parse(x.n.stateStatus()).ready,false);assert.throws(()=>x.n.loadState());assert.throws(()=>x.n.saveState('{}'));
   x.w.matchMedia=()=>({matches:false});x.w.createLaunchpadPowerPolicy=()=>({});
   x.w.eval(fs.readFileSync(path.resolve(__dirname,'../../web/app.js'),'utf8'));
   assert.equal(x.w.document.querySelector('#lp-dark').dataset.stateFailure,'true');assert.equal(x.calls.length,0);
   x.w.document.querySelector('button').click();assert.equal(x.calls.length,1);assert.equal(x.calls[0].op,'reloadState');
  }finally{x.dom.window.close();}
 }
});
test('iOS configuration snapshots advance only after confirmed native receipts in write order',async()=>{
 const x=boot();try{
  x.n.saveState('{"theme":"light"}');const confirmed=x.n.saveStateConfirmed('{"theme":"system"}');
  assert.equal(x.n.loadState(),'{"theme":"dark"}');await tick();
  assert.equal(x.calls.length,1);assert.equal(x.calls[0].op,'saveConfirmed');assert.equal(x.calls[0].value,'{"theme":"light"}');
  x.w.IOSLocal.resolve(x.calls[0].id,{ok:true});await tick();
  assert.equal(x.n.loadState(),'{"theme":"light"}');assert.equal(x.calls.length,2);assert.equal(x.calls[1].value,'{"theme":"system"}');
  x.w.IOSLocal.resolve(x.calls[1].id,{ok:true});assert.equal(await confirmed,true);assert.equal(x.n.loadState(),'{"theme":"system"}');assert.deepEqual(x.notices,[]);
 }finally{x.dom.window.close();}
});
test('iOS failed receipt blocks queued writes and never promotes unconfirmed memory into saved state',async()=>{
 const x=boot();try{
  x.n.saveState('{"theme":"light"}');const confirmed=x.n.saveStateConfirmed('{"theme":"system"}'),rejected=assert.rejects(confirmed);
  await tick();x.w.IOSLocal.resolve(x.calls[0].id,null,'storage fixture failure');await rejected;await tick();
  assert.equal(x.calls.length,1);assert.equal(JSON.parse(x.n.stateStatus()).ready,false);assert.throws(()=>x.n.loadState());assert.throws(()=>x.n.saveState('{}'));
  assert.equal(x.notices.length,1);assert(!x.notices[0].includes('fixture'));
 }finally{x.dom.window.close();}
});
test('iOS malformed confirmation and synchronous bridge failure remain unconfirmed',async()=>{
 for(const mode of ['malformed','throw']){
  const x=boot();try{
   if(mode==='throw')x.w.webkit.messageHandlers.launchpad.postMessage=()=>{throw new Error('send failed');};
   const confirmed=x.n.saveStateConfirmed('{}'),rejected=assert.rejects(confirmed);await tick();
   if(mode==='malformed')x.w.IOSLocal.resolve(x.calls[0].id,{ok:false});await rejected;
   assert.equal(JSON.parse(x.n.stateStatus()).ready,false);assert.throws(()=>x.n.loadState());
  }finally{x.dom.window.close();}
 }
});

const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
const base=path.resolve(__dirname,'../../desktop');
const html=fs.readFileSync(path.join(base,'panel.html'),'utf8').replace(/<script[^>]*>[\s\S]*?<\/script>/g,'');
const settle=()=>new Promise(done=>setTimeout(done,5));
test('desktop includes every OS script used by app launch, audio, switching and tasks',()=>{
  const manifest=JSON.parse(fs.readFileSync(path.join(base,'package.json'),'utf8'));
  const resource=manifest.build.extraResources.find(value=>value.to==='agent');
  for(const name of ['focus-mac.js','focus-windows.ps1','audio-windows.ps1','switcher-windows.ps1','tasks-windows.ps1']){
    assert(resource.filter.includes(name),'Missing packaged OS helper: '+name);
    assert(fs.statSync(path.resolve(base,'../agent',name)).size>0);
  }
});
test('desktop explains the active transport and automatic first-pair identity flow without offering a downgrade',async()=>{
  const dom=new JSDOM(html,{runScripts:'outside-only',url:'http://localhost'}),w=dom.window;
  const state={running:true,name:'Fixture',version:'0.4.6-beta.1',addresses:[],devices:[],fileTargets:[],fileJobs:[],transport:{scheme:'http'},pairCode:'123456',pairExpiry:Date.now()+600000};
  w.desktop={state:async()=>structuredClone(state)};w.setInterval=()=>1;
  try{
    w.eval(fs.readFileSync(path.join(base,'panel.js'),'utf8'));await settle();const $=selector=>w.document.querySelector(selector);
    assert.equal($('#connection-mode').textContent,'旧版连接 · 尚未加密');assert.equal($('#secure-pairing').hidden,true);
    state.transport={scheme:'https',httpsRequired:true,policy:'formal',identityPin:'sha256/fixture'};state.computerTrust={type:'launchpad-computer-trust',schema:1,id:'a'.repeat(24),publicKey:{}};
    w.dispatchEvent(new w.Event('focus'));await settle();assert.equal($('#connection-mode').textContent,'加密连接 · 使用 Android / iOS 安装版连接');
    assert.equal($('#secure-pairing').hidden,false);assert.match($('#secure-pairing').textContent,/选择这台电脑，核对两端指纹/);
    assert.equal($('#connection-mode').querySelector('button,input,select'),null);
    state.running=false;state.error='正式版控制端要求 HTTPS';w.dispatchEvent(new w.Event('focus'));await settle();
    assert.equal($('#connection-mode').textContent,'连接服务启动后显示连接方式');assert.equal($('#secure-pairing').hidden,true);assert.equal($('#error').textContent,state.error);
  }finally{w.close();}
});
test('Windows exposes explicit administrator-backed service setup and preserves login startup while enabled',async()=>{
  const dom=new JSDOM(html,{runScripts:'outside-only',url:'http://localhost'}),w=dom.window,calls=[];
  const state={running:true,packaged:true,os:'win32',name:'Windows',version:'0.4.6-beta.2',addresses:[],devices:[],fileTargets:[],fileJobs:[],autoStart:false,windowsService:{enabled:false}};
  w.desktop={state:async()=>structuredClone(state),windowsService:async enabled=>{calls.push(enabled);state.windowsService={enabled,running:enabled};state.autoStart=enabled;return structuredClone(state);}};w.setInterval=()=>1;
  try{
    w.eval(fs.readFileSync(path.join(base,'panel.js'),'utf8'));await settle();const $=s=>w.document.querySelector(s);
    assert.equal($('#windows-service-card').hidden,false);assert.equal($('#windows-service-toggle').disabled,false);
    $('#windows-service-toggle').click();await settle();assert.deepEqual(calls,[true]);assert.equal($('#auto-start').checked,true);assert.equal($('#auto-start').disabled,true);assert.match($('#windows-service-state').textContent,/已启用/);
    $('#windows-service-toggle').click();await settle();assert.deepEqual(calls,[true,false]);assert.equal($('#auto-start').disabled,false);
    state.os='darwin';w.dispatchEvent(new w.Event('focus'));await settle();assert.equal($('#windows-service-card').hidden,true);
  }finally{w.close();}
});

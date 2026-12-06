const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
const base=path.resolve(__dirname,'../../web');
function boot(native,saved){const dom=new JSDOM('<div id="lp-dark"></div>',{url:'https://launchpad.local',runScripts:'outside-only'}),w=dom.window;w.matchMedia=()=>({matches:false});w.createLaunchpadPowerPolicy=()=>({});w.LaunchpadNative=native;if(saved!==undefined)w.localStorage.setItem('launchpad-state',saved);w.eval(fs.readFileSync(path.join(base,'app.js'),'utf8'));return {dom,w};}
test('native unreadable state stops boot before saves or remote actions and exposes only explicit recovery',()=>{
 const calls=[],x=boot({stateStatus:()=>JSON.stringify({schema:1,ready:false,canRestore:true}),saveState:()=>calls.push('save'),recoverState:()=>calls.push('recover'),request:()=>calls.push('request')});
 try{assert.equal(x.w.document.querySelector('#lp-dark').dataset.stateFailure,'true');assert.deepEqual(calls,[]);assert.match(x.w.document.body.textContent,/原数据已保留/);[...x.w.document.querySelectorAll('button')].find(button=>button.textContent==='恢复升级前配置').click();assert.deepEqual(calls,['recover']);}finally{x.dom.window.close();}
});
test('corrupt browser state remains byte-for-byte unchanged rather than being overwritten with defaults',()=>{
 const raw='{broken:private-original',x=boot(undefined,raw);try{assert.equal(x.w.localStorage.getItem('launchpad-state'),raw);assert.equal(x.w.document.querySelector('#lp-dark').dataset.stateFailure,'true');assert(!x.w.document.body.textContent.includes('private-original'));assert.equal(x.w.document.querySelectorAll('button').length,1);}finally{x.dom.window.close();}
});
test('malformed, unsupported or unreadable native records never fall back to a blank state',()=>{
 for(const status of ['null','{broken',JSON.stringify({schema:2,ready:true,state:'{}'}),JSON.stringify({schema:1,ready:true,state:'[]'}),JSON.stringify({schema:1,ready:true,state:'{"configurationSchema":2}'})]){
  let saves=0;const x=boot({stateStatus:()=>status,loadState:()=>'{"shouldNotLoad":true}',saveState:()=>saves++});try{assert.equal(saves,0);assert.equal(x.w.document.querySelector('#lp-dark').dataset.stateFailure,'true');}finally{x.dom.window.close();}
 }
});

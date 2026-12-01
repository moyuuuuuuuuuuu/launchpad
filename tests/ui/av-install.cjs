const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
async function main() {
  const dom = new JSDOM('<div id="lp-dark" data-view="home"><section data-pref-pane="general"><div id="original">原有设置</div><footer class="lp-preferences-footer"></footer></section><aside id="untouched">其他页面</aside></div>',{runScripts:'outside-only',url:'https://launchpad.local'});
  const w=dom.window, root=w.document.querySelector('#lp-dark'), original=root.querySelector('#original'), untouched=root.querySelector('#untouched');
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  let config;w.createLaunchpadAVTransport=value=>{config=value;return{reconcile(){}};};
  w.eval(fs.readFileSync(path.join(__dirname,'../../web/av-sharing.js'),'utf8'));
  const host={id:'one',name:'电脑 <img src=x>'},state={};
  w.createLaunchpadAVSharing({root,state,device:()=>host,devices:()=>[host],online:()=>true,save(){},icon:()=>w.document.createElement('span'),icons(){},openGeneral(){},touch(){},api(){}});
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  let controller=new w.AbortController();
  let result=config.onNeedsInstall({channel:'microphone',host,signal:controller.signal});await tick();
  let dialog=root.querySelector('.lp-av-install');assert.equal(dialog.open,true);assert.match(dialog.textContent,/电脑 <img src=x>/);assert.equal(dialog.querySelector('img'),null);
  dialog.querySelector('button').click();assert.equal(await result,false);assert.equal(root.querySelector('.lp-av-install'),null);
  result=config.onNeedsInstall({channel:'camera',host,signal:controller.signal});await tick();
  root.querySelector('.lp-av-install button:last-child').click();assert.equal(await result,true);
  controller=new w.AbortController();result=config.onNeedsInstall({channel:'speaker',host,signal:controller.signal});await tick();controller.abort();assert.equal(await result,false);assert.equal(root.querySelector('.lp-av-install'),null);
  assert.equal(root.querySelector('#original'),original);assert.equal(root.querySelector('#untouched'),untouched);assert.equal(untouched.textContent,'其他页面');
  state.avSharing.cameraEnabled=true;config.onState('camera',{state:'cancelled'});assert.equal(state.avSharing.cameraEnabled,false);
  dom.window.close();console.log('AV installation UI passed: explicit confirm, cancel, switch cancellation, escaped host name and existing-page preservation.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});

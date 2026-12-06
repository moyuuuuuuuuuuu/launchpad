const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const html=fs.readFileSync(path.resolve(__dirname,'../../web/index.html'),'utf8'),source=fs.readFileSync(path.resolve(__dirname,'../../web/account-ui.js'),'utf8');
function setup(extra={}){
 const dom=new JSDOM(html,{url:'https://launchpad.local',runScripts:'outside-only'}),w=dom.window,root=w.document.querySelector('#lp-dark');
 const tab=w.document.createElement('button');tab.dataset.pref='license';root.querySelector('[data-pref="about"]').before(tab);const pane=w.document.createElement('section');pane.dataset.prefPane='license';root.querySelector('[data-pref-pane="about"]').before(pane);pane.innerHTML='<section class="lp-license-card"></section>';
 let status={configured:true,version:'1.0.0',authenticated:false,account:null,recoveryKey:null,deviceId:'d_'+ 'a'.repeat(64),hasCredential:false,localLicense:{canUsePro:false,access:'free'},refreshAfter:'2099-01-01T00:00:00.000Z'},demo=false,confirm=true,syncError=false,hook;
 const calls=[],copied=[],notices=[];let syncs=0;
 const account={id:'acct_'+ 'b'.repeat(32),email:'person@example.test',seatLimit:3,seatsUsed:1,devices:[{id:status.deviceId,name:'我的平板',state:'active'}],entitlement:{subscription:{plan:'monthly',continuousSince:'2027-01-10T00:00:00.000Z'}}};
 const client={async run(operation,input){calls.push({operation,input});const value=await hook?.(operation,input);if(value!==undefined)return value;
  if(operation==='metadata')return {emailConfigured:true,accountExportSupported:true};
  if(operation==='code')return {challengeId:'email-fixture'};
  if(['login','register','recover'].includes(operation)){status={...status,authenticated:true,account,recoveryKey:operation==='login'?null:'R'.repeat(43)};}
  if(operation==='ackRecovery')status={...status,recoveryKey:null};
  if(['trial','activate','refresh'].includes(operation))status={...status,hasCredential:true,localLicense:{canUsePro:true,access:'trial'}};
  if(operation==='import')status={...status,hasCredential:true,localLicense:{canUsePro:true,access:'fallback',fallbackFeatureVersion:'1.0'}};
  if(operation==='backup')return {text:'{"type":"launchpad-license-backup","fixture":true}'};
  if(operation==='release'){account.seatsUsed=0;account.devices=[];status={...status,hasCredential:true,localLicense:{canUsePro:false,access:'revoked'}};return {released:true};}
  if(operation==='logout')status={...status,authenticated:false,account:null,remoteConfirmed:false};
  return structuredClone(status);
 }};
 w.confirm=()=>confirm;w.eval(source);const ui=w.createLaunchpadAccountPane({root,client,supported:true,isDemo:()=>demo,toast:(...args)=>notices.push(args),copy:async text=>copied.push(text),synchronize:async()=>{syncs++;if(syncError)throw new Error('电脑离线');},...extra});
 const button=text=>[...pane.querySelectorAll('button')].find(value=>value.textContent===text),field=label=>pane.querySelector('[aria-label="'+label+'"]');
 return {dom,w,root,pane,ui,calls,copied,notices,button,field,status:value=>{status={...status,...value};},demo:value=>{demo=value;},confirm:value=>{confirm=value;},syncError:()=>{syncError=true;},syncs:()=>syncs,hook:fn=>{hook=fn;}};
}
const flush=async()=>{for(let i=0;i<40;i++)await Promise.resolve();};
async function click(x,label){assert(x.button(label),label);x.button(label).click();await flush();}
async function submit(x){x.pane.querySelector('form').dispatchEvent(new x.w.Event('submit',{cancelable:true,bubbles:true}));await flush();}

test('account export requires confirmation, waits for native saving and never reports cancellation as saved',async()=>{
 const saved=[],x=setup({exportFile:async(name,text)=>{saved.push({name,text});}});try{x.status({authenticated:true,account:{email:'person@example.test',seatLimit:3,seatsUsed:0,devices:[]}});x.hook(op=>op==='export'?{name:'launchpad-account-20270110T000000Z.json',text:'{"schema":1}'}:undefined);await x.ui.open();x.confirm(false);await click(x,'导出账户资料');assert.equal(saved.length,0);x.confirm(true);await click(x,'导出账户资料');assert.equal(saved.length,1);assert.match(x.pane.querySelector('[role="status"]').textContent,/账户资料已保存/);}finally{x.dom.window.close();}
 const failed=setup({exportFile:async()=>{throw new Error('已取消保存');}});try{failed.status({authenticated:true,account:{email:'person@example.test',seatLimit:3,seatsUsed:0,devices:[]}});failed.hook(op=>op==='export'?{name:'launchpad-account-20270110T000000Z.json',text:'{}'}:undefined);await failed.ui.open();await click(failed,'导出账户资料');assert.match(failed.pane.querySelector('.lp-error').textContent,/已取消保存/);assert(!failed.pane.querySelector('[role="status"]').textContent.includes('资料已保存'));}finally{failed.dom.window.close();}
});

test('the visible login submit button passes browser validation and logs in',async()=>{
 const x=setup();try{await x.ui.open();x.field('账户邮箱').value='person@example.test';x.field('账户密码').value='example-long-password';const form=x.pane.querySelector('form');assert(form.checkValidity());form.querySelector('button[type="submit"]').click();await flush();assert.equal(x.calls.filter(c=>c.operation==='login').length,1);assert.match(x.pane.querySelector('dl').textContent,/person@example.test/);}finally{x.dom.window.close();}
});

test('unsupported, unconfigured and demo account panes make no registration or trial request',async()=>{
 for(const kind of ['unsupported','unconfigured','demo']){const x=setup({...(kind==='unsupported'?{supported:false}:{})});try{if(kind==='unconfigured')x.status({configured:false});if(kind==='demo')x.demo(true);await x.ui.open();assert(x.pane.querySelector('form').hidden);assert(!x.calls.some(c=>['register','trial','code'].includes(c.operation)));if(kind!=='unconfigured')assert.equal(x.calls.length,0);}finally{x.dom.window.close();}}
});
test('registration captures code purpose and clears entered secrets without implicitly beginning trial',async()=>{
 const x=setup();try{await x.ui.open();await click(x,'注册账户');x.field('账户邮箱').value='person@example.test';await click(x,'发送验证码');assert.deepEqual(JSON.parse(JSON.stringify(x.calls.find(c=>c.operation==='code').input)),{email:'person@example.test',purpose:'register'});x.field('邮箱验证码').value='123456';x.field('账户密码').value='example-long-password';await submit(x);
  assert.equal(x.calls.filter(c=>c.operation==='register').length,1);assert.equal(x.calls.filter(c=>c.operation==='trial').length,0);assert.equal(x.field('账户密码').value,'');assert.equal(x.field('邮箱验证码').value,'');assert.equal(x.field('新账户恢复密钥').type,'password');
  await click(x,'显示 / 隐藏密钥');assert.equal(x.field('新账户恢复密钥').type,'text');await click(x,'复制恢复密钥');assert.deepEqual(x.copied,['R'.repeat(43)]);assert(x.button('确认已保存恢复密钥').disabled);
  const ack=x.pane.querySelector('.lp-account-ack input');ack.checked=true;ack.dispatchEvent(new x.w.Event('change'));await click(x,'确认已保存恢复密钥');assert.equal(x.field('新账户恢复密钥').value,'');
 }finally{x.dom.window.close();}
});
test('changing email after code delivery refuses the stale challenge before calling registration',async()=>{
 const x=setup();try{await x.ui.open();await click(x,'注册账户');x.field('账户邮箱').value='one@example.test';await click(x,'发送验证码');x.field('账户邮箱').value='two@example.test';x.field('账户邮箱').dispatchEvent(new x.w.Event('input'));x.field('账户密码').value='example-long-password';x.field('邮箱验证码').value='123456';await submit(x);assert.equal(x.calls.filter(c=>c.operation==='register').length,0);assert.match(x.pane.querySelector('.lp-error').textContent,/当前邮箱/);}finally{x.dom.window.close();}
});
test('trial requires explicit confirmation and a failed PC sync never pretends the saved license was lost',async()=>{
 const x=setup();try{x.status({authenticated:true,account:{email:'person@example.test',seatLimit:3,seatsUsed:0,devices:[]}});await x.ui.open();x.confirm(false);await click(x,'开始 7 天试用');assert.equal(x.calls.filter(c=>c.operation==='trial').length,0);x.confirm(true);x.syncError();await click(x,'开始 7 天试用');assert.equal(x.calls.filter(c=>c.operation==='trial').length,1);assert.equal(x.syncs(),1);assert.match(x.pane.querySelector('[role="status"]').textContent,/本机授权已安全保存.*电脑尚未同步/);}finally{x.dom.window.close();}
});
test('seat release confirms the named device and updates the visible seat count',async()=>{
 const x=setup();try{await x.ui.open();x.field('账户邮箱').value='person@example.test';x.field('账户密码').value='example-long-password';await submit(x);assert.match(x.pane.textContent,/1 \/ 3/);x.confirm(false);await click(x,'解绑');assert.equal(x.calls.filter(c=>c.operation==='release').length,0);x.confirm(true);await click(x,'解绑');assert.equal(x.calls.find(c=>c.operation==='release').input.deviceId,'d_'+ 'a'.repeat(64));assert.match(x.pane.textContent,/0 \/ 3/);}finally{x.dom.window.close();}
});
test('service errors remain plain text and failed login clears password input',async()=>{
 const x=setup();try{await x.ui.open();x.hook(op=>{if(op==='login')throw new Error('<img src=x onerror=alert(1)>');});x.field('账户邮箱').value='person@example.test';x.field('账户密码').value='example-long-password';await submit(x);assert.match(x.pane.querySelector('.lp-error').textContent,/<img/);assert.equal(x.pane.querySelector('.lp-error img'),null);assert.equal(x.field('账户密码').value,'');}finally{x.dom.window.close();}
});
test('failed automatic activation retains the successful login and shows its error above the form',async()=>{
 const x=setup();try{await x.ui.open();x.hook(op=>{if(op==='login'){const value={configured:true,version:'0.4.6-beta.1',hasCredential:false,localLicense:{canUsePro:false},authenticated:true,account:{id:'acct_'+'b'.repeat(32),email:'person@example.test',seatLimit:3,seatsUsed:0,devices:[],entitlement:{subscription:{active:true}}}};x.status(value);return value;}if(op==='activate')throw new Error('设备身份签名无效');});x.field('账户邮箱').value='person@example.test';x.field('账户密码').value='example-long-password';await submit(x);assert.match(x.pane.querySelector('dl').textContent,/person@example.test/);assert(x.pane.querySelector('form').hidden);const failure=x.pane.querySelector('.lp-error');assert.match(failure.textContent,/账户已登录，Pro 激活未完成.*设备身份签名无效/);assert(failure.compareDocumentPosition(x.pane.querySelector('form'))&x.w.Node.DOCUMENT_POSITION_FOLLOWING);assert(x.notices.some(n=>n[0].includes('设备身份签名无效')));}finally{x.dom.window.close();}
});
test('email outage disables code delivery while preserving login and recovery-key paths',async()=>{
 const x=setup();try{x.hook(op=>op==='metadata'?{emailConfigured:false}:undefined);await x.ui.open();await click(x,'注册账户');assert(x.button('发送验证码').disabled);await click(x,'找回密码');const type=x.field('找回方式');type.value='key';type.dispatchEvent(new x.w.Event('change'));assert.equal(x.field('账户恢复密钥').closest('label').hidden,false);assert.equal(x.button('重设密码并登录').disabled,false);assert.equal(x.calls.filter(c=>c.operation==='code').length,0);}finally{x.dom.window.close();}
});
test('logout reports unconfirmed remote expiry and does not hide retained local Pro rights',async()=>{
 const x=setup();try{x.status({authenticated:true,hasCredential:true,localLicense:{canUsePro:true,access:'fallback',fallbackFeatureVersion:'1.0'},account:{email:'person@example.test',seatLimit:3,seatsUsed:0,devices:[]}});await x.ui.open();await click(x,'退出账户');assert.match(x.pane.querySelector('[role="status"]').textContent,/服务端退出未确认/);assert.match(x.pane.querySelector('dl').textContent,/当前版本可用/);assert.equal(x.pane.querySelector('form').hidden,false);}finally{x.dom.window.close();}
});

test('offline recovery remains usable without login when metadata cannot be reached and never starts a trial or PC synchronization',async()=>{
 const x=setup();try{x.hook(op=>{if(op==='metadata')throw new Error('网络暂不可用');});await x.ui.open();assert.equal(x.field('本机离线许可或许可备份').disabled,false);assert.equal(x.button('验证并恢复到本机').disabled,true);const text=x.field('本机离线许可或许可备份');text.value='lp2.fixture.example.signature';text.dispatchEvent(new x.w.Event('input'));await click(x,'验证并恢复到本机');assert.equal(x.calls.find(c=>c.operation==='import').input.text,'lp2.fixture.example.signature');assert.equal(text.value,'');assert.match(x.pane.querySelector('[role="status"]').textContent,/未联系授权服务/);assert.equal(x.syncs(),0);assert.equal(x.calls.filter(c=>['trial','activate','refresh','login'].includes(c.operation)).length,0);assert.equal(x.button('复制本机许可备份').disabled,false);}finally{x.dom.window.close();}
});
test('failed offline import keeps the pasted content for correction and does not claim saved success',async()=>{
 const x=setup();try{await x.ui.open();x.hook(op=>{if(op==='import')throw new Error('授权修订过旧');});const text=x.field('本机离线许可或许可备份');text.value='old-credential';text.dispatchEvent(new x.w.Event('input'));await click(x,'验证并恢复到本机');assert.equal(text.value,'old-credential');assert.match(x.pane.querySelector('.lp-error').textContent,/授权修订过旧/);assert(!x.pane.querySelector('[role="status"]').textContent.includes('已验证并安全保存'));assert.equal(x.syncs(),0);}finally{x.dom.window.close();}
});
test('copying the local backup uses only the explicit native clipboard action and reports copy failures honestly',async()=>{
 const x=setup();try{x.status({hasCredential:true});await x.ui.open();await click(x,'复制本机许可备份');assert.equal(x.copied.length,1);assert.equal(JSON.parse(x.copied[0]).type,'launchpad-license-backup');assert.equal(x.calls.filter(c=>['trial','activate','refresh'].includes(c.operation)).length,0);}finally{x.dom.window.close();}
 const failed=setup({copy:async()=>{throw new Error('剪贴板保存未确认');}});try{failed.status({hasCredential:true});await failed.ui.open();await click(failed,'复制本机许可备份');assert.match(failed.pane.querySelector('.lp-error').textContent,/未确认/);assert.equal(failed.notices.length,1);assert.equal(failed.notices[0][1],'error');}finally{failed.dom.window.close();}
});

test('account-only prelaunch exposes login and registration while hiding unavailable Pro actions and retaining payment closure',async()=>{
 const x=setup();try{x.status({licenseConfigured:false,version:'0.4.6-beta.1'});await x.ui.open();assert.equal(x.pane.querySelector('form').hidden,false);assert.match(x.pane.querySelector('[role="status"]').textContent,/注册、登录和找回已开放/);for(const label of ['开始 7 天试用','激活或恢复本机授权','联网刷新本机授权','同步授权到当前电脑'])assert(x.button(label).hidden);assert(x.pane.querySelector('.lp-account-offline').hidden);assert.match(x.pane.textContent,/购买暂未开放/);await click(x,'注册账户');assert.equal(x.button('发送验证码').disabled,false);}finally{x.dom.window.close();}
});

test('an eligible manual subscription activates on account refresh without a trial, while recovery acknowledgment is required first',async()=>{
 const account={id:'acct_'+'b'.repeat(32),email:'person@example.test',seatLimit:3,seatsUsed:0,devices:[],entitlement:{subscription:{active:true,plan:'monthly',endsAt:'2099-02-01T00:00:00.000Z'},manualSubscription:{active:true}}};
 const x=setup();try{x.status({authenticated:true,licenseConfigured:true,version:'0.4.6-beta.1',account});await x.ui.open();assert.equal(x.calls.filter(c=>c.operation==='activate').length,1);assert.equal(x.calls.filter(c=>c.operation==='trial').length,0);assert.equal(x.syncs(),1);assert.match(x.pane.textContent,/后台授予（非付款）/);}finally{x.dom.window.close();}
 const pending=setup();try{pending.status({authenticated:true,licenseConfigured:true,account,recoveryKey:'R'.repeat(43)});await pending.ui.open();assert.equal(pending.calls.filter(c=>c.operation==='activate').length,0);const ack=pending.pane.querySelector('.lp-account-ack input');ack.checked=true;ack.dispatchEvent(new pending.w.Event('change'));await click(pending,'确认已保存恢复密钥');assert.equal(pending.calls.filter(c=>c.operation==='activate').length,1);}finally{pending.dom.window.close();}
});
test('connecting a paired computer synchronizes a saved credential once and retries a changed revision',async()=>{
 const target={id:'pc-test',address:'https://pc.test',token:'pair-token'};let credential='lp2.fixture.first.signature';
 const x=setup({connectedTarget:()=>target});try{x.status({hasCredential:true});x.hook(op=>op==='bundle'?{credential,revocations:[]}:undefined);await x.ui.syncConnected();await x.ui.syncConnected();assert.equal(x.syncs(),1);credential='lp2.fixture.second.signature';await x.ui.syncConnected();assert.equal(x.syncs(),2);assert.equal(x.calls.filter(c=>['trial','activate'].includes(c.operation)).length,0);}finally{x.dom.window.close();}
});

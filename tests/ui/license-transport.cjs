const {test}=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const {JSDOM}=require('jsdom'), {generateKeyPairSync,sign,createHash}=require('node:crypto');
const canonical=value=>value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}), publicKey=keys.publicKey.export({format:'jwk'}), controllerId='d_'+createHash('sha256').update(canonical(publicKey)).digest('hex');
function setup() {
  const dom=new JSDOM('',{url:'https://launchpad.local',runScripts:'outside-only'}), w=dom.window; w.TextEncoder=TextEncoder;
  for(const file of ['transfer-core.js','license-transport.js']) w.eval(fs.readFileSync(path.resolve(__dirname,'../../web',file),'utf8'));
  const target={id:'a'.repeat(24),deviceId:'b'.repeat(16),token:'paired-token',address:'http://127.0.0.1:43120'}, calls=[], nativeCalls=[];
  let suspended=false,demo=false,clock=Date.now(),nativeHook,apiHook,sessions=0;
  const rawApi=async(endpoint,method,input,captured)=>{
    calls.push({endpoint,method,input,captured}); const result=await apiHook?.(endpoint,method,input,captured);if(result!==undefined)return result;
    if(endpoint==='license')return {configured:true,controllerId,deviceSessionRequired:true,sessionProofSupported:true,canUsePro:false};
    if(endpoint==='license/session/challenge')return {schema:1,purpose:'launchpad-license-session',issuer:target.id,id:'session-proof_'+'a'.repeat(32),action:'connect',deviceId:controllerId,pairingId:target.deviceId,nonce:'A'.repeat(43),expiresAt:new Date(clock+300000).toISOString()};
    if(endpoint==='license/session')return {sessionId:'session_'+ (++sessions).toString(16).padStart(32,'0'),issuer:target.id,deviceId:controllerId,pairingId:target.deviceId,expiresAt:new Date(clock+900000).toISOString(),serverTime:new Date(clock).toISOString()};
    if(endpoint==='license/pro-request')return {ok:true,value:{canUsePro:true,accepted:true}};
    return {free:true};
  };
  const licenseIdentity=async(operation,input)=>{
    nativeCalls.push({operation,input});const result=await nativeHook?.(operation,input);if(result!==undefined)return result;
    if(operation==='public')return {publicKey,deviceId:controllerId};
    return {signature:sign('sha256',Buffer.from('launchpad-license-device/v1\n'+canonical(input)),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};
  };
  const ui=w.createLaunchpadProTransport({rawApi,licenseIdentity,isDemo:()=>demo,isSuspended:()=>suspended,now:()=>clock});
  return {ui,dom,target,calls,nativeCalls,api:fn=>{apiHook=fn;},native:fn=>{nativeHook=fn;},suspend:()=>{suspended=true;ui.clear();},demo:()=>{demo=true;ui.clear();},advance:ms=>{clock+=ms;},request:(endpoint='license',method='GET',input)=>ui.request(endpoint,method,input,target)};
}

test('Pro reads and mutations share one handshake but every request has a distinct key signature',async()=>{
  const x=setup();try{
    assert.equal((await x.request()).canUsePro,true); await x.request('scene-jobs','POST',{name:'场景',steps:[1]});
    assert.equal(x.calls.filter(c=>c.endpoint==='license/session').length,1);
    const signed=x.calls.filter(c=>c.endpoint==='license/pro-request'); assert.equal(signed.length,2);assert.notEqual(signed[0].input.proof.payload.nonce,signed[1].input.proof.payload.nonce);
    const request=signed[1].input;assert.equal(request.request.body,'{"name":"场景","steps":[1]}');assert.equal(request.proof.payload.bodyHash,createHash('sha256').update(request.request.body).digest('hex'));
    const {verifyDeviceProof}=await import('../../agent/device-proof.mjs');assert(verifyDeviceProof(request.proof.payload,publicKey,request.proof.signature));
    assert(!x.calls.some(c=>c.endpoint==='scene-jobs'));assert(!JSON.stringify(x.target).includes('session_'));
  }finally{x.dom.window.close();}
});
test('concurrent Pro reads coalesce only the handshake, never reuse a signed request',async()=>{
  const x=setup();try{await Promise.all([x.request(),x.request(),x.request()]);assert.equal(x.calls.filter(c=>c.endpoint==='license/session').length,1);assert.equal(new Set(x.calls.filter(c=>c.endpoint==='license/pro-request').map(c=>c.input.proof.payload.nonce)).size,3);}finally{x.dom.window.close();}
});
test('copied pairing configuration cannot borrow an existing license with another device key',async()=>{
  const x=setup();x.native(op=>op==='public'?{publicKey,deviceId:'d_'+ '0'.repeat(64)}:undefined);
  try{await assert.rejects(x.request(),/安全身份不匹配/);assert.equal(x.calls.length,1);assert.equal(x.nativeCalls.length,1);}finally{x.dom.window.close();}
});
test('session expiry may renew a read once but never automatically repeats a mutation',async()=>{
  const x=setup();let rejected=false;x.api((endpoint,method,input)=>{if(endpoint==='license/pro-request'&&!rejected){rejected=true;return {ok:false,code:'PRO_SESSION_REQUIRED',error:'expired'};}});
  try{assert.equal((await x.request()).canUsePro,true);assert.equal(x.calls.filter(c=>c.endpoint==='license/pro-request').length,2);assert.equal(x.calls.filter(c=>c.endpoint==='license/session').length,2);
    x.api(endpoint=>endpoint==='license/pro-request'?{ok:false,code:'PRO_SESSION_REQUIRED',error:'expired'}:undefined);
    const count=x.calls.filter(c=>c.endpoint==='license/pro-request').length;await assert.rejects(x.request('scene-jobs','POST',{jobId:'kept-id'}),/expired/);assert.equal(x.calls.filter(c=>c.endpoint==='license/pro-request').length,count+1);
  }finally{x.dom.window.close();}
});
test('lost mutation responses and replay errors produce no automatic duplicate operation',async()=>{
  const x=setup();try{
    x.api(endpoint=>{if(endpoint==='license/pro-request')throw new Error('response lost');});await assert.rejects(x.request('scene-jobs','POST',{}),/response lost/);assert.equal(x.calls.filter(c=>c.endpoint==='license/pro-request').length,1);
    x.api(endpoint=>endpoint==='license/pro-request'?{ok:false,code:'PRO_REQUEST_REPLAY',error:'already received'}:undefined);await assert.rejects(x.request(),/already received/);assert.equal(x.calls.filter(c=>c.endpoint==='license/pro-request').length,2);
  }finally{x.dom.window.close();}
});
test('stop, pause, receipt queries, history and existing free control do not use a Pro session',async()=>{
  const x=setup();try{const id='a'.repeat(32);for(const [endpoint,method,input] of [['scene-jobs/'+id,'POST',{action:'stop'}],['scene-jobs/'+id,'POST',{action:'pause'}],['scene-jobs/'+id,'POST',{action:'reconcile'}],['scene-jobs','GET'],['scene-history','GET'],['scene-jobs/cancel','POST',{}],['scene-grants/'+id,'DELETE'],['execute','POST',{}]])await x.request(endpoint,method,input);assert.equal(x.nativeCalls.length,0);assert.equal(x.calls.length,8);}finally{x.dom.window.close();}
});
test('backgrounding, demo transitions and changed connections cancel unsigned pending mutations',async()=>{
  for(const action of ['suspend','demo','connection']){
    const x=setup();let release;x.native(op=>op==='public'?new Promise(resolve=>{release=()=>resolve({publicKey,deviceId:controllerId});}):undefined);
    try{const pending=x.request('scene-jobs','POST',{});for(let i=0;i<10&&!release;i++)await Promise.resolve();if(action==='connection')x.target.token='changed';else x[action]();release();await assert.rejects(pending,/已改变/);assert(!x.calls.some(c=>c.endpoint==='license/pro-request'));}finally{x.dom.window.close();}
  }
});
test('unconfigured and legacy installs keep their existing behavior; session cache is not persisted',async()=>{
  const x=setup();try{x.api(endpoint=>endpoint==='license'?{configured:false,canUsePro:false}:undefined);assert.equal((await x.request()).canUsePro,false);assert.equal(x.nativeCalls.length,0);
    x.api(endpoint=>endpoint==='license'?{configured:true,canUsePro:true}:undefined);assert.equal((await x.request()).canUsePro,true);assert.equal(x.nativeCalls.length,0);
  }finally{x.dom.window.close();}
});

test('demo mode rejects real licensing and paid requests before any network or native operation',async()=>{
  const x=setup();try{x.demo();for(const [endpoint,method,input] of [['license','GET'],['license','POST',{credential:'kept'}],['license/session/challenge','POST',{}],['scene-jobs','POST',{}]])await assert.rejects(x.request(endpoint,method,input),/演示模式/);assert.equal(x.calls.length,0);assert.equal(x.nativeCalls.length,0);}finally{x.dom.window.close();}
});

test('a mutation captures its reviewed body before asynchronous identity checks',async()=>{
  const x=setup();let release;x.api(endpoint=>endpoint==='license'?new Promise(resolve=>{release=()=>resolve({configured:true,controllerId,deviceSessionRequired:true,sessionProofSupported:true});}):undefined);
  try{const body={scene:{name:'reviewed'}},pending=x.request('scene-jobs','POST',body);body.scene.name='changed-later';release();await pending;const signed=x.calls.find(c=>c.endpoint==='license/pro-request');assert.equal(JSON.parse(signed.input.request.body).scene.name,'reviewed');}finally{x.dom.window.close();}
});

test('real UI transport and HTTP agent execute one proved lp2 job, recover lost responses and reject copied identity state',async()=>{
  const {mkdtemp,rm}=require('node:fs/promises'),os=require('node:os');
  const {createAgent}=await import('../../agent/server.mjs'),{signLicense}=await import('../../agent/test/fixtures/test-issuer.mjs');
  const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-pro-transport-')),issuer=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),x=setup(),launched=[];let agent;
  const iso=milliseconds=>new Date(milliseconds).toISOString(),at=Date.now(),signPayload=payload=>sign('sha256',Buffer.from('launchpad-license-device/v1\n'+canonical(payload)),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
  try{
    agent=await createAgent({dataDir:dir,discovery:false,pairCode:'123456',licensePublicKeys:{fixture:issuer.publicKey},licenseVersion:'1.0.0',licenseNow:()=>iso(at),
      platform:{system:{os:'test',name:'Mock PC'},actions:[],getAudio:async()=>({available:false}),listInstalledApps:async()=>[{id:'editor',name:'Editor',target:'/mock/Editor.app'}],launchApp:async app=>{launched.push(app.id);return {mode:'launched'};}}});await new Promise(resolve=>agent.server.listen(0,'127.0.0.1',resolve));
    const address='http://127.0.0.1:'+agent.server.address().port;
    const raw=async(endpoint,method='GET',input,target=x.target)=>{const response=await fetch(address+'/api/'+endpoint,{method,headers:{'Content-Type':'application/json',...(target.token?{Authorization:'Bearer '+target.token}:{})},body:input===undefined?undefined:JSON.stringify(input)});const result=await response.json();if(!response.ok)throw new Error(result.error);return result;};
    const paired=await raw('pair','POST',{code:'123456'},{token:''});Object.assign(x.target,{...paired,address});
    x.api(raw);const credential=signLicense({claims:{schema:2,product:'launchpad-pro',licenseId:'fixture-license',subjectId:'fixture-account',deviceId:controllerId,issuedAt:iso(at),subscriptionUntil:iso(at+86400000),trialUntil:null,fallbackFeatureVersion:'1.0',leaseUntil:iso(at+86400000),revision:1,deviceStatus:'active',changeReason:'issued'},privateKey:issuer.privateKey,keyId:'fixture'});
    const challenge=await x.request('license/challenge','POST',{publicKey,credential});await x.request('license','POST',{controllerId,credential,challengeId:challenge.id,signature:signPayload(challenge)});
    assert.equal((await raw('license')).canUsePro,false);assert.equal((await x.request()).canUsePro,true);
    const body={jobId:'a'.repeat(32),requestId:'same-durable-start-request',scene:{id:'work',name:'Work',steps:[{type:'launch',hostId:paired.id,value:'editor'}]}};
    let lost=false;x.api(async(endpoint,method,input,target)=>{const result=await raw(endpoint,method,input,target);if(endpoint==='license/pro-request'&&input.request.route==='/api/scene-jobs'&&!lost){lost=true;throw new Error('response lost after acceptance');}return result;});
    await assert.rejects(x.request('scene-jobs','POST',body),/response lost/);
    for(let i=0;i<100&&launched.length!==1;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.deepEqual(launched,['editor']);
    const jobs=await x.request('scene-jobs','GET');assert.equal(jobs.jobs.length,1);assert.equal(jobs.jobs[0].id,body.jobId);
    assert.equal(x.calls.filter(c=>c.endpoint==='license/pro-request'&&c.input.request.route==='/api/scene-jobs').length,1,'no automatic mutation retry');
    await x.request('scene-jobs','POST',body);assert.deepEqual(launched,['editor'],'manual retry of the durable job ID returns the existing task');
    x.ui.clear();x.native(op=>op==='public'?{publicKey,deviceId:'d_'+ '0'.repeat(64)}:undefined);await assert.rejects(x.request(),/安全身份不匹配/);
  }finally{await agent?.close();x.dom.window.close();await rm(dir,{recursive:true,force:true});}
});

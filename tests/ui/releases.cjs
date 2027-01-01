const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const base=path.resolve(__dirname,'../../web'),deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {resolve,promise};};
async function fixture(run){
 const data=await import('../../agent/test/fixtures/release-fixture.mjs'),{verifyReleaseCatalog}=await import('../../agent/release-catalog.mjs');
 let record=null,ready=null,current=data.signed(),configured=true,failSave=false,suspended=false,demo=false,clock=Date.parse(data.at),hook,minRevision=0;
 const calls=[],inputs=[],windows=[],settings={schema:1,minimumRevision:1,configured:true,serviceOrigin:'https://license.example.test',allowedDownloadOrigins:data.allowedOrigins,platform:'android-universal',version:'2.0.0',build:200,signerSha256:'a'.repeat(64)};
 const bridge=async(operation,input)=>{
  calls.push(operation);inputs.push({operation,input:structuredClone(input)});const injected=await hook?.(operation,input);if(injected!==undefined)return injected;
  if(operation==='config')return {...settings,configured};if(operation==='read')return {record:structuredClone(record)};
  if(operation==='fetch')return {status:200,body:{configured:true,catalog:current}};
  if(operation==='prepared')return {prepared:structuredClone(ready)};
  if(operation==='download'){const descriptor=data.verified().releases.find(release=>release.version===input.version).artifacts[0];ready={id:'d'.repeat(32),version:input.version,build:descriptor.build,size:descriptor.size,verified:true,installed:false};return structuredClone(ready);}
  if(operation==='install')return {handedToSystem:true,installed:false};
  if(operation==='installSettings')return {openedSettings:true,installed:false};
  if(operation==='discard'){ready=null;return {ok:true};}
  if(operation==='cancel')return {ok:true};
  if(operation==='accept'){
   const value=verifyReleaseCatalog({token:input.catalog,publicKeys:data.publicKeys,allowedOrigins:settings.allowedDownloadOrigins,at:new Date(Math.max(clock,record?Date.parse(record.clockFloor):0)).toISOString(),minRevision});minRevision=value.revision;
   if(failSave)throw new Error('fixture save failure');const hash=createHash('sha256').update(Buffer.from(input.catalog.split('.')[2],'base64url')).digest('hex');
   record={schema:1,revision:value.revision,contentHash:hash,generatedAt:value.generatedAt,clockFloor:new Date(clock).toISOString(),catalog:input.catalog};return {record:structuredClone(record)};
  }throw new Error('unexpected operation');
 };
 function start(){const dom=new JSDOM('<div id="root"><button data-pref="about">关于</button><div data-pref-pane="about"></div></div>',{url:'https://launchpad.local',runScripts:'outside-only'}),w=dom.window;windows.push(dom);w.TextDecoder=TextDecoder;for(const file of ['transfer-core.js','license-core.js','release-core.js','release-client.js','release-ui.js'])w.eval(fs.readFileSync(path.join(base,file),'utf8'));const client=w.createLaunchpadReleaseClient({bridge,localLicense:async()=>({access:'fallback',fallbackFeatureVersion:'1.0'}),isDemo:()=>demo,isSuspended:()=>suspended,now:()=>clock});return {dom,w,client};}
 try{await run({...start(),start,data,calls,inputs,bridge,settings,getRecord:()=>structuredClone(record),setRecord:value=>record=structuredClone(value),setCatalog:value=>current=value,setConfigured:value=>configured=value,setFail:value=>failSave=value,setHook:value=>hook=value,setDemo:value=>demo=value,setClock:value=>clock=Date.parse(value),suspend(){suspended=true;},resume(){suspended=false;}});}finally{for(const dom of windows)dom.window.close();}
}
test('catalog is not used until native verification and confirmed persistence complete',async()=>fixture(async x=>{
 const entered=deferred(),gate=deferred();x.setHook(async op=>{if(op==='accept'){entered.resolve();await gate.promise;}});
 const pending=x.client.run('refresh');await entered.promise;assert.equal(x.getRecord(),null);gate.resolve();const status=await pending;
 assert.equal(status.revision,7);assert.equal(status.recommendation.pro.release.version,'1.0.3');assert.equal(status.recommendation.latest.release.version,'2.0.0');assert.deepEqual(x.calls,['config','read','fetch','accept']);
 assert.equal(x.getRecord().revision,7);assert.equal(JSON.stringify(x.getRecord()).includes('licenseId'),false);
}));
test('failed confirmed save keeps a memory floor and prevents an older response from being accepted',async()=>fixture(async x=>{
 x.setFail(true);await assert.rejects(x.client.run('refresh'),/save failure/);assert.equal(x.getRecord(),null);x.setFail(false);
 const older=x.data.catalog();older.revision=6;x.setCatalog(x.data.signed(older));await assert.rejects(x.client.run('refresh'),/修订/);assert.equal(x.getRecord(),null);
 x.setCatalog(x.data.signed());assert.equal((await x.client.run('refresh')).revision,7);
}));
test('reload uses a reverified cache without network; expiration retains the record and does not claim an available update',async()=>fixture(async x=>{
 await x.client.run('refresh');x.calls.length=0;const reloaded=x.start().client;assert.equal((await reloaded.run('status')).revision,7);assert(!x.calls.includes('fetch'));
 x.setClock('2027-02-24T00:00:00.000Z');const status=await reloaded.run('status');assert.equal(status.catalog,null);assert.match(status.error,/过期/);assert.equal(x.getRecord().revision,7);
}));
test('unknown roots, altered bytes and malformed native confirmation never produce usable metadata',async()=>fixture(async x=>{
 const parts=x.data.signed().split('.');parts[1]='unknown';x.setCatalog(parts.join('.'));await assert.rejects(x.client.run('refresh'),/来源未知/);assert.equal(x.getRecord(),null);
 x.setCatalog(x.data.signed());x.setHook(op=>op==='accept'?{record:null}:undefined);await assert.rejects(x.client.run('refresh'),/记录/);
}));
test('configuration changes can replace an old CDN without dropping the saved revision floor',async()=>fixture(async x=>{
 await x.client.run('refresh');x.settings.allowedDownloadOrigins=['https://new-downloads.example.test'];
 const next=x.data.catalog();next.revision=8;for(const release of next.releases)for(const artifact of release.artifacts)artifact.url=artifact.url.replace(x.data.allowedOrigins[0],x.settings.allowedDownloadOrigins[0]);
 const {signReleaseCatalog}=await import('../../agent/test/fixtures/test-issuer.mjs');x.setCatalog(signReleaseCatalog({catalog:next,privateKey:x.data.releaseKeys.privateKey,keyId:'release-test',allowedOrigins:x.settings.allowedDownloadOrigins}));
 const changed=x.start().client;assert.equal((await changed.run('refresh')).revision,8);assert.equal(x.getRecord().revision,8);
}));
test('suspension or demo entry discards a pending response; unconfigured clients make no network or storage calls',async()=>fixture(async x=>{
 x.setConfigured(false);assert.equal((await x.client.run('status')).configured,false);assert.deepEqual(x.calls,['config']);
 x.setConfigured(true);const client=x.start().client,entered=deferred(),gate=deferred();x.setHook(async op=>{if(op==='fetch'){entered.resolve();await gate.promise;}});
 const pending=client.run('refresh');await entered.promise;x.suspend();client.suspend();gate.resolve();await assert.rejects(pending,/暂停/);assert.equal(x.getRecord(),null);
 x.resume();x.setDemo(true);const before=x.calls.length;await assert.rejects(client.run('status'),/暂停/);assert.equal(x.calls.length,before);
}));
test('the About pane shows verified branch matches and does not offer an unverified installer link',async()=>fixture(async x=>{
 const pane=x.w.createLaunchpadReleasePane({root:x.w.document.querySelector('#root'),client:x.client,supported:true,isDemo:()=>false});await pane.refresh('refresh');
 const card=x.w.document.querySelector('.lp-release-card');assert.match(card.textContent,/1\.0\.3/);assert.match(card.textContent,/目录已验签并保存/);assert.match(card.textContent,/暂未开放安装包下载/);assert.equal(card.querySelector('a[href]'),null);
 x.setConfigured(false);const other=x.start();const unavailable=other.w.createLaunchpadReleasePane({root:other.w.document.querySelector('#root'),client:other.client,supported:true,isDemo:()=>false});await unavailable.refresh();assert.match(other.w.document.querySelector('.lp-release-card').textContent,/尚未配置/);assert.equal(other.w.document.querySelector('.lp-release-card button').disabled,true);
}));
test('a transient initial read failure keeps a manual retry available; bundled minimum revision rejects older metadata',async()=>fixture(async x=>{
 let failed=false;x.setHook(op=>{if(op==='config'&&!failed){failed=true;throw new Error('fixture transient native read');}});
 const pane=x.w.createLaunchpadReleasePane({root:x.w.document.querySelector('#root'),client:x.client,supported:true,isDemo:()=>false});await pane.refresh();
 assert.equal(x.w.document.querySelector('.lp-release-card button').disabled,false);await pane.refresh('refresh');assert.equal(x.getRecord().revision,7);
 x.settings.minimumRevision=8;const newer=x.start().client;await assert.rejects(newer.run('refresh'),/修订/);assert.equal(x.getRecord().revision,7);
}));
test('the actual iOS adapter uses the separate public-catalog operation and propagates confirmation errors',async()=>{
 const dom=new JSDOM('',{url:'https://launchpad.local',runScripts:'outside-only'}),w=dom.window,calls=[];
 w.webkit={messageHandlers:{launchpad:{postMessage:message=>{calls.push(message);queueMicrotask(()=>w.IOSLocal.resolve(message.id,message.operation==='config'?{configured:false}:null,message.operation==='accept'?'fixture native save failure':null));}}}};
 try{w.eval(fs.readFileSync(path.resolve(__dirname,'../../ios/IOSBridge.js'),'utf8'));assert.equal((await w.LaunchpadNative.releaseCatalog('config')).configured,false);await assert.rejects(w.LaunchpadNative.releaseCatalog('accept',{catalog:'public-fixture'}),/native save failure/);assert(calls.every(call=>call.op==='releaseCatalog'));assert.deepEqual(JSON.parse(calls[1].json),{catalog:'public-fixture'});}finally{w.close();}
});
test('download requests contain only a verified listed version, and a prepared package is not an installation success',async()=>fixture(async x=>{
 x.settings.downloadSupported=true;await assert.rejects(x.client.run('download',{version:'1.0.3'}),/目录/);await x.client.run('refresh');
 const result=await x.client.run('download',{version:'1.0.3',url:'https://evil.example.test/app.apk',sha256:'untrusted'});
 assert.equal(result.prepared.version,'1.0.3');assert.equal(result.prepared.installed,false);assert.deepEqual(x.inputs.find(row=>row.operation==='download').input,{version:'1.0.3'});
 const install=await x.client.run('install',{id:result.prepared.id});assert.equal(install.installed,false);assert.equal(install.handedToSystem,true);
 x.setHook(op=>op==='install'?{installed:true,handedToSystem:true}:undefined);await assert.rejects(x.client.run('install',{id:result.prepared.id}),/未确认/);
}));
test('a store channel or incompatible build cannot send a native download request',async()=>fixture(async x=>{
 await x.client.run('refresh');await assert.rejects(x.client.run('download',{version:'1.0.3'}),/安装渠道/);assert(!x.calls.includes('download'));
 x.settings.downloadSupported=true;x.settings.build=220;const current=x.start().client;await current.run('status');await assert.rejects(current.run('download',{version:'1.0.3'}),/构建号或签名/);assert(!x.calls.includes('download'));
}));
test('opening install settings never automatically requests an installation',async()=>fixture(async x=>{
 x.settings.downloadSupported=true;await x.client.run('refresh');const status=await x.client.run('download',{version:'1.0.3'}),before=x.calls.length;
 assert.equal((await x.client.run('installSettings',{id:status.prepared.id})).openedSettings,true);assert.deepEqual(x.calls.slice(before),['installSettings']);
 await assert.rejects(x.client.run('install',{id:'e'.repeat(32)}),/重新读取/);
}));
test('cancel bypasses the long download queue and discards its eventual stale receipt',async()=>fixture(async x=>{
 x.settings.downloadSupported=true;await x.client.run('refresh');const entered=deferred(),gate=deferred();x.setHook(async op=>{if(op==='download'){entered.resolve();await gate.promise;return {id:'d'.repeat(32),version:'1.0.3',build:220,size:x.data.bytes.length,verified:true,installed:false};}});
 const pending=x.client.run('download',{version:'1.0.3'});await entered.promise;await x.client.cancel();assert(x.calls.includes('cancel'));gate.resolve();await assert.rejects(pending,/暂停/);assert.equal((await x.client.run('status')).prepared,null);
}));
test('the download page offers explicit system handoff and never displays installation success',async()=>fixture(async x=>{
 x.settings.downloadSupported=true;x.settings.canInstallPackages=false;const pane=x.w.createLaunchpadReleasePane({root:x.w.document.querySelector('#root'),client:x.client,supported:true,isDemo:()=>false});await pane.refresh('refresh');
 const button=text=>[...x.w.document.querySelectorAll('.lp-release-card button')].find(button=>button.textContent===text),until=async check=>{for(let i=0;i<100;i++){if(check())return;await new Promise(done=>setTimeout(done,2));}throw new Error('download page did not settle');};
 button('下载回退版 1.0.3').click();await until(()=>!!button('允许此来源安装'));assert(!button('允许此来源安装').disabled);button('允许此来源安装').click();await until(()=>x.calls.includes('installSettings'));assert(!x.calls.includes('install'));
 const card=x.w.document.querySelector('.lp-release-card');assert(!card.textContent.includes('安装成功'));assert.match(card.textContent,/系统/);
}));

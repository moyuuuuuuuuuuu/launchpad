// Real TLS, lp2 credentials and per-request device signatures; OS actions are isolated substitutes.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {generateKeyPairSync,sign,randomBytes} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import os from 'node:os';
import {createAgent} from '../../agent/server.mjs';
import {createPinnedHttpsAgent} from '../../agent/tls-identity.mjs';
import { signLicense } from '../../agent/test/fixtures/test-issuer.mjs';
import {deviceId,proofBytes} from '../../agent/device-proof.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),require=createRequire(path.join(root,'tests/ui/package.json')),{JSDOM}=require('jsdom');
const html=await readFile(path.join(root,'web/index.html'),'utf8'),sources=await Promise.all(['transfer-core.js','license-transport.js','workspace-core.js','template-core.js','templates.js'].map(file=>readFile(path.join(root,'web',file),'utf8')));
const issuedAt='2027-01-10T00:00:00.000Z',until='2027-02-10T00:00:00.000Z',after='2027-02-11T00:00:00.000Z';
async function fixture(kind,fn){
 const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-pro-acceptance-')),issuer=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),device=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),publicKey=device.publicKey.export({format:'jwk'}),controllerId=deviceId(publicKey),calls=[];
 let agent,tls,dom,clock=Date.parse(issuedAt),version=kind==='newer'?'1.1.0':kind==='beta'?'1.0.0-beta.1':'1.0.4';
 const signature=value=>sign('sha256',proofBytes(value),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 try{
  agent=await createAgent({transport:'https',dataDir:dir,discovery:false,pairCode:'123456',licenseVersion:version,licenseNow:()=>new Date(clock).toISOString(),licenseProofNow:()=>clock,licensePublicKeys:{fixture:issuer.publicKey},
   platform:{system:{os:'test',name:'Isolated acceptance PC'},actions:['lock'],getAudio:async()=>({available:false}),listInstalledApps:async()=>[{id:'editor',name:'Editor',target:'/fixture/Editor.app',kind:'path'}],launchApp:async app=>{calls.push(app.id);return {mode:'launched'};},performAction:async action=>{calls.push(action);return {ok:true};}}});
  await new Promise(done=>agent.server.listen(0,'127.0.0.1',done));tls=createPinnedHttpsAgent({certificate:agent.transport.certificate,publicKey:agent.info().publicKey,hostId:agent.info().id});
  const wire=async(route,method='GET',body,token)=>new Promise((resolve,reject)=>{const input=body===undefined?undefined:JSON.stringify(body),request=https.request('https://127.0.0.1:'+agent.server.address().port+'/api/'+route,{agent:tls,method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})}},response=>{const chunks=[];response.on('data',chunk=>chunks.push(chunk));response.on('end',()=>{try{const value=JSON.parse(Buffer.concat(chunks));if(response.statusCode!==200)throw Object.assign(new Error(value.error||'HTTP '+response.statusCode),{status:response.statusCode});resolve(value);}catch(error){reject(error);}});});request.setTimeout(5000,()=>request.destroy(new Error('Acceptance request timeout')));request.on('error',reject);request.end(input);});
  const paired=await wire('pair','POST',{code:'123456'}),target={...paired,address:'https://127.0.0.1:'+agent.server.address().port,name:'Acceptance PC',apps:[]};
  const restore=async extra=>{const claims={schema:2,product:'launchpad-pro',licenseId:'acceptance-license',subjectId:'acceptance-account',deviceId:controllerId,issuedAt,subscriptionUntil:kind==='trial'?null:until,trialUntil:kind==='trial'?'2027-01-17T00:00:00.000Z':null,fallbackFeatureVersion:['fallback','newer'].includes(kind)?'1.0':null,leaseUntil:kind==='trial'?'2027-01-17T00:00:00.000Z':'2027-02-08T00:00:00.000Z',revision:1,deviceStatus:'active',changeReason:'issued',...extra};
   const credential=signLicense({claims,privateKey:issuer.privateKey,keyId:'fixture'}),challenge=await wire('license/challenge','POST',{publicKey,credential},paired.token);return wire('license','POST',{controllerId,credential,challengeId:challenge.id,signature:signature(challenge)},paired.token);
  };
  if(kind!=='free')await restore();if(['expired','fallback','newer'].includes(kind))clock=Date.parse(after);if(kind==='revoked')await restore({revision:2,deviceStatus:'revoked',changeReason:'seat-release'});
  dom=new JSDOM(html,{url:'https://launchpad.local',runScripts:'outside-only',pretendToBeVisual:true});const w=dom.window;w.TextEncoder=TextEncoder;sources.forEach(source=>w.eval(source));
  const transport=w.createLaunchpadProTransport({rawApi:(route,method,body)=>wire(route,method,body,paired.token),licenseIdentity:async(operation,input)=>operation==='public'?{deviceId:controllerId,publicKey}:{signature:signature(input)},isDemo:()=>false,isSuspended:()=>false,connectionFor:id=>id===target.id?target:null,now:()=>clock});
  const api=(route,method='GET',body)=>transport.request(route,method,body,target),state={devices:[target],selected:0,scenes:[]},model=w.LaunchpadWorkspaceCore.createStore(state);
  const templateUI=w.createLaunchpadTemplates({root:w.document.querySelector('#lp-dark'),state,devices:()=>state.devices,device:()=>target,api,isDemo:()=>false,toast(){},showPreferences(){},openScenes(){},workspaceModel:()=>model,isBusy:()=>false});
  const button=label=>{const found=[...w.document.querySelectorAll('.lp-templates-pane button')].find(button=>button.textContent===label);assert(found,'Button '+label);return found;};
  const click=async label=>{const element=button(label);assert(!element.disabled,'Button ready '+label);element.click();for(let i=0;i<500;i++){await new Promise(done=>setTimeout(done,2));if(!templateUI.busy)return;}throw new Error('Template interaction timed out');};
  await fn({api,wire,paired,target,state,model,dom,w,calls,click,button,version,advance:()=>{clock=Date.parse(after);}});
 }finally{tls?.destroy();await agent?.close();dom?.window.close();await rm(dir,{recursive:true,force:true});}
}

for(const [kind,allowed] of [['free',false],['trial',true],['subscription',true],['expired',false],['fallback',true],['newer',false],['revoked',false],['beta',true]])test('TLS entitlement acceptance: '+kind,()=>fixture(kind,async x=>{
 const license=await x.api('license');assert.equal(license.canUsePro,allowed);if(kind==='fallback')assert.equal(license.access,'fallback');if(kind==='revoked')assert.equal(license.access,'revoked');
 await x.click('配置开始工作');const input=x.w.document.querySelector('[aria-label="工作应用（必选）"]');input.value='editor';input.dispatchEvent(new x.w.Event('change'));await x.click('预览步骤');await x.click('保存到当前场景');assert.equal(x.state.scenes.length,allowed?1:0);if(!allowed)assert.match(x.w.document.querySelector('.lp-template-wizard [role="alert"]').textContent,/需要有效 Pro/);assert.deepEqual(x.calls,[],'Template saving never executes OS actions');
 const manual={id:'manual-free',name:'Manual flow',steps:[{hostId:x.target.id,type:'launch',value:'editor'}]};x.model.addScene(manual);const exported=x.model.export('default');assert(!exported.includes(x.target.token));x.model.create('Free copy',{fromId:'default'});x.model.switchTo('default');assert(x.model.snapshot('default').configuration.scenes.some(flow=>flow.id===manual.id));
 await x.api('scenes','POST',{scenes:x.state.scenes});assert((await x.api('scenes')).scenes.some(flow=>flow.id===manual.id),'Free backup remains usable');
 const start={jobId:randomBytes(16).toString('hex'),requestId:randomBytes(16).toString('hex'),scene:{id:'background',name:'Background',steps:[{hostId:x.target.id,type:'wait',value:60}]}};
 if(allowed){const accepted=await x.api('scene-jobs','POST',start);assert.equal((await x.api('scene-jobs')).jobs[0].id,accepted.job.id);assert.equal((await x.api('scene-jobs/'+accepted.job.id,'POST',{action:'stop'})).job.status,'stopped');}
 else{await assert.rejects(x.api('scene-jobs','POST',start));assert.equal((await x.api('scene-jobs')).jobs.length,0);}
 await x.api('execute','POST',{key:'free-acceptance-'+randomBytes(8).toString('hex'),step:{type:'launch',value:'editor'}});assert.deepEqual(x.calls,['editor'],'Free foreground command is independent of subscription status');
}));

test('TLS expiry keeps accepted-task query and stop usable while denying new starts and resume',()=>fixture('subscription',async x=>{
 const input={jobId:randomBytes(16).toString('hex'),requestId:randomBytes(16).toString('hex'),scene:{id:'expiry',name:'Expiry',steps:[{hostId:x.target.id,type:'wait',value:60},{hostId:x.target.id,type:'launch',value:'editor'}]}};
 const {job}=await x.api('scene-jobs','POST',input);await x.api('scene-jobs/'+job.id,'POST',{action:'pause',requestId:randomBytes(16).toString('hex')});x.advance();
 assert.equal((await x.api('license')).canUsePro,false);await assert.rejects(x.api('scene-jobs/'+job.id,'POST',{action:'resume',requestId:randomBytes(16).toString('hex')}));assert((await x.api('scene-jobs')).jobs.some(value=>value.id===job.id));assert.equal((await x.api('scene-jobs/'+job.id,'POST',{action:'stop'})).job.status,'stopped');assert.deepEqual(x.calls,[]);
}));

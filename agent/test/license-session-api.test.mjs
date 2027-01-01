import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync,sign,randomBytes} from 'node:crypto';
import {createAgent} from '../server.mjs';
import { signLicense } from './fixtures/test-issuer.mjs';
import {deviceId,proofBytes} from '../device-proof.mjs';
import {requestBodyHash} from '../license-session.mjs';

const issuer=generateKeyPairSync('ec',{namedCurve:'prime256v1'}), device=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),publicKey=device.publicKey.export({format:'jwk'}),controllerId=deviceId(publicKey);
const at='2027-01-10T00:00:00.000Z', signature=payload=>sign('sha256',proofBytes(payload),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
const credential=extra=>signLicense({claims:{schema:2,product:'launchpad-pro',licenseId:'session-fixture-license',subjectId:'session-fixture-account',deviceId:controllerId,issuedAt:at,subscriptionUntil:'2028-01-10T00:00:00.000Z',trialUntil:null,fallbackFeatureVersion:'1.0',leaseUntil:'2027-02-09T00:00:00.000Z',revision:1,deviceStatus:'active',changeReason:'issued',...extra},privateKey:issuer.privateKey,keyId:'fixture'});
async function until(check) {for(let i=0;i<300;i++){const value=await check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('Task did not settle');}
async function temporary(fn){
 const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-session-http-')),calls=[];let agent,clock=Date.now();
 const start=async()=>{await agent?.close();agent=await createAgent({dataDir:dir,discovery:false,pairCode:'123456',licenseVersion:'1.0.0',licenseNow:()=>at,licenseProofNow:()=>clock,licensePublicKeys:{fixture:issuer.publicKey},
  platform:{system:{os:'test',name:'Mock PC'},actions:[],getAudio:async()=>({available:false}),listInstalledApps:async()=>[{id:'editor',name:'Editor',target:'/mock/Editor.app'}],launchApp:async app=>{calls.push(app.id);return {mode:'launched'};}}});await new Promise(resolve=>agent.server.listen(0,'127.0.0.1',resolve));};
 const request=async(route,method='GET',body,token)=>{const response=await fetch('http://127.0.0.1:'+agent.server.address().port+'/api/'+route,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,value:await response.json()};};
 const pair=async()=> (await request('pair','POST',{code:'123456'})).value;
 const restore=async(paired,value=credential())=>{const challenge=await request('license/challenge','POST',{publicKey,credential:value},paired.token);assert.equal(challenge.status,200);const restored=await request('license','POST',{controllerId,credential:value,challengeId:challenge.value.id,signature:signature(challenge.value)},paired.token);assert.equal(restored.status,200);return restored.value;};
 const connect=async paired=>{const challenge=await request('license/session/challenge','POST',{publicKey},paired.token);assert.equal(challenge.status,200);const result=await request('license/session','POST',{challengeId:challenge.value.id,signature:signature(challenge.value)},paired.token);assert.equal(result.status,200);return result.value;};
 const envelope=(paired,session,route='/api/license',method='GET',body)=>{const text=body===undefined?'':JSON.stringify(body),payload={schema:1,purpose:'launchpad-license-request',issuer:paired.id,sessionId:session.sessionId,deviceId:controllerId,pairingId:paired.deviceId,method,route,bodyHash:requestBodyHash(text),nonce:randomBytes(32).toString('base64url'),expiresAt:new Date(clock+60000).toISOString()};return {request:{method,route,body:text},proof:{payload,signature:signature(payload)}};};
 try{await start();await fn({request,pair,restore,connect,envelope,start,calls,advance:ms=>{clock+=ms;},get agent(){return agent;}});}finally{await agent?.close();await rm(dir,{recursive:true,force:true});}
}
const job=host=>({jobId:'a'.repeat(32),requestId:'request-start-session-fixture',scene:{id:'work',name:'Work',steps:[{type:'launch',hostId:host,value:'editor'}]}});

test('copied pair tokens and public session IDs cannot expose lp2 Pro access or execute a background task',async()=>temporary(async x=>{
 const paired=await x.pair();await x.restore(paired);const unproved=await x.request('license','GET',undefined,paired.token);assert.equal(unproved.value.canUsePro,false);assert.equal(unproved.value.deviceSessionRequired,true);
 const session=await x.connect(paired),read=x.envelope(paired,session);assert.equal((await x.request('license/pro-request','POST',read,paired.token)).value.value.canUsePro,true);
 assert.equal((await x.request('scene-jobs','POST',job(paired.id),paired.token)).status,403);
 const copy=x.envelope(paired,session,'/api/scene-jobs','POST',job(paired.id));copy.proof.signature='A'.repeat(86);const denied=await x.request('license/pro-request','POST',copy,paired.token);assert.equal(denied.value.code,'PRO_PROOF_INVALID');assert.deepEqual(x.calls,[]);
 const accepted=x.envelope(paired,session,'/api/scene-jobs','POST',job(paired.id));const response=await x.request('license/pro-request','POST',accepted,paired.token);assert.equal(response.value.ok,true);
 await until(()=>x.calls.length===1);assert.equal((await x.request('license/pro-request','POST',accepted,paired.token)).value.code,'PRO_REQUEST_REPLAY');assert.deepEqual(x.calls,['editor']);
}));
test('signed mutation binds exact body, path and pairing; tunnel never exposes arbitrary free system controls',async()=>temporary(async x=>{
 const paired=await x.pair(),other=await x.pair();await x.restore(paired);const session=await x.connect(paired),input=x.envelope(paired,session,'/api/scene-jobs','POST',job(paired.id));
 const changed=structuredClone(input);changed.request.body=JSON.stringify({...job(paired.id),requestId:'changed-start-request'});assert.equal((await x.request('license/pro-request','POST',changed,paired.token)).value.code,'PRO_PROOF_INVALID');
 assert.equal((await x.request('license/pro-request','POST',input,other.token)).value.code,'PRO_SESSION_REQUIRED');
 const arbitrary=x.envelope(paired,session,'/api/action','POST',{action:'shutdown',value:true});assert.equal((await x.request('license/pro-request','POST',arbitrary,paired.token)).status,400);assert.deepEqual(x.calls,[]);
}));
test('expired sessions leave accepted tasks, safe stop, history and original free execution accessible',async()=>temporary(async x=>{
 const paired=await x.pair();await x.restore(paired);const session=await x.connect(paired),input=job(paired.id);input.scene.steps.unshift({type:'wait',value:3,hostId:paired.id});
 const accepted=await x.request('license/pro-request','POST',x.envelope(paired,session,'/api/scene-jobs','POST',input),paired.token);assert.equal(accepted.value.ok,true,JSON.stringify(accepted.value));
 x.advance(900001);assert.equal((await x.request('license/pro-request','POST',x.envelope(paired,session),paired.token)).value.code,'PRO_SESSION_REQUIRED');
 assert.equal((await x.request('scene-jobs','GET',undefined,paired.token)).status,200);
 assert.equal((await x.request('scene-jobs/'+input.jobId,'POST',{action:'stop',requestId:'stop-session-task'},paired.token)).status,200);
 assert.equal((await x.request('scene-history','GET',undefined,paired.token)).status,200);assert.deepEqual(x.calls,[]);
 assert.equal((await x.request('execute','POST',{key:'free-after-session-expiry',step:{type:'launch',value:'editor'}},paired.token)).status,200);assert.deepEqual(x.calls,['editor']);
}));
test('refund credentials revoke all sessions for that device across pairings, and fresh proof never restores refunded rights',async()=>temporary(async x=>{
 const first=await x.pair(),second=await x.pair();await x.restore(first);await x.restore(second);const one=await x.connect(first),two=await x.connect(second);
 await x.restore(first,credential({revision:2,subscriptionUntil:null,leaseUntil:null,fallbackFeatureVersion:null,changeReason:'refund'}));
 for(const [paired,session] of [[first,one],[second,two]])assert.equal((await x.request('license/pro-request','POST',x.envelope(paired,session),paired.token)).value.code,'PRO_SESSION_REQUIRED');
 const fresh=await x.connect(first),status=await x.request('license/pro-request','POST',x.envelope(first,fresh),first.token);assert.equal(status.value.value.canUsePro,false);assert.equal(status.value.value.fallbackFeatureVersion,null);
 assert.equal((await x.request('license/pro-request','POST',x.envelope(first,fresh,'/api/scene-jobs','POST',job(first.id)),first.token)).status,403);assert.deepEqual(x.calls,[]);
}));
test('restart preserves license but drops short sessions; pairing revocation invalidates its pending handshakes',async()=>temporary(async x=>{
 const paired=await x.pair();await x.restore(paired);const session=await x.connect(paired);await x.start();
 assert.equal((await x.request('license','GET',undefined,paired.token)).value.canUsePro,false);assert.equal((await x.request('license/pro-request','POST',x.envelope(paired,session),paired.token)).value.code,'PRO_SESSION_REQUIRED');
 const challenge=await x.request('license/session/challenge','POST',{publicKey},paired.token);await x.agent.revokeDevice(paired.deviceId);
 assert.equal((await x.request('license/session','POST',{challengeId:challenge.value.id,signature:signature(challenge.value)},paired.token)).status,401);
}));

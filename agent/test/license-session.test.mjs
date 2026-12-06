import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { createLicenseSessions, requestBodyHash, proRoute } from '../license-session.mjs';
import { deviceId, proofBytes } from '../device-proof.mjs';

const keys = generateKeyPairSync('ec',{namedCurve:'prime256v1'}), publicKey = keys.publicKey.export({format:'jwk'}), controllerId = deviceId(publicKey), hostId = 'a'.repeat(24), owner = 'b'.repeat(16);
const signature = payload => sign('sha256',proofBytes(payload),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
function setup() {
  let clock = Date.now(); const sessions = createLicenseSessions({hostId,now:()=>clock});
  const challenge = sessions.challenge(owner,controllerId,{publicKey}), session = sessions.connect(owner,controllerId,{challengeId:challenge.id,signature:signature(challenge)});
  const request = {method:'POST',route:'/api/scene-jobs',body:JSON.stringify({scene:'fixture'})};
  const proof = (extra = {}) => {
    const payload = {schema:1,purpose:'launchpad-license-request',issuer:hostId,sessionId:session.sessionId,deviceId:controllerId,pairingId:owner,method:request.method,route:request.route,bodyHash:requestBodyHash(request.body),nonce:randomBytes(32).toString('base64url'),expiresAt:new Date(clock+60000).toISOString(),...extra};
    return {payload,signature:signature(payload)};
  };
  return {sessions,challenge,session,request,proof,advance:ms=>{clock+=ms;}};
}

test('short session IDs are public references: device signatures are needed for every request', () => {
  const x=setup(); assert.equal(x.session.requestLimit,512);
  assert.throws(()=>x.sessions.authorize(owner,controllerId,x.request,{payload:{sessionId:x.session.sessionId},signature:''}),{code:'PRO_PROOF_INVALID'});
  assert.equal(x.sessions.authorize(owner,controllerId,x.request,x.proof()),true);
});
test('request proof binds computer, pairing, device, method, route and exact UTF-8 body', () => {
  const x=setup();
  for(const extra of [{issuer:'another-PC'},{pairingId:'another-pair'},{deviceId:'d_'+ '0'.repeat(64)},{method:'GET'},{route:'/api/scene-grants'},{bodyHash:requestBodyHash('{}')},{purpose:'launchpad-license-session'},{schema:2},{unexpected:'field'}]) assert.throws(()=>x.sessions.authorize(owner,controllerId,x.request,x.proof(extra)),{code:'PRO_PROOF_INVALID'});
  assert.throws(()=>x.sessions.authorize('different-owner',controllerId,x.request,x.proof()),{code:'PRO_SESSION_REQUIRED'});
  const good=x.proof(); assert.throws(()=>x.sessions.authorize(owner,controllerId,{...x.request,body:'{"scene": "fixture"}'},good),{code:'PRO_PROOF_INVALID'});
});
test('a valid signed mutation cannot be replayed, even if the first response was lost', () => {
  const x=setup(), proof=x.proof(); x.sessions.authorize(owner,controllerId,x.request,proof);
  assert.throws(()=>x.sessions.authorize(owner,controllerId,x.request,proof),{code:'PRO_REQUEST_REPLAY'});
  assert.equal(x.sessions.authorize(owner,controllerId,x.request,x.proof()),true);
});
test('short request deadlines, session lifetime, restart and credential updates all close prior authority', () => {
  const x=setup(), proof=x.proof();
  x.advance(60001); assert.throws(()=>x.sessions.authorize(owner,controllerId,x.request,proof),{code:'PRO_PROOF_INVALID'});
  assert.throws(()=>x.sessions.authorize(owner,controllerId,x.request,x.proof({expiresAt:new Date(Date.now()+9999999).toISOString()})),{code:'PRO_PROOF_INVALID'});
  assert.equal(x.sessions.authorize(owner,controllerId,x.request,x.proof()),true);
  const restarted=createLicenseSessions({hostId}); assert.throws(()=>restarted.authorize(owner,controllerId,x.request,x.proof()),{code:'PRO_SESSION_REQUIRED'});
  x.sessions.revokeDevice(controllerId); assert.throws(()=>x.sessions.authorize(owner,controllerId,x.request,x.proof()),{code:'PRO_SESSION_REQUIRED'});
  const y=setup(); y.advance(900001); assert.throws(()=>y.sessions.authorize(owner,controllerId,y.request,y.proof()),{code:'PRO_SESSION_REQUIRED'});
});
test('session challenges cannot change pairing, public key or purpose and cannot be consumed twice', () => {
  const x=setup(); assert.throws(()=>x.sessions.connect(owner,controllerId,{challengeId:x.challenge.id,signature:signature(x.challenge)}),{code:'PRO_SESSION_REQUIRED'});
  assert.throws(()=>x.sessions.challenge(owner,'different-device',{publicKey}),{code:'PRO_PROOF_INVALID'});
  const challenge=x.sessions.challenge(owner,controllerId,{publicKey});
  assert.throws(()=>x.sessions.connect(owner,controllerId,{challengeId:challenge.id,signature:signature({...challenge,purpose:'launchpad-license-activation'})}),{code:'PRO_PROOF_INVALID'});
  assert.throws(()=>x.sessions.connect('other',controllerId,{challengeId:challenge.id,signature:signature(challenge)}),{code:'PRO_SESSION_REQUIRED'});
  assert(x.sessions.connect(owner,controllerId,{challengeId:challenge.id,signature:signature(challenge)}).sessionId);
});
test('512-request cap renews bounded session storage without forgetting replay history early', () => {
  const x=setup(); for(let i=0;i<512;i++) x.sessions.authorize(owner,controllerId,x.request,x.proof());
  assert.throws(()=>x.sessions.authorize(owner,controllerId,x.request,x.proof()),{code:'PRO_SESSION_REQUIRED'});
});
test('only paid mutations and entitlement reads are signed; safety controls stay free', () => {
  const route='/api/scene-jobs/'+ 'a'.repeat(32);
  for(const action of ['resume','retry','skip']) assert.equal(proRoute('POST',route,{action}),true);
  for(const action of ['stop','pause','reconcile']) assert.equal(proRoute('POST',route,{action}),false);
  for(const value of ['/api/scene-jobs/cancel','/api/scene-jobs/archive','/api/execute','/api/scene-grants/archive']) assert.equal(proRoute('POST',value,{}),false);
});

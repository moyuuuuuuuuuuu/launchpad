const {test}=require('node:test');
const assert=require('node:assert/strict');
const {generateKeyPairSync,createPublicKey,createHash}=require('node:crypto');
const C=require('../../web/secure-connection.js');
const key=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});
const peer=()=>({id:'a'.repeat(24),publicKey:key(),token:'paired-secret',deviceId:'b'.repeat(16),address:'http://192.168.1.5:43120',apps:[]});
const secure='https://192.168.1.5:43120';
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {resolve,promise};};
function fixture(overrides={}){
 const p=peer(),peers=[p],calls=[],events=[];let stored,suspended=false,failPersist=false;
 const context={deviceById:id=>peers.find(x=>x.id===id),devices:()=>peers,canPin:()=>true,isSuspended:()=>suspended,
  send:async input=>{calls.push(structuredClone(input));events.push(input.endpoint);return {id:p.id,publicKey:p.publicKey,ok:true};},
  persist:async(target,address)=>{events.push('persist');const old=target.address;target.httpsRequired=true;target.address=address;if(failPersist){target.address=old;throw new Error('disk-full');}stored=structuredClone(peers);},...overrides};
 const client=C.create(context);
 return {p,peers,calls,events,context,client,setSuspended:x=>suspended=x,setFailPersist:x=>failPersist=x,get stored(){return stored;},request:(endpoint='status',method='GET',payload)=>client.request({address:secure,endpoint,method,payload,token:p.token,peer:p})};
}
test('existing HTTP requests retain their legacy path without synthesizing a TLS identity',async()=>{
 const x=fixture();await x.client.request({address:x.p.address,endpoint:'status',token:x.p.token,peer:x.p});assert.equal(x.calls.length,1);assert.equal(x.calls[0].binding,undefined);
});
test('HTTPS migration authenticates without credentials, confirms persistence, then sends one mutation',async()=>{
 const x=fixture();await x.request('launch','POST',{appId:'editor'});assert.deepEqual(x.events,['info','persist','launch']);assert.equal(x.calls[0].token,'');assert.equal(x.calls[0].payload,undefined);assert.deepEqual(x.calls[0].binding,C.identity(x.p));assert.equal(x.calls[1].token,x.p.token);assert.deepEqual(x.calls[1].payload,{appId:'editor'});assert.equal(x.stored[0].httpsRequired,true);assert.equal(x.stored[0].address,secure);
 await x.request();assert.deepEqual(x.events,['info','persist','launch','status']);
});
test('a reloaded saved pairing rejects HTTP for controls, discovery and pairing before sending anything',async()=>{
 const x=fixture();await x.request();const peers=structuredClone(x.stored),calls=[];
 const restarted=C.create({...x.context,deviceById:id=>peers.find(p=>p.id===id),devices:()=>peers,send:async input=>calls.push(input)});
 for(const endpoint of ['status','info?challenge=123','pair'])await assert.rejects(restarted.request({address:x.p.address.replace('https:','http:'),endpoint,peer:endpoint==='pair'?undefined:peers[0],method:endpoint==='pair'?'POST':'GET',payload:endpoint==='pair'?{code:'123456'}:undefined}),/HTTP/);
 assert.equal(calls.length,0);
});
test('a failed TLS probe cannot persist, send a token or fall back to HTTP',async()=>{
 const calls=[];const x=fixture({send:async input=>{calls.push(input);throw new Error('bad certificate');}});
 await assert.rejects(x.request('launch','POST',{appId:'editor'}),/bad certificate/);assert.equal(calls.length,1);assert.equal(calls[0].endpoint,'info');assert.equal(calls[0].token,'');assert.equal(x.stored,undefined);assert.equal(x.p.httpsRequired,undefined);
});
test('migration coalesces probes, temporarily blocks old HTTP, and snapshots each mutation',async()=>{
 const gate=deferred(),x=fixture(),send=x.context.send;let probes=0;
 x.context.send=async input=>{if(input.endpoint==='info'){probes++;await gate.promise;}return send(input);};
 const payload={appId:'first'},first=x.request('launch','POST',payload),second=x.request('action','POST',{action:'lock'});payload.appId='mutated';
 await assert.rejects(x.client.request({address:x.p.address,endpoint:'launch',peer:x.p,token:x.p.token,method:'POST',payload:{appId:'must-not-send'}}),/HTTP/);
 gate.resolve();await Promise.all([first,second]);assert.equal(probes,1);assert.equal(x.events.filter(x=>x==='persist').length,1);assert.equal(x.calls.find(c=>c.endpoint==='launch').payload.appId,'first');assert.equal(x.calls.filter(c=>c.token).length,2);
});
test('failed durable storage blocks credentials, retains the strict in-memory requirement and can retry saving',async()=>{
 const x=fixture();x.setFailPersist(true);await assert.rejects(x.request('launch','POST',{appId:'editor'}),/disk-full/);assert.equal(x.calls.length,1);
 await assert.rejects(x.client.request({address:x.p.address,endpoint:'status',peer:x.p,token:x.p.token}),/HTTP/);assert.equal(x.calls.length,1);
 x.setFailPersist(false);await x.request('launch','POST',{appId:'editor'});assert.deepEqual(x.events,['info','persist','info','persist','launch']);assert.equal(x.calls.filter(c=>c.token).length,1);
});
test('removal, re-pairing or suspension during the probe prevents persistence and dispatch',async()=>{
 for(const change of [x=>x.peers.splice(0),x=>x.p.token='new-pair',x=>x.setSuspended(true)]){
  const gate=deferred(),x=fixture(),send=x.context.send;x.context.send=async input=>{await gate.promise;return send(input);};
  const operation=x.request('launch','POST',{appId:'editor'});change(x);gate.resolve();await assert.rejects(operation,/状态|配对/);assert.equal(x.calls.length,1);assert.equal(x.stored,undefined);
 }
});
test('a stale pairing and another computer key cannot borrow the current saved trust',async()=>{
 const x=fixture(),stale={...x.p};x.p.token='new-token';
 await assert.rejects(x.client.request({address:secure,endpoint:'launch',method:'POST',token:stale.token,peer:stale}),/配对/);
 await assert.rejects(x.client.request({address:secure,endpoint:'status',peer:{...x.p,publicKey:key()}}),/身份/);assert.equal(x.calls.length,0);
});
test('identity mismatches in the pinned response prevent saving or authenticated requests',async()=>{
 for(const wrong of [{id:'b'.repeat(24)},{publicKey:key()}]){
  const x=fixture();x.context.send=async input=>{x.calls.push(input);return {id:x.p.id,publicKey:x.p.publicKey,...wrong};};await assert.rejects(x.request(),/身份/);assert.equal(x.calls.length,1);assert.equal(x.stored,undefined);
 }
});
test('an uncertain authenticated mutation is never retried',async()=>{
 const x=fixture();await x.request();x.calls.length=0;x.context.send=async input=>{x.calls.push(input);throw new Error('response lost');};
 await assert.rejects(x.request('launch','POST',{appId:'editor'}),/response lost/);assert.equal(x.calls.length,1);assert.equal(x.calls[0].endpoint,'launch');
});
test('first-pair trust text has a narrow format, no private key and canonical public coordinates',()=>{
 const p=peer(),text=JSON.stringify({type:'launchpad-computer-trust',schema:1,id:p.id,publicKey:p.publicKey});assert.deepEqual(C.parseTrust(text),C.identity(p));assert.equal(C.identityPin(p),'sha256/'+createHash('sha256').update(createPublicKey({key:p.publicKey,format:'jwk'}).export({format:'der',type:'spki'})).digest('base64'));
 for(const value of ['not JSON','x'.repeat(8193),JSON.stringify({...JSON.parse(text),token:'secret'}),JSON.stringify({...JSON.parse(text),schema:2}),JSON.stringify({...JSON.parse(text),publicKey:{...p.publicKey,d:'private'}}),JSON.stringify({...JSON.parse(text),publicKey:{...p.publicKey,x:'A'.repeat(42)+'B'}})])assert.throws(()=>C.parseTrust(value));
});
test('new HTTPS pairing uses explicitly supplied trust, while missing trust and older/browser clients send nothing',async()=>{
 const x=fixture();x.peers.splice(0);const trust=C.identity(x.p);
 await assert.rejects(x.client.request({address:secure,endpoint:'pair',method:'POST',payload:{code:'123456'}}),/首次/);assert.equal(x.calls.length,0);
 await x.client.request({address:secure,endpoint:'pair',method:'POST',payload:{code:'123456'},trust});assert.equal(x.calls.length,1);assert.deepEqual(x.calls[0].binding,trust);assert.equal(x.calls[0].token,'');
 x.calls.length=0;x.context.canPin=()=>false;await assert.rejects(x.client.request({address:secure,endpoint:'pair',method:'POST',payload:{code:'123456'},trust}),/安装版/);assert.equal(x.calls.length,0);
});
test('trusted first pairing cannot be used with HTTP, another operation, a token or a mismatched result',async()=>{
 const x=fixture(),trust=C.identity(x.p);x.peers.splice(0);
 for(const extra of [{address:'http://192.168.1.5:43120'},{endpoint:'launch'},{token:'secret'}])await assert.rejects(x.client.request({address:secure,endpoint:'pair',method:'POST',trust,...extra}));
 assert.equal(x.calls.length,0);x.context.send=async()=>({id:x.p.id,publicKey:key()});await assert.rejects(x.client.request({address:secure,endpoint:'pair',method:'POST',trust}),/身份/);
});

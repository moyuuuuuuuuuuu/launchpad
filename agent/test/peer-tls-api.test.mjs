import {test} from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import net from 'node:net';
import {mkdtemp, mkdir, readFile, readdir, writeFile, rm} from 'node:fs/promises';
import {createHash, generateKeyPairSync, randomBytes} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {createAgent} from '../server.mjs';
import {createPinnedHttpsAgent} from '../tls-identity.mjs';
import { signLicense } from './fixtures/test-issuer.mjs';

const at='2027-01-10T00:00:00.000Z',keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const id=()=>randomBytes(16).toString('hex'),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const received=host=>readdir(host.agent.transfers.receiveDir).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
async function until(check){
  for(let n=0;n<600;n++){const value=await check();if(value)return value;await new Promise(done=>setTimeout(done,10));}
  throw new Error('HTTPS fleet did not settle');
}
async function fleet(run){
  const root=await mkdtemp(path.join(os.tmpdir(),'launchpad-peer-tls-')),hosts=new Map(),calls=[],proxies=[];
  let licenseClock=at;
  async function stop(label){
    const host=hosts.get(label);if(!host)return;
    host.client.destroy();host.agent.server.closeAllConnections();await host.agent.close();hosts.delete(label);
  }
  async function start(label,options={}){
    const old=hosts.get(label),port=options.port||0;await stop(label);
    const dir=path.join(root,label);await mkdir(dir,{recursive:true});
    const platform={system:{name:label,os:'test'},actions:['lock','volume'],getAudio:async()=>({available:false}),
      listInstalledApps:async()=>[{id:'editor',name:'Editor',target:'/fixture/editor'},{id:'game',name:'Game',target:'/fixture/game'}],
      launchApp:async app=>{calls.push({host:label,type:'launch',value:app.id});return {mode:'launched'};},
      performAction:async(type,value)=>{calls.push({host:label,type,value});},
      setMicrophoneMuted:async value=>{calls.push({host:label,type:'micMute',value});return {muted:value};}};
    const agent=await createAgent({dataDir:dir,receiveDir:path.join(dir,'received'),platform,discovery:false,transport:'https',pairCode:'123456',
      licensePublicKeys:{'test-only':keys.publicKey},licenseVersion:'1.0.0',licenseNow:()=>licenseClock,sceneNow:()=>Date.parse(at),
      sceneTimings:{requestTimeout:3000,pollInterval:5,operationTimeout:5000},...options});
    await new Promise(done=>agent.server.listen(port,'127.0.0.1',done));
    const address='https://127.0.0.1:'+agent.server.address().port,info=agent.info();
    const client=createPinnedHttpsAgent({publicKey:info.publicKey,hostId:info.id});
    const request=(route,method='GET',body,token)=>new Promise((done,reject)=>{
      const req=https.request(address+'/api/'+route,{agent:client,method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})}},res=>{
        const chunks=[];res.on('data',data=>chunks.push(data));res.once('error',reject);res.once('end',()=>done(new Response(Buffer.concat(chunks),{status:res.statusCode})));
      });req.once('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
    });
    const host={agent,dir,address,request,client,port:agent.server.address().port};hosts.set(label,host);
    host.pair=old?.pair||(await (await request('pair','POST',{code:'123456',name:'Test tablet'})).json());
    host.call=async(route,body)=>{const response=await request(route,body===undefined?'GET':'POST',body,host.pair.token);const value=await response.json();assert.equal(response.status,200,JSON.stringify(value));return value;};
    return host;
  }
  const bind=async(...list)=>{for(const host of list)await host.call('file-mesh/peers',{peers:list.filter(other=>other!==host).map(other=>({...other.agent.info(),address:other.address,httpsRequired:true}))});};
  const activate=async host=>{
    const credential=signLicense({claims:{schema:1,product:'launchpad-pro',licenseId:'test-license',subjectId:'test-customer',deviceId:'test-controller',
      issuedAt:at,subscriptionUntil:'2028-01-10T00:00:00.000Z',trialUntil:null,fallbackFeatureVersion:null},privateKey:keys.privateKey,keyId:'test-only'});
    await host.call('license',{controllerId:'test-controller',credential});
  };
  const grant=async(target,source,jobId,steps)=>{
    const {credential}=await target.call('scene-grants',{requestId:id(),jobId,coordinatorId:source.pair.id,coordinatorKey:source.pair.publicKey,
      expiresAt:'2027-01-10T02:00:00.000Z',scope:steps.flatMap((step,index)=>step.hostId===target.pair.id&&step.type!=='wait'?[{index,attempt:1,step}]:[])});
    return {address:target.address,httpsRequired:true,publicKey:target.pair.publicKey,credential};
  };
  // Transparent TCP forwarding records ciphertext, including the initial credential-free TLS probe.
  const proxy=async target=>{
    const chunks=[],sockets=new Set();
    const server=net.createServer(incoming=>{
      const outgoing=net.connect(target.port,'127.0.0.1');sockets.add(incoming);sockets.add(outgoing);
      for(const socket of [incoming,outgoing]){socket.once('close',()=>sockets.delete(socket));socket.on('error',()=>{incoming.destroy();outgoing.destroy();});}
      incoming.on('data',data=>chunks.push(Buffer.from(data)));incoming.pipe(outgoing);outgoing.pipe(incoming);
    });await new Promise(done=>server.listen(0,'127.0.0.1',done));
    proxies.push(async()=>{for(const socket of sockets)socket.destroy();await new Promise(done=>server.close(done));});
    return {address:'https://127.0.0.1:'+server.address().port,chunks};
  };
  try{await run({root,start,stop,bind,activate,grant,calls,proxy,setLicenseClock:value=>{licenseClock=value;}});}
  finally{await Promise.all([...hosts.keys()].map(stop));await Promise.all(proxies.map(close=>close()));await rm(root,{recursive:true,force:true});}
}

test('real HTTPS fleet transfers a file above 20 MB to two computers, with no plaintext file bytes or tablet tokens on the wire',async()=>fleet(async({root,start,bind,proxy})=>{
  const source=await start('source'),first=await start('first'),second=await start('second');await bind(source,first,second);
  const wire=await proxy(first);
  await source.call('file-mesh/peers',{peers:[{...first.agent.info(),address:wire.address,httpsRequired:true},{...second.agent.info(),address:second.address,httpsRequired:true}]});
  const marker=Buffer.from('launchpad-file-marker-'+randomBytes(32).toString('hex')),bytes=randomBytes(21*1024*1024+7);marker.copy(bytes,0);
  const filename=path.join(root,'large.bin');await writeFile(filename,bytes);const [file]=await source.agent.transfers.share([filename]);
  const {jobs,rejectedTargets}=await source.agent.fileMesh.send([file.id],[first.pair.id,second.pair.id]);
  assert.equal(jobs.length,2,JSON.stringify(rejectedTargets));
  await until(()=>jobs.every(job=>source.agent.fileMesh.list().find(value=>value.id===job.id)?.state==='done'));
  for(const target of [first,second]){const names=await received(target);assert.equal(names.length,1);assert.equal(sha(await readFile(path.join(target.agent.transfers.receiveDir,names[0]))),sha(bytes));}
  const captured=Buffer.concat(wire.chunks);assert(captured.length>bytes.length);assert(!captured.includes(marker));assert(!captured.includes(Buffer.from(marker.toString('base64'))));
  assert(!captured.includes(Buffer.from(first.pair.token)));assert(!captured.includes(Buffer.from(source.pair.token)));
  assert.equal((await source.agent.transfers.list('tablet')).files.filter(file=>file.direction==='received').length,0);
  const registry=JSON.parse(await readFile(path.join(source.dir,'peer-security.json'),'utf8'));assert.equal(registry.hosts.length,2);
  assert(!JSON.stringify(registry).includes(first.pair.token));assert(!JSON.stringify(registry).includes('signature'));
}));

test('HTTPS identity pinning rejects a reused address and confirmed peer addresses cannot be downgraded after restart',async()=>fleet(async({root,start,bind})=>{
  let source=await start('source');const target=await start('target'),impostor=await start('impostor');await bind(source,target);
  await source.agent.fileMesh.refreshTargets(true);assert.equal(source.agent.fileMesh.targets().find(peer=>peer.id===target.pair.id).online,true);
  await source.call('file-mesh/peers',{peers:[{...target.agent.info(),address:target.address.replace('https:','http:'),httpsRequired:false}]});
  let config=JSON.parse(await readFile(path.join(source.dir,'config.json'),'utf8'));assert.equal(config.filePeers[0].httpsRequired,true);assert.equal(config.filePeers[0].address,target.address);
  // Old configuration may still contain an HTTP address; the separately confirmed floor survives it.
  const port=source.port;await source.agent.close();source.client.destroy();config.filePeers[0].address=target.address.replace('https:','http:');delete config.filePeers[0].httpsRequired;
  await writeFile(path.join(source.dir,'config.json'),JSON.stringify(config));source=await start('source',{port});
  await source.agent.fileMesh.refreshTargets(true);assert.equal(source.agent.fileMesh.targets().find(peer=>peer.id===target.pair.id).address,target.address);
  assert.equal(source.agent.fileMesh.targets().find(peer=>peer.id===target.pair.id).online,true);
  await source.call('file-mesh/peers',{peers:[{...target.agent.info(),address:impostor.address,httpsRequired:true}]});
  const filePath=path.join(root,'private.txt');await writeFile(filePath,'do not send to another identity');const [file]=await source.agent.transfers.share([filePath]);
  await assert.rejects(source.agent.fileMesh.send([file.id],[target.pair.id]),/已离线/);assert.equal(source.agent.fileMesh.list().length,0);
  assert.equal((await received(impostor)).length,0);
}));

test('real HTTPS background workflow executes exact signed scope and stopping after Pro expires revokes later actions',async()=>fleet(async({start,activate,grant,calls,proxy,setLicenseClock})=>{
  const source=await start('source'),target=await start('target');await activate(source);const wire=await proxy(target);
  const firstId=id(),firstSteps=[{type:'launch',value:'editor',hostId:source.pair.id},{type:'launch',value:'game',hostId:target.pair.id},{type:'micMute',value:true,hostId:target.pair.id}];
  const delegated=await grant(target,source,firstId,firstSteps);delegated.address=wire.address;
  await source.call('scene-jobs',{requestId:id(),jobId:firstId,scene:{id:'work',name:'工作',steps:firstSteps},delegations:[delegated]});
  await until(async()=>(await source.call('scene-jobs/'+firstId)).job.status==='succeeded');
  assert.deepEqual(calls,[{host:'source',type:'launch',value:'editor'},{host:'target',type:'launch',value:'game'},{host:'target',type:'micMute',value:true}]);
  await until(async()=>(await target.call('scene-grants')).grants.every(value=>value.revoked));
  const secondId=id(),steps=[{type:'launch',value:'editor',hostId:target.pair.id},{type:'wait',value:60,hostId:source.pair.id},{type:'lock',hostId:target.pair.id}];
  const secondGrant=await grant(target,source,secondId,steps);
  await source.call('scene-jobs',{requestId:id(),jobId:secondId,scene:{id:'stop',name:'暂停工作',steps},delegations:[secondGrant]});
  await until(async()=>(await source.call('scene-jobs/'+secondId)).job.cursor===1);
  setLicenseClock('2029-01-10T00:00:00.000Z');assert.equal((await source.call('license')).canUsePro,false);
  await source.call('scene-jobs/'+secondId,{action:'stop'});
  await until(async()=>(await source.call('scene-jobs/'+secondId)).job.revocation?.revoked.includes(target.pair.id));
  assert.equal(calls.length,4);assert.equal(calls.some(call=>call.type==='lock'),false);
  assert((await target.call('scene-grants')).grants.every(value=>value.revoked));
  const registry=await readFile(path.join(source.dir,'peer-security.json'),'utf8'),captured=Buffer.concat(wire.chunks);
  for(const secret of [source.pair.token,target.pair.token,JSON.stringify(delegated.credential)]){assert(!registry.includes(secret));assert(!captured.includes(Buffer.from(secret)));}
}));

test('failed security record writes withhold file payloads and corrupted records preserve local controls and pairing',async()=>fleet(async({root,start,bind})=>{
  let writes=0,source=await start('source',{peerSecurityWrite:async()=>{writes++;throw new Error('fixture disk full');}});const target=await start('target');await bind(source,target);
  const filePath=path.join(root,'secret.txt');await writeFile(filePath,'withhold until confirmed');const [file]=await source.agent.transfers.share([filePath]);
  await assert.rejects(source.agent.fileMesh.send([file.id],[target.pair.id]),/已离线/);assert(writes>0);assert.equal(source.agent.fileMesh.list().length,0);assert.equal((await received(target)).length,0);
  const filename=path.join(source.dir,'peer-security.json'),damaged='{"schema":99,"retain":"original"}';await source.agent.close();source.client.destroy();await writeFile(filename,damaged);
  source=await start('source');assert.match(source.agent.transport.peerSecurityError,/无法读取/);
  assert.equal((await source.call('info')).id,source.pair.id);await source.call('action',{action:'lock'});
  assert.equal(await readFile(filename,'utf8'),damaged);await source.agent.fileMesh.refreshTargets(true);assert.equal(source.agent.fileMesh.targets().find(peer=>peer.id===target.pair.id).online,false);
}));

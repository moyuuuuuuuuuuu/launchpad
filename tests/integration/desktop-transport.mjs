import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createPublicKey} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm,copyFile,symlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import https from 'node:https';
import {fileURLToPath} from 'node:url';
import {createPinnedHttpsAgent} from '../../agent/tls-identity.mjs';

const binary=process.env.LAUNCHPAD_ELECTRON_BINARY,root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
async function freePort(){const server=net.createServer();await new Promise(done=>server.listen(0,'127.0.0.1',done));const port=server.address().port;await new Promise(done=>server.close(done));return port;}
function info(port,config){
  const client=createPinnedHttpsAgent({publicKey:createPublicKey(config.identityKey).export({format:'jwk'}),hostId:config.id}),signal=AbortSignal.timeout(1000);
  return new Promise((done,reject)=>{
    const request=https.get(`https://127.0.0.1:${port}/api/info`,{agent:client,signal,launchpadSignal:signal},response=>{
      const chunks=[];response.on('data',data=>chunks.push(data));response.once('error',reject);response.once('end',()=>{try{assert.equal(response.statusCode,200);done(JSON.parse(Buffer.concat(chunks)));}catch(error){reject(error);}});
    });request.once('error',reject);
  }).finally(()=>client.destroy());
}
test('actual Electron entry remembers HTTPS after restart with no transport environment override',{skip:!binary,timeout:60000},async()=>{
  const temporary=await mkdtemp(path.join(os.tmpdir(),'launchpad-desktop-policy-')),dataDir=path.join(temporary,'agent'),desktopDir=path.join(temporary,'desktop');
  await mkdir(desktopDir);await writeFile(path.join(desktopDir,'desktop-settings.json'),JSON.stringify({autoStart:false,keepAvailable:false}));
  let child,exited,diagnostics='';
  async function stop(){
    if(!child)return;const processToStop=child,ended=exited;child=null;
    if(processToStop.exitCode===null&&processToStop.signalCode===null)processToStop.kill('SIGTERM');
    let timer;try{await Promise.race([ended,new Promise((_,reject)=>{timer=setTimeout(()=>{processToStop.kill('SIGKILL');reject(new Error('Isolated Electron did not stop'));},5000);})]);}finally{clearTimeout(timer);}
  }
  async function start(transport,entry=path.join(root,'desktop'),profile=dataDir){
    diagnostics='';const port=await freePort(),env={...process.env,LAUNCHPAD_DATA_DIR:profile,LAUNCHPAD_DESKTOP_DATA:desktopDir,LAUNCHPAD_PORT:String(port),LAUNCHPAD_HOST:'127.0.0.1'};
    delete env.ELECTRON_RUN_AS_NODE;delete env.LAUNCHPAD_TRANSPORT;delete env.LAUNCHPAD_TLS_REPAIR_CLOCK;if(transport)env.LAUNCHPAD_TRANSPORT=transport;
    child=spawn(binary,[entry,'--hidden'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
    exited=once(child,'exit');child.on('error',()=>{});for(const stream of [child.stdout,child.stderr])stream.on('data',bytes=>{diagnostics=(diagnostics+bytes.toString()).slice(-8192);});
    const deadline=Date.now()+20000;let last;
    while(Date.now()<deadline){
      if(child.exitCode!==null||child.signalCode!==null)throw new Error('Isolated Electron exited before HTTPS was ready: '+diagnostics);
      try{const config=JSON.parse(await readFile(path.join(profile,'config.json'),'utf8'));return await info(port,config);}catch(error){last=error;await new Promise(done=>setTimeout(done,100));}
    }
    throw new Error('Isolated Electron HTTPS was not ready: '+last?.message+' '+diagnostics);
  }
  try{
    const first=await start('https');assert.equal(first.transport.scheme,'https');assert.equal(first.transport.policy,'explicit');await stop();
    const config=await readFile(path.join(dataDir,'config.json'),'utf8'),policy=await readFile(path.join(dataDir,'transport-policy.json'),'utf8');
    const second=await start();assert.equal(second.transport.scheme,'https');assert.equal(second.transport.policy,'remembered');assert.equal(second.id,first.id);assert.deepEqual(second.publicKey,first.publicKey);
    assert.equal(await readFile(path.join(dataDir,'config.json'),'utf8'),config);assert.equal(await readFile(path.join(dataDir,'transport-policy.json'),'utf8'),policy);await stop();
    assert.equal(JSON.parse(await readFile(path.join(desktopDir,'desktop-settings.json'),'utf8')).keepAvailable,false);
    // Run the same entry source with a formal package version in a disposable stage.
    // This exercises app.getVersion(), not a test option passed directly to createAgent.
    const stage=path.join(temporary,'formal'),entry=path.join(stage,'desktop'),formalData=path.join(temporary,'formal-agent');await mkdir(entry,{recursive:true});
    const manifest=JSON.parse(await readFile(path.join(root,'desktop/package.json'),'utf8'));
    for(const name of manifest.build.files)await copyFile(path.join(root,'desktop',name),path.join(entry,name));
    manifest.version='1.0.0';await writeFile(path.join(entry,'package.json'),JSON.stringify(manifest));
    for(const name of ['agent','web'])await symlink(path.join(root,name),path.join(stage,name),process.platform==='win32'?'junction':'dir');
    const formal=await start(undefined,entry,formalData);assert.equal(formal.version,'1.0.0');assert.equal(formal.transport.scheme,'https');assert.equal(formal.transport.policy,'formal');await stop();
    assert.deepEqual(JSON.parse(await readFile(path.join(formalData,'transport-policy.json'),'utf8')),{schema:1,httpsRequired:true});
  }finally{await stop();await rm(temporary,{recursive:true,force:true});}
});

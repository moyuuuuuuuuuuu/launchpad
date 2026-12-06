import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createAgent} from '../server.mjs';
test('local-only listeners do not advertise; changing a bound address closes stale discovery before reevaluating',async()=>{
 const dataDir=await mkdtemp(path.join(os.tmpdir(),'launchpad-discovery-binding-'));let agent,opened=0,closed=0;
 try{agent=await createAgent({dataDir,receiveDir:path.join(dataDir,'received'),platform:{system:{os:'test',name:'Binding fixture'},actions:[],getAudio:async()=>({available:false}),listInstalledApps:async()=>[]},discoveryFactory:()=>{opened++;return {close(){closed++;},list(){return [];}};}});await new Promise(done=>agent.server.listen(0,'127.0.0.1',done));assert.equal(opened,0);agent.refreshDiscovery();assert.equal(opened,0);
  // Exercise composition without opening a LAN port or sending multicast packets.
  const address=agent.server.address.bind(agent.server),actual=address();agent.server.address=()=>({...actual,address:'0.0.0.0'});agent.refreshDiscovery();assert.equal(opened,1);
  agent.server.address=()=>({...actual,address:'::1'});agent.refreshDiscovery();assert.equal(closed,1);assert.equal(opened,1);agent.server.address=address;
 }finally{await agent?.close();await rm(dataDir,{recursive:true,force:true});}
});

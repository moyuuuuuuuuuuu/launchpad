import {spawnSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),temporary=await mkdtemp(path.join(os.tmpdir(),'launchpad-state-checkpoint-'));
const run=(command,args)=>{const result=spawnSync(command,args,{cwd:root,encoding:'utf8',timeout:60000});if(result.error)throw result.error;assert.equal(result.status,0,result.stderr);return result.stdout;};
try{
 if(!process.env.JAVA_HOME)throw new Error('Specify retained JAVA_HOME');
 run(path.join(process.env.JAVA_HOME,'bin/javac'),['-d',temporary,'android/app/src/main/java/com/moyuu/launchpad/StateCipher.java','android/app/src/main/java/com/moyuu/launchpad/StateCheckpoint.java','android/app/src/main/java/com/moyuu/launchpad/StateRecords.java','tests/native/StateCheckpointFixture.java']);
 const result=JSON.parse(run(path.join(process.env.JAVA_HOME,'bin/java'),['-cp',temporary,'com.moyuu.launchpad.StateCheckpointFixture',path.join(temporary,'checkpoints')]));assert(result.checks>=20);console.log('Encrypted state and checkpoint checks passed: '+result.checks+'. Disposable files/keys only; no real Android Keystore or app data used.');
}finally{await rm(temporary,{recursive:true,force:true});}

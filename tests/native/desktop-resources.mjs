// Exercise the actual pinned electron-builder matcher/copy implementation, never an installer.
import {mkdtemp,mkdir,readFile,writeFile,copyFile,readdir,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),require=createRequire(process.env.LAUNCHPAD_BUILDER_PACKAGE||path.join(root,'desktop/package.json')),temporary=await mkdtemp(path.join(os.tmpdir(),'launchpad-resource-check-'));
try{
 const pkg=JSON.parse(await readFile(path.join(root,'desktop/package.json'),'utf8'));assert.equal(require('app-builder-lib/package.json').version,pkg.devDependencies['electron-builder']);
 const {getFileMatchers,copyFiles}=require('app-builder-lib/out/fileMatcher.js'),project=path.join(temporary,'project'),output=path.join(temporary,'output');
 const put=async(name,content)=>{const file=path.join(project,name);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,content);};
 await mkdir(path.join(project,'desktop'),{recursive:true});
 const modules=(await readdir(path.join(root,'agent'))).filter(name=>name.endsWith('.mjs')),scripts=['focus-mac.js','focus-windows.ps1','audio-windows.ps1','switcher-windows.ps1','tasks-windows.ps1'];for(const name of [...modules,...scripts,'package.json','license-public-keys.json']){await mkdir(path.join(project,'agent'),{recursive:true});await copyFile(path.join(root,'agent',name),path.join(project,'agent',name));}
 async function copyWeb(directory,relative=''){for(const entry of await readdir(directory,{withFileTypes:true})){const name=path.join(relative,entry.name);if(entry.isDirectory())await copyWeb(path.join(directory,entry.name),name);else await put(path.join('web',name),await readFile(path.join(directory,entry.name)));}}await copyWeb(path.join(root,'web'));
 await put('agent/native/mac-control','disposable native helper fixture');await put('agent/node_modules/fixture-runtime/index.js','disposable runtime fixture');await put('agent/node_modules/fixture-runtime/test/private.txt','test fixture must not ship');
 const forbidden=['agent/config.json','agent/config.json.tmp','agent/config.json.random.tmp','agent/licenses.json','agent/tls-certificate.json','agent/peer-security.json','agent/transport-policy.json','agent/scene-jobs.json','agent/file-jobs.json','agent/scene-history/private.json','agent/transfers/private.json','agent/.configuration-checkpoints/'+ 'a'.repeat(64)+'.json','agent/test/private.test.mjs','agent/native/mac-control.m','agent/native/build.sh','agent/.env','web/.env','web/user-state.json','web/private/config.json'];
 for(const name of forbidden)await put(name,'TEST-ONLY-PRIVATE-CONTENT');
 const matchers=getFileMatchers(pkg.build,'extraResources',output,{macroExpander:value=>value,customBuildOptions:{},globalOutDir:output,defaultSrc:path.join(project,'desktop')});await copyFiles(matchers,undefined,false);
 const shipped=[];async function scan(directory,relative=''){for(const entry of await readdir(directory,{withFileTypes:true})){const name=path.join(relative,entry.name);if(entry.isDirectory())await scan(path.join(directory,entry.name),name);else shipped.push(name);}}await scan(output);
 for(const file of forbidden)assert(!shipped.includes(path.normalize(file)),'Runtime/private file must not ship: '+file);
 for(const file of modules)assert.equal(await readFile(path.join(output,'agent',file),'utf8'),await readFile(path.join(root,'agent',file),'utf8'));
 for(const file of scripts)assert.equal(await readFile(path.join(output,'agent',file),'utf8'),await readFile(path.join(root,'agent',file),'utf8'),'OS launch/control script must ship: '+file);
 assert.equal(await readFile(path.join(output,'agent/native/mac-control'),'utf8'),'disposable native helper fixture');assert(shipped.includes(path.join('agent','node_modules','fixture-runtime','index.js')));assert(!shipped.includes(path.join('agent','node_modules','fixture-runtime','test','private.txt')));
 for(const file of shipped.filter(file=>file.startsWith('web'+path.sep)))assert.deepEqual(await readFile(path.join(output,file)),await readFile(path.join(root,file)));
 const webExpected=[];async function webFiles(directory,relative=''){for(const entry of await readdir(directory,{withFileTypes:true})){const file=path.join(relative,entry.name);if(entry.isDirectory())await webFiles(path.join(directory,entry.name),file);else webExpected.push(path.join('web',file));}}await webFiles(path.join(root,'web'));for(const file of webExpected)assert(shipped.includes(file),'Bundled interface asset missing: '+file);
 console.log('Actual electron-builder resource copy passed: '+modules.length+' agent modules and '+webExpected.length+' web assets retained; '+forbidden.length+' private/runtime/source fixtures excluded. No application installed or signed.');
}finally{await rm(temporary,{recursive:true,force:true});}

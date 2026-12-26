import { lstat, mkdir, mkdtemp, readFile, writeFile, rename, rm, rmdir, chmod, cp, copyFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync, constants } from 'node:fs';
import { LICENSING_SOURCE_FILES, LICENSING_GENERATED_FILES, bundleHash, verifyLicensingBundle } from '../licensing-service/bundle-integrity.mjs';

const repository=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export async function packageLicensingService({sourceRoot=repository,output}) {
  if(typeof output!=='string'||!output)throw new Error('请明确指定新的部署包目录');
  const target=path.resolve(output),parent=path.dirname(target);
  try{await lstat(target);throw Object.assign(new Error('目标已存在，不会覆盖'),{code:'EEXIST'});}catch(error){if(error.code!=='ENOENT')throw error;}
  const stage=await mkdtemp(path.join(parent,'.launchpad-licensing-build-'));let reserved=false;
  try{
    const files=[];
    async function put(relative,bytes){await mkdir(path.dirname(path.join(stage,relative)),{recursive:true,mode:0o755});await writeFile(path.join(stage,relative),bytes,{flag:'wx',mode:0o644});files.push({path:relative,size:bytes.length,sha256:bundleHash(bytes)});}
    for(const relative of LICENSING_SOURCE_FILES){
      const source=path.join(sourceRoot,relative),info=await lstat(source);
      if(!info.isFile()||info.isSymbolicLink()||info.size>8*1024*1024)throw new Error('部署源文件类型 / 大小无效');
      await put(relative,await readFile(source));
    }
    const sourcePackage=JSON.parse(await readFile(path.join(sourceRoot,'licensing-service/package.json'),'utf8'));
    if(typeof sourcePackage.version!=='string'||!/^\d+\.\d+\.\d+$/.test(sourcePackage.version))throw new Error('服务版本无效');
    await put('licensing-service/package.json',Buffer.from(JSON.stringify({name:sourcePackage.name,version:sourcePackage.version,private:true,type:'module',engines:sourcePackage.engines,dependencies:sourcePackage.dependencies},null,2)+'\n'));
    await put('package.json',Buffer.from(JSON.stringify({name:'launchpad-licensing-bundle',version:sourcePackage.version,private:true,type:'commonjs',engines:{node:'>=24'},scripts:{start:'node start.mjs',check:'node licensing-service/preflight.mjs'}},null,2)+'\n'));
    await put('start.mjs',Buffer.from("import {fileURLToPath} from 'node:url';\nimport {inspectServiceDeployment} from './licensing-service/preflight.mjs';\nimport {runLicensingService} from './licensing-service/server.mjs';\ntry {const report=await inspectServiceDeployment(process.env.LAUNCHPAD_LICENSE_CONFIG,{bundleRoot:fileURLToPath(new URL('.',import.meta.url))});if(!report.ok)throw new Error('Preflight failed');await runLicensingService();}\ncatch {console.error('部署包未能启动，请检查完整性、配置、运行时和数据目录；未打印敏感内容。');process.exitCode=1;}\n"));
    const allowed=[...LICENSING_SOURCE_FILES,...LICENSING_GENERATED_FILES,'bundle-manifest.json'],directories=[...new Set(allowed.flatMap(file=>{const parts=file.split('/');return parts.slice(0,-1).map((_,index)=>parts.slice(0,index+1).join('/')+'/');}))].sort();
    await put('.dockerignore',Buffer.from(['**',...directories.map(value=>'!'+value),...allowed.sort().map(value=>'!'+value),''].join('\n')));
    // Use code-point ordering, independent of locale settings on the packaging host.
    files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    await writeFile(path.join(stage,'bundle-manifest.json'),JSON.stringify({schema:1,product:'launchpad-licensing-service',version:sourcePackage.version,files},null,2)+'\n',{flag:'wx',mode:0o644});
    const report=await verifyLicensingBundle(stage);
    await mkdir(target,{mode:0o755});reserved=true;await chmod(stage,0o755);
    if(process.platform==='win32'){
      // Windows cannot rename a directory over the empty directory we reserved.
      // Retain exclusive creation and publish the integrity manifest last.
      for(const name of await readdir(stage))if(name!=='bundle-manifest.json')await cp(path.join(stage,name),path.join(target,name),{recursive:true,errorOnExist:true,force:false});
      await copyFile(path.join(stage,'bundle-manifest.json'),path.join(target,'bundle-manifest.json'),constants.COPYFILE_EXCL);
      await verifyLicensingBundle(target);
    }else await rename(stage,target);
    reserved=false;
    return report;
  }finally{
    if(reserved)await rmdir(target).catch(error=>{if(!['ENOENT','ENOTEMPTY'].includes(error.code))throw error;});
    await rm(stage,{recursive:true,force:true});
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
  try{const [flag,output,...extra]=process.argv.slice(2);if(flag!=='--output'||extra.length)throw new Error('参数无效');console.log(JSON.stringify(await packageLicensingService({output})));}
  catch{console.error('未生成部署包：请检查参数、文件范围和新目标目录；不会覆盖旧包或复制私有配置。');process.exitCode=1;}
}

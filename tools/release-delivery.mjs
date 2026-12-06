import {open} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {releaseDistributionSettings,readReleaseFile,loadReleaseDistribution} from '../licensing-service/release-distribution.mjs';
import {signReleaseCatalog,verifyReleaseCatalog,recommendRelease} from '../agent/release-catalog.mjs';
import {downloadReleaseArtifact} from '../agent/release-download.mjs';
import {verifyLicense} from '../agent/license-credentials.mjs';

export async function releaseDeliveryCommand(args){
  const [command,...rest]=args,options={};
  const allowed={sign:['config','input','private-key-file','key-id','output'],verify:['config'],recommend:['config','target','credential-file','license-keys-file','device-id','installed-build','installed-signer'],download:['config','target','version','directory','installed-build','installed-signer']};
  if(!Object.hasOwn(allowed,command))throw new Error('使用 sign / verify / recommend / download，并提供 --config');
  for(let index=0;index<rest.length;index+=2){const name=rest[index]?.slice(2),value=rest[index+1];if(!rest[index]?.startsWith('--')||!allowed[command].includes(name)||Object.hasOwn(options,name)||!value||value.startsWith('--'))throw new Error('发布工具参数无效');options[name]=value;}
  if(!options.config)throw new Error('需要固定的发布配置文件');
  const configFile=path.resolve(options.config),settings=await releaseDistributionSettings(JSON.parse(await readReleaseFile(configFile,65536)),path.dirname(configFile));
  const at=new Date().toISOString();
  if(command==='sign'){
    for(const name of ['input','private-key-file','key-id','output'])if(!options[name])throw new Error('签发目录缺少必要参数');
    const {lstat}=await import('node:fs/promises'),stat=await lstat(options['private-key-file']);if(process.platform!=='win32'&&(stat.mode&0o077))throw new Error('版本发布私钥必须仅当前用户可读');
    const catalog=JSON.parse(await readReleaseFile(options.input,262144)),privateKey=await readReleaseFile(options['private-key-file'],16384);
    const token=signReleaseCatalog({catalog,privateKey,keyId:options['key-id'],allowedOrigins:settings.allowedOrigins});verifyReleaseCatalog({token,...settings,at});
    const output=await open(options.output,'wx',0o600);try{await output.writeFile(token+'\n');await output.sync();}finally{await output.close();}
    return {signed:true,revision:catalog.revision,path:path.resolve(options.output)};
  }
  const distribution=await loadReleaseDistribution(settings),catalog=distribution.catalog;
  if(command==='verify')return {verified:true,revision:catalog.revision,expiresAt:catalog.expiresAt,versions:catalog.releases.map(value=>value.version)};
  if(!options.target)throw new Error('需要指定目标平台');
  const installedBuild=options['installed-build']===undefined?0:Number(options['installed-build']),installedSigner=options['installed-signer']??null;
  if(command==='download'){
    if(!options.version||!options.directory)throw new Error('下载需要版本与目标目录');
    return downloadReleaseArtifact({catalog,version:options.version,target:options.target,destinationDir:options.directory,installedBuild,installedSigner,minRevision:settings.minRevision});
  }
  let license;
  if(['credential-file','license-keys-file','device-id'].some(name=>options[name])){
    if(['credential-file','license-keys-file','device-id'].some(name=>!options[name]))throw new Error('匹配 Pro 版本需要完整的凭据、授权公钥与本机标识');
    license=verifyLicense({token:(await readReleaseFile(options['credential-file'],16385)).trim(),publicKeys:JSON.parse(await readReleaseFile(options['license-keys-file'],65536)),deviceId:options['device-id'],at});
  }
  const result=recommendRelease(catalog,{target:options.target,license,installedBuild,installedSigner},{at,minRevision:settings.minRevision});
  const summary=value=>value?{version:value.release.version,featureVersion:value.release.featureVersion,build:value.artifact.build,fileName:value.artifact.fileName,blocked:value.blocked}:null;
  return {access:result.access,latestFree:summary(result.latest),pro:summary(result.pro),recommended:summary(result.recommended)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{console.log(JSON.stringify(await releaseDeliveryCommand(process.argv.slice(2)),null,2));}catch{console.error('版本交付操作失败：请检查参数、签名、目录有效期、构建号和文件权限；未覆盖安装包或打印私钥 / 许可。');process.exitCode=1;}}

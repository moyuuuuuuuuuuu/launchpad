import {open,rm,link,lstat,mkdir,realpath,statfs} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import path from 'node:path';
import {assertVerifiedCatalog} from './release-catalog.mjs';
import Core from '../web/release-core.js';

/** Download only. This never executes, installs, replaces the app or touches its data. */
export async function downloadReleaseArtifact({catalog,version,target,destinationDir,installedBuild=0,installedSigner=null,signal,fetcher=fetch,at=new Date().toISOString(),minRevision=0}){
  assertVerifiedCatalog(catalog,{at,minRevision});
  const release=catalog.releases.find(value=>value.version===version),artifact=release?.artifacts.find(value=>value.target===target);if(!artifact)throw new Error('版本目录没有此平台的安装包');
  // Check the exact requested artifact as well as recommendations. Older releases are valid
  // downloads, but Android still needs an upgrade-compatible build and the original signer.
  const blocked=Core.artifactBlock(artifact,{installedBuild,installedSigner});
  if(blocked)throw new Error({'signer-mismatch':'安装包签名与当前应用不一致','compatible-rebuild-required':'需要构建号更高的兼容回退包，不能直接安装低版本 APK','installed-signer-required':'升级前需要读取本机原应用签名，不能推测签名一致'}[blocked]);
  await mkdir(destinationDir,{recursive:true,mode:0o700});const stat=await lstat(destinationDir);if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('下载目录必须是实际文件夹');
  const directory=await realpath(destinationDir),disk=await statfs(directory);if(disk.bavail*disk.bsize<artifact.size+64*1024*1024)throw new Error('下载目录可用空间不足');
  const temporary=path.join(directory,'.launchpad-download-'+randomBytes(16).toString('hex')+'.part'),destination=path.join(directory,artifact.fileName);
  const combined=AbortSignal.any([AbortSignal.timeout(30*60*1000),...(signal?[signal]:[])]);combined.throwIfAborted();let file,response;
  try{
    // Existing files are never overwritten, even when their name and expected hash match.
    try{await lstat(destination);throw new Error('目标文件已存在，请选择其他下载目录');}catch(error){if(error.code!=='ENOENT')throw error;}
    file=await open(temporary,'wx',0o600);
    response=await fetcher(artifact.url,{method:'GET',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',headers:{Accept:'application/octet-stream','Accept-Encoding':'identity'},signal:combined});
    if(!response.ok||response.status!==200||!response.body)throw new Error('下载服务器未返回完整安装包');
    const length=response.headers.get('content-length'),encoding=response.headers.get('content-encoding');
    if(length!==null&&(!/^\d+$/.test(length)||Number(length)!==artifact.size)||encoding&&encoding!=='identity')throw new Error('安装包下载大小或编码不一致');
    const hash=createHash('sha256');let size=0;
    for await(const chunk of response.body){combined.throwIfAborted();if(!(chunk instanceof Uint8Array))throw new Error('安装包数据无效');size+=chunk.length;if(size>artifact.size)throw new Error('安装包超过目录声明的大小');hash.update(chunk);await file.writeFile(chunk);}
    combined.throwIfAborted();if(size!==artifact.size||hash.digest('hex')!==artifact.sha256)throw new Error('安装包 SHA-256 校验失败，未保留可安装文件');
    await file.sync();await file.close();file=null;combined.throwIfAborted();
    await link(temporary,destination);return {path:destination,version,target,size,sha256:artifact.sha256};
  }finally{await Promise.allSettled([response?.body?.cancel(),file?.close()]);await rm(temporary,{force:true});}
}

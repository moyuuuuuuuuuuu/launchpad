import http from 'node:http';
import {chmod,lstat,unlink} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const MAX=4096;
async function readJSON(stream){let size=0;const chunks=[];for await(const chunk of stream){size+=Buffer.byteLength(chunk);if(size>MAX)throw new Error('管理请求过大');chunks.push(Buffer.from(chunk));}return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}
/** Private Unix socket inside the service-owned 0700 data directory; no TCP listener or customer route. */
export async function startOperatorServer({service,dataDir}){
 const socketPath=path.join(path.resolve(dataDir),'operator.sock');if(Buffer.byteLength(socketPath)>100)throw new Error('管理通道目录过长，请使用较短的专用数据目录');
 try{const old=await lstat(socketPath);if(!old.isSocket()||old.uid!==process.getuid())throw new Error('管理通道已有不明文件，已保留');await unlink(socketPath);}catch(error){if(error.code!=='ENOENT')throw error;}
 const server=http.createServer({maxHeaderSize:2048},async(req,res)=>{
  res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');const send=(code,value)=>{if(!res.destroyed){res.writeHead(code);res.end(JSON.stringify(value));}};
  try{if(req.method!=='POST'||req.headers.origin||req.headers['x-launchpad-operator']!=='1')return send(403,{error:'仅允许本机受信管理命令'});
   const methods={'/inspect':'inspectManualSubscriptions','/grant':'grantManualSubscription','/revoke':'revokeManualSubscription'};
   if(!Object.hasOwn(methods,req.url))return send(404,{error:'管理操作不存在'});
   if(req.headers['content-type']!=='application/json'||req.headers['content-encoding']||Number(req.headers['content-length'])>MAX)return send(400,{error:'管理请求格式无效'});
   const input=await readJSON(req);send(200,await service[methods[req.url]](input));
  }catch(error){send(Number.isInteger(error.status)?error.status:400,{error:error.status?error.message:'管理请求未完成，请核对输入与服务状态'});}
 });server.requestTimeout=5000;server.headersTimeout=5000;
 try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});await chmod(socketPath,0o600);const created=await lstat(socketPath);let closePromise;return {socketPath,close(){return closePromise??=(async()=>{server.closeIdleConnections();await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));try{const current=await lstat(socketPath);if(current.ino===created.ino&&current.dev===created.dev)await unlink(socketPath);}catch(error){if(error.code!=='ENOENT')throw error;}})();}};}
 catch(error){server.close();throw error;}
}
export async function runOperator({dataDir,action,input}){
 if(!['inspect','grant','revoke'].includes(action))throw new Error('管理操作无效');const socketPath=path.join(path.resolve(dataDir),'operator.sock'),info=await lstat(socketPath);
 if(!info.isSocket()||info.uid!==process.getuid()||(info.mode&0o077))throw new Error('管理通道权限或归属无效');
 const bytes=Buffer.from(JSON.stringify(input));if(bytes.length>MAX)throw new Error('管理请求过大');
 return new Promise((resolve,reject)=>{const req=http.request({socketPath,path:'/'+action,method:'POST',headers:{'Content-Type':'application/json','Content-Length':bytes.length,'X-Launchpad-Operator':'1'}},async res=>{try{let size=0;const chunks=[];for await(const chunk of res){size+=chunk.length;if(size>262144)throw new Error('管理响应过大');chunks.push(chunk);}const value=JSON.parse(Buffer.concat(chunks));if(res.statusCode!==200)throw Object.assign(new Error(value.error),{status:res.statusCode});resolve(value);}catch(error){reject(error);}});req.setTimeout(6000,()=>req.destroy(new Error('管理请求超时；先查询结果再重试，勿更换授予编号')));req.on('error',reject);req.end(bytes);});
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const [action,flag,dataDir,...extra]=process.argv.slice(2);if(flag!=='--data-dir'||!dataDir||extra.length)throw new Error('用法：node licensing-service/operator.mjs inspect|grant|revoke --data-dir /data；JSON 从标准输入读取');const input=await readJSON(process.stdin);console.log(JSON.stringify(await runOperator({dataDir,action,input})));}
 catch(error){console.error(error.message);process.exitCode=1;}
}

import {mkdtemp,readFile,writeFile,mkdir} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {packageLicensingService} from './package-licensing-service.mjs';

export function nasProbeSource(port=8080,{emailConfigured=false,adminConfigured=false,adminPort=8081}={}){
 if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid local probe port');
 if(typeof emailConfigured!=='boolean')throw new Error('Expected email state must be boolean');
 if(typeof adminConfigured!=='boolean')throw new Error('Expected admin state must be boolean');
 if(!Number.isInteger(adminPort)||adminPort<1||adminPort>65535)throw new Error('Invalid admin probe port');
 return `import assert from "node:assert/strict";
import http from "node:http";
let stage="port-binding";
try {
 const bindings=JSON.parse(process.env.LAUNCHPAD_PROBE_BINDINGS);
 assert.deepEqual(bindings,${JSON.stringify({'8080/tcp':[{HostIp:'127.0.0.1',HostPort:'18096'}],...(adminConfigured?{'8081/tcp':[{HostIp:'127.0.0.1',HostPort:'18097'}]}:{})})});
 const request=(route,extra={})=>new Promise((resolve,reject)=>{
  const req=http.get({hostname:"127.0.0.1",port:${port},path:route,headers:{Host:"launchpad-api.moyuu.ink",...extra}},response=>{let size=0,text="";response.on("data",chunk=>{size+=chunk.length;if(size>16384){response.destroy();reject(new Error("probe response too large"));}else text+=chunk.toString();});response.on("error",reject);response.on("end",()=>resolve({status:response.statusCode,ok:response.statusCode>=200&&response.statusCode<300,json:async()=>JSON.parse(text)}));});
  req.setTimeout(2000,()=>req.destroy(new Error("probe timeout")));req.on("error",reject);
 });
 stage="proxy-health";let ready=false;
 for(let attempt=0;attempt<10;attempt++){try{const response=await request("/healthz");if(response.ok&&(await response.json()).ok===true){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,500));}
 assert(ready);stage="metadata";const metadataResponse=await request("/v1/metadata");assert.equal(metadataResponse.status,200);const metadata=await metadataResponse.json();
 assert.equal(metadata.issuer,"https://launchpad-api.moyuu.ink");assert.equal(metadata.seatLimit,3);assert.equal(metadata.trialDays,7);assert.equal(metadata.paymentsEnabled,false);assert.equal(metadata.emailConfigured,${emailConfigured});assert.equal(metadata.accountExportSupported,true);
 stage="release-catalog";const releases=await request("/v1/releases");assert.equal(releases.status,200);assert.deepEqual(await releases.json(),{configured:false,catalog:null});
 stage="account-auth";assert.equal((await request("/v1/account")).status,401);
 stage="account-export-auth";assert.equal((await request("/v1/account/export")).status,401);
 stage="origin";assert.equal((await request("/v1/metadata",{Origin:"https://blocked.example.test"})).status,403);
 stage="payment-route";assert.equal((await request("/v1/payments")).status,404);
 ${adminConfigured?`stage="admin-proxy";
 const adminRequest=route=>new Promise((resolve,reject)=>{
  const req=http.get({hostname:"127.0.0.1",port:${adminPort},path:route,headers:{Host:"launcher-manager.moyuu.ink"}},response=>{let text="";response.on("data",chunk=>{text+=chunk.toString();if(text.length>16384)response.destroy(new Error("admin response too large"));});response.on("error",reject);response.on("end",()=>resolve({status:response.statusCode,text,headers:response.headers}));});
  req.setTimeout(3000,()=>req.destroy(new Error("admin probe timeout")));req.on("error",reject);
 });
 const page=await adminRequest("/");assert.equal(page.status,200);assert.match(page.text,/启动台/);assert.equal(page.headers["cache-control"],"no-store");
 assert.equal((await adminRequest("/api/session")).status,401);assert.equal((await adminRequest("/api/overview")).status,401);`:''}
 console.log(JSON.stringify({ok:true,proxy:true,hostBinding:"127.0.0.1:18096",issuer:metadata.issuer,seatLimit:metadata.seatLimit,trialDays:metadata.trialDays,emailConfigured:metadata.emailConfigured,paymentsEnabled:metadata.paymentsEnabled,accountExportSupported:metadata.accountExportSupported}));
}catch{console.error("Staging probe failed: "+stage);process.exitCode=1;}
`;
}

/** Private Komodo staging handoff; contains source code, never production secrets or user databases. */
export async function prepareNasDeployment(output,{registryMirror,preloadedImages,imageOrigin,archiveUrl,emailConfigured=false,adminConfigured=false}={}){
 const runtimePolicy=JSON.parse(await readFile(new URL('../deploy/licensing/runtime.json',import.meta.url),'utf8'));
 if(runtimePolicy.databaseEngine==='mysql')throw new Error('旧 NAS 工具仅支持 SQLite 恢复流程；MySQL 请使用 compose.management.yaml 和匹配的停机导入、JSON 快照流程，禁止生成旧恢复脚本');
 if(typeof emailConfigured!=='boolean')throw new Error('Expected email state must be boolean');
 if(typeof adminConfigured!=='boolean')throw new Error('Expected admin state must be boolean');
 if(archiveUrl!==undefined){
  if(typeof archiveUrl!=='string'||archiveUrl.length>4096||/[\s'\\]/.test(archiveUrl))throw new Error('Archive URL must be a public HTTPS URL');
  const url=new URL(archiveUrl);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw new Error('Archive URL must use HTTPS without credentials, query or fragment');
  archiveUrl=url.href;
 }
 if(registryMirror!==undefined&&(typeof registryMirror!=='string'||!/^([a-z0-9]+(?:[.-][a-z0-9]+)+)(?::[0-9]{1,5})?(?:\/[a-z0-9][a-z0-9._-]*)*$/.test(registryMirror)))throw new Error('Registry prefix must have a hostname and optional namespace, without credentials');
 await mkdir(output,{mode:0o700});const bundle=path.join(output,'bundle'),report=await packageLicensingService({output:bundle});
 const runtime=JSON.parse(await readFile(path.join(bundle,'deploy/licensing/runtime.json'),'utf8'));
 const bases=Object.fromEntries(Object.entries(runtime.images).map(([name,value])=>{if(!/^library\/(node|nginx)$/.test(value.repository)||!/^sha256:[a-f0-9]{64}$/.test(value.digest))throw new Error('Invalid official image lock');return [name,(registryMirror?registryMirror+'/':'docker.io/')+value.repository+'@'+value.digest];}));
 let imageGuards='',preload='',offlineChecks=[];
 if(preloadedImages!==undefined){
  const records=JSON.parse(await readFile(preloadedImages,'utf8'));if(records.schema!==1||records.platform!=='linux/amd64')throw new Error('Invalid offline platform');
  const origin=new URL(imageOrigin);if(origin.protocol!=='http:'||origin.origin!==imageOrigin||!/^192\.168\.\d{1,3}\.\d{1,3}$/.test(origin.hostname))throw new Error('Offline transfer must use an explicit private LAN origin');
  preload='set -eu\numask 077\ncache_dir=$(mktemp -d /tmp/launchpad-official-images.XXXXXXXX)\n';
  for(const name of ['node','edge']){
   const record=records.images?.[name],locked=runtime.images[name];
   if(!record||record.indexDigest!==locked.digest||record.repository!==locked.repository||record.archive!==name+'.tar.gz'||!/^sha256:[a-f0-9]{64}$/.test(record.archiveSha256))throw new Error('Offline source mismatch');
   const digest=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
   const decode=(key,expected)=>{if(typeof record.proof?.[key]!=='string'||record.proof[key].length>262144)throw new Error('Offline image proof missing');const bytes=Buffer.from(record.proof[key],'base64');if(digest(bytes)!==expected)throw new Error('Offline image proof invalid');return JSON.parse(bytes);};
   const index=decode('index',locked.digest),platform=index.manifests?.filter(value=>value.platform?.os==='linux'&&value.platform?.architecture==='amd64');if(platform?.length!==1||platform[0].digest!==record.platformDigest)throw new Error('Offline platform not in official index');
   const manifest=decode('platform',platform[0].digest),config=decode('config',manifest.config.digest);
   if(config.os!=='linux'||config.architecture!=='amd64'||record.configDigest!==manifest.config.digest||record.tag!=='launchpad-verified-'+name+':'+record.configDigest.slice(7))throw new Error('Offline image identity mismatch');
   bases[name]=record.tag;
   const guard=`test "$(docker image inspect ${record.tag} --format '{{.Id}}')" = '${record.configDigest}'\n`;
   imageGuards+=guard;
   offlineChecks.push(`test "$(docker image inspect ${record.tag} --format '{{.Id}}' 2>/dev/null)" = '${record.configDigest}'`);
   preload+=`curl --fail --silent --show-error --max-time 240 '${imageOrigin}/${name}.tar.gz' -o "$cache_dir/${name}.tar.gz"\nprintf '%s  %s\\n' '${record.archiveSha256.slice(7)}' "$cache_dir/${name}.tar.gz" | sha256sum -c -\ntimeout --signal=TERM --kill-after=10s 180s docker load -i "$cache_dir/${name}.tar.gz"\n${guard}`;
  }
  preload+="printf '%s\\n' 'Official offline images verified and loaded.'\n";
 }
 const archive=spawnSync(process.platform==='win32'?'tar.exe':'/usr/bin/tar',['-czf','-','-C',bundle,'.'],{env:{...process.env,COPYFILE_DISABLE:'1'},maxBuffer:8*1024*1024});if(archive.status!==0)throw new Error('Could not archive verified source');
 const digest=createHash('sha256').update(archive.stdout).digest('hex'),suffix=report.manifestSha256.slice(0,16),image='launchpad-licensing-staging:'+suffix,edge=image+'-edge';
 const shell=`set -eu
umask 077
command -v timeout >/dev/null
${preload?'if '+offlineChecks.join(' && ')+'; then :; else\n'+preload+'fi\n':''}${imageGuards}task_dir=$(mktemp -d /tmp/launchpad-licensing-build.XXXXXXXX)
${archiveUrl?`curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 90 '${archiveUrl}' -o "$task_dir/bundle.tgz"`:`printf '%s' '${archive.stdout.toString('base64')}' | base64 -d > "$task_dir/bundle.tgz"`}
printf '%s  %s\\n' '${digest}' "$task_dir/bundle.tgz" | sha256sum -c -
mkdir "$task_dir/bundle"
tar -xzf "$task_dir/bundle.tgz" -C "$task_dir/bundle"
if timeout --signal=TERM --kill-after=10s 600s docker build --progress=plain --pull=false --network=none --target service --build-arg NODE_IMAGE=${bases.node} --build-arg EDGE_IMAGE=${bases.edge} --label io.launchpad.bundle=${report.manifestSha256} -f "$task_dir/bundle/deploy/licensing/Dockerfile" -t ${image} "$task_dir/bundle" > "$task_dir/service-build.log" 2>&1; then tail -n 20 "$task_dir/service-build.log"; else tail -n 80 "$task_dir/service-build.log"; exit 1; fi
if timeout --signal=TERM --kill-after=10s 600s docker build --progress=plain --pull=false --network=none --target edge --build-arg NODE_IMAGE=${bases.node} --build-arg EDGE_IMAGE=${bases.edge} --label io.launchpad.bundle=${report.manifestSha256} -f "$task_dir/bundle/deploy/licensing/Dockerfile" -t ${edge} "$task_dir/bundle" > "$task_dir/edge-build.log" 2>&1; then tail -n 20 "$task_dir/edge-build.log"; else tail -n 80 "$task_dir/edge-build.log"; exit 1; fi
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --entrypoint node ${image} --input-type=module -e 'import {verifyLicensingBundle} from "./licensing-service/bundle-integrity.mjs";console.log(JSON.stringify(await verifyLicensingBundle("/app")));'
printf '%s\\n' 'Verified staging images built; payments remain disabled.'
`;
 let compose=(await readFile(path.join(bundle,'deploy/licensing/compose.staging.yaml'),'utf8')).replaceAll('${LAUNCHPAD_IMAGE:?Set the verified local service image}',image).replaceAll('${LAUNCHPAD_EDGE_IMAGE:?Set the verified local edge image}',edge).replaceAll('${LAUNCHPAD_ISSUER:?Set the intended HTTPS issuer}','https://launchpad-api.moyuu.ink');
 if(adminConfigured)compose=compose.replace('- "127.0.0.1:18096:8080"','- "127.0.0.1:18096:8080"\n      - "127.0.0.1:18097:8081"');
 const probe=nasProbeSource(8080,{emailConfigured,adminConfigured});
 const checks=`set -eu
container=$(docker ps -q --filter label=com.docker.compose.project=launchpad-licensing-staging --filter label=com.docker.compose.service=licensing)
case "$container" in ""|*[!a-f0-9]*) printf '%s\\n' 'Expected one staging service container'; exit 1;; esac
bindings=$(docker inspect "$container" --format '{{json .HostConfig.PortBindings}}')
printf '%s' '${probe}' | timeout --signal=TERM --kill-after=5s 40s docker exec -i -e LAUNCHPAD_PROBE_BINDINGS="$bindings" "$container" node --input-type=module
`;
 const recoveryCore=`import assert from "node:assert/strict";
import {readFile,mkdir} from "node:fs/promises";
import {randomBytes,createHash,createPublicKey} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {loadServiceConfig} from "./licensing-service/config.mjs";
import {backupLicensingDatabase,restoreLicensingDatabase} from "./licensing-service/operations.mjs";
import {createLicensingService} from "./licensing-service/service.mjs";
const raw=JSON.parse(await readFile("/config/service.json","utf8"));assert.equal(raw.mode,"development");assert.match(raw.keyId,/^(development-do-not-trust|launchpad-prelaunch-[0-9]{8})$/);
const config=await loadServiceConfig("/config/service.json");assert.equal(config.service.dataDir,"/data");
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const original=sha(await readFile("/data/licensing.sqlite"));
const counts=filename=>{const db=new DatabaseSync(filename,{readOnly:true,allowExtension:false});try{assert.equal(db.prepare("PRAGMA user_version").get().user_version,5);return Object.fromEntries(["accounts","sessions","devices","periods","billing_events","purchase_orders","payment_notifications","device_revocations","manual_subscriptions"].map(name=>[name,db.prepare("SELECT COUNT(*) n FROM "+name).get().n]));}finally{db.close();}};
const expected=counts("/data/licensing.sqlite"),directory="/data/recovery-verification-"+randomBytes(8).toString("hex");await mkdir(directory,{mode:0o700});
await backupLicensingDatabase("/data",directory+"/snapshot.sqlite");await restoreLicensingDatabase(directory+"/snapshot.sqlite",directory+"/restored");
assert.deepEqual(counts(directory+"/restored/licensing.sqlite"),expected);
const restored=await createLicensingService({...config.service,dataDir:directory+"/restored",paymentWorker:false});try{assert.equal(restored.metadata().paymentsEnabled,false);}finally{await restored.close();}
assert.deepEqual(counts(directory+"/restored/licensing.sqlite"),expected);assert.equal(sha(await readFile("/data/licensing.sqlite")),original);
console.log(JSON.stringify({backup:true,restore:true,databaseSchema:5,countsMatch:true,originalUnchanged:true,backupDirectory:directory,issuerFingerprint:sha(createPublicKey(config.service.privateKey).export({type:"spki",format:"pem"}))}));
`;
 const recovery=`set -eu
licensing=launchpad-licensing-staging-licensing-1
edge=launchpad-licensing-staging-edge-1
test "$(docker inspect "$licensing" --format '{{.Config.Image}}')" = '${image}'
trap 'docker start "$licensing" >/dev/null; docker start "$edge" >/dev/null' EXIT
docker stop --time 45 "$edge" "$licensing"
printf '%s' '${recoveryCore}' | timeout --signal=TERM --kill-after=5s 60s docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --volumes-from "$licensing" --entrypoint node ${image} --input-type=module
docker start "$licensing" "$edge"
trap - EXIT
${checks}
`;
 for(const [name,value] of [['bundle.tar.gz',archive.stdout],['komodo-predeploy.sh',shell],['compose.yaml',compose],['komodo-postdeploy.sh',checks],['report.json',JSON.stringify({...report,archiveSha256:digest,...(archiveUrl?{archiveUrl}:{}),image,edge,bases},null,2)+'\n']])await writeFile(path.join(output,name),value,{flag:'wx',mode:0o600});
 if(preload)await writeFile(path.join(output,'komodo-preload.sh'),preload,{flag:'wx',mode:0o600});
 await writeFile(path.join(output,'komodo-staging-recovery.sh'),recovery,{flag:'wx',mode:0o600});
 const payload=JSON.stringify({compose,predeploy:shell,postdeploy:checks,preload,recovery}).replaceAll('<','\\u003c');
 await writeFile(path.join(output,'handoff.html'),`<!doctype html><meta charset="utf-8"><title>启动台 NAS 部署交接</title><style>body{font:16px system-ui;max-width:760px;margin:48px auto;padding:24px;background:#101116;color:#eee}button{font:inherit;padding:12px;margin:8px;border-radius:8px}pre{white-space:pre-wrap;overflow-wrap:anywhere}small{color:#aaa}</style><h1>启动台 NAS 独立预发布服务</h1><p>仅启动台独立预发布 Stack／卷；本机端口 18096；邮件${emailConfigured?'已配置':'关闭'}；购买和正式授权关闭；不创建或更改公网路由。</p><small>部署清单 ${report.manifestSha256}</small><p><button data-copy="preload">复制镜像导入脚本</button><button data-copy="compose">复制 Compose</button><button data-copy="predeploy">复制预部署构建脚本</button><button data-copy="postdeploy">复制部署后检查</button><button data-copy="recovery">复制恢复演练</button></p><p id="status">等待复制</p><pre id="review"></pre><script>const values=${payload};document.querySelector('#review').textContent=values.compose;document.querySelectorAll('button').forEach(button=>button.onclick=async()=>{document.querySelector('#review').textContent=values[button.dataset.copy];await navigator.clipboard.writeText(values[button.dataset.copy]);document.querySelector('#status').textContent='已复制：'+button.textContent;});</script>`,{flag:'wx',mode:0o600});
 return {...report,image,edge,bases,archiveSha256:digest};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
 try{const [output,...args]=process.argv.slice(2),options={},names={'--registry-mirror':'registryMirror','--preloaded-images':'preloadedImages','--image-origin':'imageOrigin','--archive-url':'archiveUrl','--email-configured':'emailConfigured','--admin-configured':'adminConfigured'};if(args.length%2)throw 0;for(let i=0;i<args.length;i+=2){const name=names[args[i]];if(!name||Object.hasOwn(options,name)||!args[i+1])throw 0;if(name==='emailConfigured'||name==='adminConfigured'){if(!['true','false'].includes(args[i+1]))throw 0;options[name]=args[i+1]==='true';}else options[name]=args[i+1];}if(options.registryMirror&&options.preloadedImages)throw 0;const location=output?path.resolve(output):path.join(await mkdtemp(path.join(tmpdir(),'launchpad-nas-kit-')),'kit');const report=await prepareNasDeployment(location,options);console.log(JSON.stringify({output:location,...report}));}
 catch{console.error('NAS staging handoff was not prepared; existing artifacts preserved.');process.exitCode=1;}
}

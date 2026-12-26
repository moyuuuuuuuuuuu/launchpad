import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const LICENSING_SOURCE_FILES=Object.freeze([
  'LICENSE',
  ...['admin-credentials','admin-http','admin-management','admin-password','admin-statistics','auth-crypto','business-settings','bundle-integrity','config','database','exception-reporting','export-admin','http','import-sqlite','manual-subscriptions','management-bridge','managed-mail','mysql-schema','operator','mail-delivery','operations','payment-notifications','preflight','purchase-orders','purchase-pricing','release-distribution','server','service'].map(name=>'licensing-service/'+name+'.mjs'),
  'licensing-service/package-lock.json',
  'admin/dist/index.html','admin/dist/assets/admin.js','admin/dist/assets/admin.css',
  ...['config.example','release-distribution.example','releases.example'].map(name=>'licensing-service/'+name+'.json'),
  ...['data-directory-lock','device-proof','license-credentials','release-catalog','subscription-policy'].map(name=>'agent/'+name+'.mjs'),
  'web/license-core.js','web/release-core.js',
  'deploy/licensing/runtime.json','deploy/licensing/service.example.json','deploy/licensing/launchpad-licensing.service','deploy/licensing/nginx.conf.example',
  'deploy/licensing/Dockerfile','deploy/licensing/nginx-tunnel.conf','deploy/licensing/compose.staging.yaml','deploy/licensing/healthcheck.mjs','deploy/licensing/init-development.mjs','deploy/licensing/configure-admin.mjs',
]);
export const LICENSING_GENERATED_FILES=Object.freeze(['package.json','licensing-service/package.json','start.mjs','.dockerignore']);
export const bundleHash=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function bundleFiles(root) {
  const result=[];
  async function visit(relative){const info=await lstat(path.join(root,relative));if(info.isSymbolicLink())throw new Error('部署包不能包含软链接');if(info.isDirectory()){if(relative.split(path.sep).join('/')==='licensing-service/node_modules')return;for(const name of await readdir(path.join(root,relative)))await visit(path.join(relative,name));}else if(info.isFile())result.push(relative.split(path.sep).join('/'));else throw new Error('部署包文件类型无效');}
  await visit('');return result.sort();
}
/** Detects incomplete/changed bundles. Authenticity still requires a trusted delivery source. */
export async function verifyLicensingBundle(root) {
  const directory=path.resolve(root),file=path.join(directory,'bundle-manifest.json'),info=await lstat(file);
  if(!info.isFile()||info.isSymbolicLink()||info.size>65536)throw new Error('部署清单无效');
  const manifest=JSON.parse(await readFile(file,'utf8'));
  if(!manifest||manifest.schema!==1||manifest.product!=='launchpad-licensing-service'||typeof manifest.version!=='string'||!Array.isArray(manifest.files))throw new Error('部署清单格式无效');
  const expected=[...LICENSING_SOURCE_FILES,...LICENSING_GENERATED_FILES].sort();
  if(manifest.files.length!==expected.length||manifest.files.some((row,index)=>!row||row.path!==expected[index]||!Number.isSafeInteger(row.size)||row.size<0||row.size>8*1024*1024||typeof row.sha256!=='string'||!/^[a-f0-9]{64}$/.test(row.sha256)))throw new Error('部署清单文件范围无效');
  const actual=await bundleFiles(directory),allowed=[...expected,'bundle-manifest.json'].sort();
  if(actual.length!==allowed.length||actual.some((value,index)=>value!==allowed[index]))throw new Error('部署包有缺失或未审阅文件，配置和数据应放在包外');
  for(const row of manifest.files){const target=path.join(directory,row.path),metadata=await lstat(target);if(!metadata.isFile()||metadata.isSymbolicLink()||metadata.size!==row.size||bundleHash(await readFile(target))!==row.sha256)throw new Error('部署包文件校验失败');}
  return {schema:1,product:manifest.product,version:manifest.version,files:expected.length,manifestSha256:bundleHash(await readFile(file))};
}

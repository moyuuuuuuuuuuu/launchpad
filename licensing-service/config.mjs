import { mysqlSettings, databaseFromEnv } from './database.mjs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {createPublicKey} from 'node:crypto';
import { serviceOrigin } from './http.mjs';
import {releaseDistributionSettings,loadReleaseDistribution} from './release-distribution.mjs';
import { createMailDelivery } from './mail-delivery.mjs';
import { createPurchasePricing } from './purchase-pricing.mjs';
import { validAdminPasswordHash } from './admin-http.mjs';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
async function read(filename, secret = false, limit = 65536) {
  const info = await stat(filename);
  if (!info.isFile() || info.size > limit) throw new Error('服务配置或密钥文件类型 / 大小无效');
  if (secret && process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('私钥与认证密钥文件必须仅当前用户可读，请先设置权限 600');
  return readFile(filename, 'utf8');
}
export async function loadServiceConfig(filename, { requireDatabase = true, env = process.env } = {}) {
  if (!filename) throw new Error('请通过 LAUNCHPAD_LICENSE_CONFIG 指定授权服务配置文件');
  const location = path.resolve(filename), base = path.dirname(location), config = JSON.parse(await read(location));
  const allowed = ['mode', 'issuer', 'host', 'port', 'allowedOrigins', 'trustProxy', 'dataDir', 'keyId', 'privateKeyFile', 'authPepperFile', 'releasesFile', 'mail','releaseDistribution','pricing','admin','database'];
  if (!object(config) || Object.keys(config).some(key => !allowed.includes(key)) || !['production', 'development'].includes(config.mode)) throw new Error('授权配置字段或运行模式无效');
  const development = config.mode === 'development'; serviceOrigin(config.issuer, development);
  const resolve = name => { if (typeof config[name] !== 'string' || !config[name]) throw new Error('授权配置缺少必要文件路径'); return path.resolve(base, config[name]); };
  const host = config.host ?? '127.0.0.1', port = config.port ?? 7193;
  if (!['127.0.0.1', '::1'].includes(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('授权服务监听地址 / 端口无效');
  if (config.trustProxy !== undefined && typeof config.trustProxy !== 'boolean') throw new Error('代理配置无效');
  const privateKey = await read(resolve('privateKeyFile'), true, 16384), authPepper = (await read(resolve('authPepperFile'), true, 1024)).trim();
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(authPepper)) throw new Error('认证密钥需要至少 32 字节随机值的 base64url 文本');
  const releases = JSON.parse(await read(resolve('releasesFile')));
  if (!Array.isArray(releases)) throw new Error('正式版本目录无效');
  if (!development && !releases.some(release => release.channel === 'stable' && Date.parse(release.releasedAt) <= Date.now())) throw new Error('生产授权服务需要至少一个已发布的正式版本；当前 Beta 不得冒充正式 Pro');
  let releaseDistribution;
  if(config.releaseDistribution!==undefined){
    const settings=await releaseDistributionSettings(config.releaseDistribution,base);
    if(Object.values(settings.publicKeys).some(value=>createPublicKey(value).equals(createPublicKey(privateKey))))throw new Error('版本发布密钥必须独立于授权签发密钥');
    releaseDistribution=await loadReleaseDistribution(settings);
    // Delivery must preserve the original feature-release date used by fallback licenses.
    for(const release of releaseDistribution.catalog.releases){
      const licensed=releases.find(value=>value.channel==='stable'&&value.version===release.version);
      if(!licensed||licensed.version.split('.').slice(0,2).join('.')!==release.featureVersion||licensed.releasedAt!==release.releasedAt)throw new Error('安装包目录与授权版本目录不一致，不能改变回退基准日期');
    }
  }
  const mailSource=env.LAUNCHPAD_MAIL_SOURCE??'file';
  if(!['file','management'].includes(mailSource))throw new Error('邮件配置来源无效');
  const managedMail=mailSource==='management'?{key:env.CONFIG_ENCRYPTION_KEY}:undefined;
  if(managedMail&&(typeof managedMail.key!=='string'||!/^[a-f0-9]{64}$/i.test(managedMail.key)))throw new Error('后台邮件需要有效的 CONFIG_ENCRYPTION_KEY 加密密钥');
  let deliverCode;
  if (config.mail !== undefined && !managedMail) {
    const mail = config.mail;
    if (!object(mail) || Object.keys(mail).some(key => !['endpoint', 'tokenFile', 'protocol'].includes(key)) || typeof mail.tokenFile !== 'string' || !mail.tokenFile) throw new Error('邮件适配器配置无效');
    const token = (await read(path.resolve(base, mail.tokenFile), true, 4096)).trim();
    deliverCode = createMailDelivery({ endpoint: mail.endpoint, token, protocol: mail.protocol });
  }
  if (config.pricing !== undefined) createPurchasePricing(config.pricing);
  let admin;
  if (config.admin !== undefined) {
    const settings = config.admin;
    if (!object(settings) || Object.keys(settings).some(key => !['origin', 'host', 'port', 'username', 'passwordHashFile'].includes(key)) ||
      typeof settings.username !== 'string' || !/^[A-Za-z0-9_.@-]{1,64}$/.test(settings.username) || typeof settings.passwordHashFile !== 'string' || !settings.passwordHashFile) throw new Error('后台管理配置无效');
    serviceOrigin(settings.origin, development);
    const adminHost = settings.host ?? '127.0.0.1', adminPort = settings.port ?? 7194;
    if (!['127.0.0.1', '::1'].includes(adminHost) || !Number.isInteger(adminPort) || adminPort < 1 || adminPort > 65535 || adminPort === port) throw new Error('后台监听地址或端口无效');
    const passwordHash = (await read(path.resolve(base, settings.passwordHashFile), true, 1024)).trim();
    if (!validAdminPasswordHash(passwordHash)) throw new Error('管理员密码摘要无效');
    admin = { http: { origin: settings.origin, username: settings.username, passwordHash, development }, listen: { host: adminHost, port: adminPort } };
  }
  return { service: { database: config.database ? mysqlSettings(config.database) : requireDatabase ? databaseFromEnv(env) : undefined, dataDir: resolve('dataDir'), keyId: config.keyId, privateKey, authPepper, issuer: config.issuer, releases, deliverCode, ...(managedMail?{managedMail}:{}), pricing: config.pricing },
    http: { issuer: config.issuer, allowedOrigins: config.allowedOrigins ?? [], trustProxy: config.trustProxy ?? false, development,releaseDistribution }, listen: { host, port }, admin };
}

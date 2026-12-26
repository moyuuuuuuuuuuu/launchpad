import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { lockDataDirectory } from '../agent/data-directory-lock.mjs';
import { createPrivateKey, createPublicKey, KeyObject, randomInt } from 'node:crypto';
import { openLicensingDatabase } from './database.mjs';
import { randomToken, identifier, sha256, digestCode, equal, emailAddress, passwordInput, hashPassword, checkPassword, canonical, deviceKey, deviceId, verifyDeviceProof } from './auth-crypto.mjs';
import {createManualSubscriptions,manualSubscriptionEntitlement} from './manual-subscriptions.mjs';
import { calculateSubscription } from '../agent/subscription-policy.mjs';
import { signLicense } from '../agent/license-credentials.mjs';
import { createPurchaseOrders } from './purchase-orders.mjs';
import { createPurchasePricing } from './purchase-pricing.mjs';
import { createPaymentNotifications } from './payment-notifications.mjs';
import { createAdminManagement } from './admin-management.mjs';
import { createBusinessSettings } from './business-settings.mjs';
import { createManagedMailDelivery } from './managed-mail.mjs';

const DAY = 86400000, SESSION_TTL = 7 * DAY, ID = /^[A-Za-z0-9_-]{1,128}$/;
class ServiceError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const fail = (message, status) => { throw new ServiceError(message, status); };
const iso = value => new Date(value).toISOString();
function timestamp(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value)) || iso(Date.parse(value)) !== value) fail('账单时间无效'); return value; }
function external(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) fail('交易或事件标识无效'); return value; }
function amount(value, currency) { if (!Number.isSafeInteger(value) || value <= 0 || value > 100000000 || currency !== 'CNY') fail('交易金额或币种无效'); }

/** Trusted issuing core. Payment ingestion is deliberately absent from the customer HTTP surface. */
export async function createLicensingService({ dataDir, database, privateKey, keyId, authPepper, issuer, releases = [], now = Date.now, deliverCode, managedMail, pricing, paymentWorker = true, onPaymentNotificationEvent = () => {} }) {
  if (pricing !== undefined) createPurchasePricing(pricing);
  if(typeof paymentWorker!=='boolean'||typeof onPaymentNotificationEvent!=='function')throw new Error('支付通知处理配置无效');
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(keyId) || typeof authPepper !== 'string' || authPepper.length < 32 ||
    typeof issuer !== 'string' || !issuer || issuer.length > 200) throw new Error('授权服务缺少签发密钥标识、认证密钥或服务身份');
  const signingKey = privateKey instanceof KeyObject ? privateKey : createPrivateKey(privateKey);
  if (signingKey.type !== 'private' || signingKey.asymmetricKeyType !== 'ec' || signingKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('授权服务需要独立的 P-256 签发私钥');
  const publicKey = createPublicKey(signingKey).export({ type: 'spki', format: 'pem' });
  let store;
  if(managedMail!==undefined){
    if(!managedMail||typeof managedMail!=='object'||Array.isArray(managedMail)||Object.keys(managedMail).some(key=>!['key','fetchImpl'].includes(key)))throw new Error('后台邮件接入配置无效');
    deliverCode=createManagedMailDelivery({key:managedMail.key,...(managedMail.fetchImpl?{fetchImpl:managedMail.fetchImpl}:{}),readSettings:()=>store.db.prepare("SELECT enabled,config_json,secrets_json FROM admin_integrations WHERE kind='mail'").get()});
  }
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const lock = await lockDataDirectory(dataDir);
  try {
    store = await openLicensingDatabase(database, now);
    const legacy = await stat(path.join(dataDir, 'licensing.sqlite')).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (legacy && !(await store.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='sqlite-import-v1'").get())) throw new Error('发现旧 SQLite 数据，请先停服务并执行 MySQL 导入，禁止自动启用空业务库');
  } catch (error) { await store?.close(); await lock.release(); throw error; }
  const closeStore = async () => { try { await store.close(); } finally { await lock.release(); } };
  const db = store.db;
  const get = async (sql, ...args) => (await db.prepare(sql).get(...args)), all = async (sql, ...args) => (await db.prepare(sql).all(...args)), run = async (sql, ...args) => (await db.prepare(sql).run(...args));
  let hashing = 0, closing = false; const pending = new Set();
  try { (await store.transaction(at => calculateSubscription({ releases, at: iso(at) }))); }
  catch (error) { await closeStore(); throw error; }
  const tx = async operation => (await store.transaction(operation));
  const audit = async (account, action, target, at) => (await run('INSERT INTO licensing_audit VALUES(?,?,?,?,?)', identifier('audit'), account, action, target, at));
  let businessSettings;
  try { businessSettings = (await createBusinessSettings({ tx, get, run, fail, audit, pricing })); }
  catch (error) { await closeStore(); throw error; }
  const purchasePricing = { quote: async input => (await businessSettings.quote(input)) };
  async function rate(scope, at, limit, duration) {
    const key = sha256(scope), row = (await get('SELECT * FROM licensing_rates WHERE scope=?', key));
    if (!row || at - row.window_at >= duration) (await run('INSERT INTO licensing_rates VALUES(?,?,1) ON DUPLICATE KEY UPDATE window_at=VALUES(window_at),hits=1', key, at));
    else { if (row.hits >= limit) fail('请求过于频繁，请稍后重试', 429); (await run('UPDATE licensing_rates SET hits=hits+1 WHERE scope=?', key)); }
    (await run('DELETE FROM licensing_rates WHERE window_at<?', at - DAY));
  }
  async function accountForSession(token, at) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail('请登录授权账户', 401);
    const row = (await get('SELECT a.* FROM licensing_sessions s JOIN licensing_accounts a ON a.id=s.account_id WHERE s.hash=? AND s.expires_at>?', sha256(token), at));
    if (!row) fail('登录已过期，请重新登录', 401);
    if (row.state !== 'active') fail('账户已停用，请联系支持', 403);
    return row;
  }
  async function session(account, at) {
    const token = randomToken(); (await run('DELETE FROM licensing_sessions WHERE expires_at<=?', at));
    const old = (await all('SELECT hash FROM licensing_sessions WHERE account_id=? ORDER BY created_at DESC', account.id));
    for (const row of old.slice(9)) (await run('DELETE FROM licensing_sessions WHERE hash=?', row.hash));
    (await run('INSERT INTO licensing_sessions VALUES(?,?,?,?)', sha256(token), account.id, at, at + SESSION_TTL));
    return { token, expiresAt: iso(at + SESSION_TTL) };
  }
  async function entitlement(account, at) {
    const periods = (await all('SELECT * FROM licensing_periods WHERE account_id=? ORDER BY starts_at,id', account.id)).map(row => ({ id: row.id, plan: row.plan, status: row.status, startsAt: row.starts_at,
      endsAt: row.ends_at, paidAt: row.paid_at, anchorDay: row.anchor_day }));
    return manualSubscriptionEntitlement({ periods,grants:(await all('SELECT * FROM licensing_manual_subscriptions WHERE account_id=? ORDER BY starts_at,id',account.id)), releases, at: iso(at), trial: account.trial_start === null ? null : { startsAt: iso(account.trial_start), endsAt: iso(account.trial_end) } });
  }
  async function accountView(account, at) {
    const activeDevices = (await all("SELECT id,name,state,created_at,last_seen FROM licensing_devices WHERE account_id=? AND state='active' ORDER BY created_at", account.id));
    const recentReleased = (await all("SELECT id,name,state,created_at,last_seen FROM licensing_devices WHERE account_id=? AND state='released' ORDER BY last_seen DESC,id DESC LIMIT 20", account.id));
    const devices = [...activeDevices,...recentReleased].map(row => ({ id: row.id, name: row.name, state: row.state, createdAt: iso(row.created_at), lastSeenAt: iso(row.last_seen) }));
    return { id: account.id, email: account.email, createdAt: iso(account.created_at), entitlement: (await entitlement(account, at)), seatLimit: 3,
      seatsUsed: activeDevices.length, devices };
  }
  async function unresolvedFullRefund(accountId) {
    const rows=(await all(`SELECT n.payload,n.fingerprint FROM licensing_payment_notifications n JOIN licensing_purchase_orders o
      ON o.provider=n.provider AND o.merchant_order_id=n.merchant_order_id AND o.transaction_id=n.transaction_id
      JOIN licensing_periods p ON p.id=o.period_id WHERE o.account_id=? AND p.status='paid' AND n.type='refunded' AND n.state<>'applied'`,accountId));
    return rows.some(row=>{try{const payload=JSON.parse(row.payload);return sha256(canonical(payload))!==row.fingerprint||payload.full===true;}catch{return true;}});
  }
  async function issue(device, at) {
    const account = (await get('SELECT * FROM licensing_accounts WHERE id=?', device.account_id)), rights = (await entitlement(account, at));
    const revoked = device.state !== 'active' || account.state !== 'active';
    // Preserve existing credentials while preventing a new lease before a known full refund is resolved.
    if(!revoked&&(await unresolvedFullRefund(account.id)))fail('退款状态正在核对，请稍后刷新；原本机凭据已保留',503);
    const activeEnd = revoked ? 0 : Math.max(rights.subscription.active ? Date.parse(rights.subscription.endsAt) : 0, rights.trial.active ? account.trial_end : 0);
    const claims = { schema: 2, product: 'launchpad-pro', licenseId: 'license_' + account.id, subjectId: account.id, deviceId: device.id, issuedAt: iso(at),
      subscriptionUntil: rights.subscription.endsAt, trialUntil: account.trial_end === null ? null : iso(account.trial_end), fallbackFeatureVersion: rights.fallback.featureVersion,
      leaseUntil: activeEnd > at ? iso(Math.min(at + 30 * DAY, activeEnd)) : null, revision: device.revision,
      deviceStatus: revoked ? 'revoked' : 'active', changeReason: account.state !== 'active' ? 'account-disabled' : device.reason };
    return { credential: signLicense({ claims, privateKey: signingKey, keyId }), deviceId: device.id, revision: device.revision,
      priorAccountRevocations: (await all('SELECT credential FROM licensing_device_revocations WHERE device_id=? AND account_id<>? ORDER BY revision',device.id,device.account_id)).map(row=>row.credential),
      status: claims.deviceStatus, entitlement: rights, refreshAfter: iso(at + DAY), serverTime: iso(at) };
  }
  async function bump(accountId, reason, at) { (await run('UPDATE licensing_devices SET revision=revision+1,reason=? WHERE account_id=?', reason, accountId)); (await audit(accountId, reason, null, at)); }
  async function withHash(operation) {
    if (hashing >= 2) fail('认证服务繁忙，请稍后重试', 429);
    hashing++; try { return await operation(); } finally { hashing--; }
  }
  async function consumeCode(input, purpose, operation) {
    const result = (await tx(async at => {
      const row = (await get('SELECT * FROM licensing_verification WHERE id=?', typeof input.challengeId === 'string' ? input.challengeId : ''));
      if (!row || row.purpose !== purpose || !row.delivered || row.used_at !== null || row.expires_at <= at || row.attempts >= 5) return { error: new ServiceError('验证码无效、已使用或已过期', 403) };
      (await run('UPDATE licensing_verification SET attempts=attempts+1 WHERE id=?', row.id));
      if (!equal(row.digest, digestCode(authPepper, row.id, row.email, purpose, String(input.code)))) return { error: new ServiceError('验证码不正确', 403) };
      (await run('UPDATE licensing_verification SET used_at=? WHERE id=?', at, row.id));
      try { return { value: await operation(row.email, at) }; } catch (error) { if (error instanceof ServiceError) return { error }; throw error; }
    }));
    if (result.error) throw result.error; return result.value;
  }
  async function consumeDevice(input, action, token, operation) {
    const result = (await tx(async at => {
      const row = (await get('SELECT * FROM licensing_device_challenges WHERE id=?', typeof input.challengeId === 'string' ? input.challengeId : ''));
      if (!row || row.action !== action || row.used_at !== null || row.expires_at <= at || row.attempts >= 5) return { error: new ServiceError('设备身份校验已失效，请重新发起', 403) };
      const account = action === 'refresh' ? null : (await accountForSession(token, at));
      if (account && row.account_id !== account.id) return { error: new ServiceError('设备校验不属于当前账户', 403) };
      (await run('UPDATE licensing_device_challenges SET attempts=attempts+1 WHERE id=?', row.id));
      if (!verifyDeviceProof(JSON.parse(row.payload), JSON.parse(row.public_key), input.signature)) return { error: new ServiceError('设备身份签名无效', 403) };
      (await run('UPDATE licensing_device_challenges SET used_at=? WHERE id=?', at, row.id));
      try { return { value: await operation(row, account, at) }; } catch (error) { if (error instanceof ServiceError) return { error }; throw error; }
    }));
    if (result.error) throw result.error; return result.value;
  }
  async function activateSeat(challenge, account, name, at, beginTrial = false) {
    if (typeof name !== 'string' || !name.trim() || name.length > 60) fail('设备名称需要 1–60 个字符');
    if((await unresolvedFullRefund(account.id)))fail('退款状态正在核对，请稍后激活；原设备记录已保留',503);
    const old = (await get('SELECT * FROM licensing_devices WHERE id=?', challenge.device_id));
    if (old && old.account_id !== account.id && old.state === 'active') fail('此设备仍绑定其他账户，请先解绑或找回原账户', 409);
    const occupied = (await get("SELECT COUNT(*) total FROM licensing_devices WHERE account_id=? AND state='active'", account.id)).total;
    if (!(old?.account_id === account.id && old.state === 'active') && occupied >= 3) fail('已激活 3 台设备，请先解绑一台旧设备', 409);
    const previousTrial = (await get('SELECT * FROM licensing_trial_devices WHERE device_id=?', challenge.device_id));
    let rights = (await entitlement(account, at));
    if (beginTrial) {
      if (!releases.some(release => release.channel === 'stable' && Date.parse(release.releasedAt) <= at)) fail('正式 Pro 版本尚未开放，暂不能开始试用', 503);
      if (rights.subscription.active) fail('已有有效订阅，无需消耗试用');
      if (account.trial_start !== null && !rights.trial.active) fail('此账户的 7 天试用已使用', 409);
      if (previousTrial && previousTrial.account_id !== account.id) fail('此设备已经使用过试用，不能通过其他账户重复领取', 409);
    }
    if (!beginTrial && !rights.subscription.active && !rights.trial.active && !rights.fallback.featureVersion) fail('请先主动开始试用或恢复已购买的订阅', 403);
    if ((beginTrial || rights.trial.active && !rights.subscription.active) && previousTrial && previousTrial.account_id !== account.id) fail('此设备已使用其他账户的试用，请恢复正式订阅', 409);
    let revocation = null;
    if (old && old.account_id !== account.id) {
      if(!(await get('SELECT account_id FROM licensing_device_revocations WHERE device_id=? AND account_id=?',old.id,old.account_id))&&(await get('SELECT COUNT(*) total FROM licensing_device_revocations WHERE device_id=?',old.id)).total>=32)fail('此设备账户迁移记录已达上限，请联系支持；原设备绑定已保留',409);
      revocation = (await issue(old, at)).credential;
      (await run('INSERT INTO licensing_device_revocations VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE revision=VALUES(revision),credential=VALUES(credential),created_at=VALUES(created_at)',old.id,old.account_id,old.revision,revocation,at));
    }
    if (beginTrial && account.trial_start === null) {
      (await run('UPDATE licensing_accounts SET trial_start=?,trial_end=? WHERE id=?', at, at + 7 * DAY, account.id));
      account = (await get('SELECT * FROM licensing_accounts WHERE id=?', account.id)); rights = (await entitlement(account, at)); (await audit(account.id, 'trial-start', challenge.device_id, at));
    }
    if ((beginTrial || rights.trial.active && !rights.subscription.active) && !previousTrial) (await run('INSERT INTO licensing_trial_devices VALUES(?,?,?)', challenge.device_id, account.id, at));
    if (old) (await run("UPDATE licensing_devices SET account_id=?,public_key=?,name=?,state='active',revision=revision+1,reason='issued',last_seen=? WHERE id=?", account.id, challenge.public_key, name.trim(), at, challenge.device_id));
    else (await run("INSERT INTO licensing_devices VALUES(?,?,?,?,'active',1,'issued',?,?)", challenge.device_id, account.id, challenge.public_key, name.trim(), at, at));
    (await audit(account.id, 'seat-activate', challenge.device_id, at));
    return { ...(await issue((await get('SELECT * FROM licensing_devices WHERE id=?', challenge.device_id)), at)), ...(revocation ? { priorAccountRevocation: revocation } : {}) };
  }
  async function billingEvent(provider, eventId, type, payload, accountId, at, work) {
    const fingerprint = sha256(canonical(payload)), previous = (await get('SELECT * FROM licensing_billing_events WHERE provider=? AND event_id=?', provider, eventId));
    if (previous) { if (previous.type !== type || previous.fingerprint !== fingerprint) fail('同一支付事件内容冲突', 409); return { duplicate: true }; }
    const result = await work();
    (await run('INSERT INTO licensing_billing_events VALUES(?,?,?,?,?,?)', provider, eventId, type, fingerprint, accountId, at));
    return result;
  }
  async function recordPayment(input, at) {
    const provider = external(input.provider), eventId = external(input.eventId), externalId = external(input.transactionId); amount(input.amountFen, input.currency);
    if (typeof input.accountId !== 'string' || !ID.test(input.accountId)) fail('订单账户无效');
    const period = { id: 'p_' + sha256(provider + ':' + externalId).slice(0, 48), plan: input.plan, status: 'paid', startsAt: timestamp(input.startsAt), endsAt: timestamp(input.endsAt), paidAt: timestamp(input.paidAt), anchorDay: input.anchorDay ?? new Date(input.startsAt).getUTCDate() };
    calculateSubscription({ periods: [period], releases, at: period.paidAt });
    const payload = { ...period, provider, transactionId: externalId, accountId: input.accountId, amountFen: input.amountFen, currency: input.currency };
    if (!(await get('SELECT id FROM licensing_accounts WHERE id=?', input.accountId))) fail('订单账户不存在', 404);
    if (Date.parse(period.paidAt) > at + 300000) fail('付款时间晚于服务时间，请核实渠道时钟');
    return (await billingEvent(provider, eventId, 'paid', payload, input.accountId, at, async () => {
      const old = (await get('SELECT * FROM licensing_periods WHERE provider=? AND external_id=?', provider, externalId));
      if (old) {
        if (old.account_id !== input.accountId || old.plan !== period.plan || old.starts_at !== period.startsAt || old.ends_at !== period.endsAt || old.paid_at !== period.paidAt || old.amount_fen !== input.amountFen || old.currency !== input.currency || old.anchor_day !== (input.anchorDay ?? new Date(period.startsAt).getUTCDate())) fail('同一交易已记录为不同订阅，未重复发放', 409);
        return { duplicate: true };
      }
      const refund = (await get('SELECT * FROM licensing_refunds WHERE provider=? AND external_id=?', provider, externalId));
      if (refund && (refund.amount_fen !== input.amountFen || refund.currency !== input.currency)) fail('退款金额与付款不一致，需核实后处理，未发放授权', 409);
      (await run('INSERT INTO licensing_periods VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', period.id, input.accountId, provider, externalId, period.plan, refund ? 'refunded' : 'paid', period.startsAt, period.endsAt, period.paidAt,
        input.anchorDay ?? new Date(period.startsAt).getUTCDate(), input.amountFen, input.currency));
      (await bump(input.accountId, refund ? 'refund' : 'purchase', at)); return { recorded: true, refunded: !!refund };
    }));
  }
  const api = {
    metadata() { return { issuer, keyId, publicKey, seatLimit: 3, trialDays: 7, maximumLeaseDays: 30, accountExportSupported: true, emailConfigured: typeof deliverCode === 'function', paymentsEnabled: false }; },
    async currentMetadata() {
      try{return {...api.metadata(),emailConfigured:typeof deliverCode==='function'&&(typeof deliverCode.configured!=='function'||await deliverCode.configured())};}
      catch{fail('邮件配置暂不可用，请稍后重试',503);}
    },
    async checkRequestRate(address, authentication = false) {
      if (typeof address !== 'string' || !address || address.length > 80) fail('请求来源无效');
      return (await tx(async at => { (await rate('http:' + address, at, 120, 60000)); if (authentication) (await rate('http-auth:' + address, at, 30, 60000)); return { ok: true }; }));
    },
    async requestCode(input) {
      const email = emailAddress(input.email), purpose = input.purpose;
      if (!['register', 'recover'].includes(purpose)) fail('验证码用途无效');
      let configured=typeof deliverCode==='function';
      if(configured&&typeof deliverCode.configured==='function'){try{configured=await deliverCode.configured();}catch{fail('邮件配置暂不可用，请稍后重试',503);}}
      if (!configured) fail('邮件通道尚未配置，暂不能注册或找回账户', 503);
      const code = String(randomInt(100000, 1000000)), challengeId = identifier('email');
      const expiresAt = (await tx(async at => {
        (await rate('email:' + email, at, 1, 60000)); (await run('DELETE FROM licensing_verification WHERE expires_at<?', at - DAY));
        (await run('INSERT INTO licensing_verification(id,email,purpose,digest,expires_at) VALUES(?,?,?,?,?)', challengeId, email, purpose, digestCode(authPepper, challengeId, email, purpose, code), at + 600000));
        return iso(at + 600000);
      }));
      try { await deliverCode({ messageId: challengeId, email, purpose, code, expiresAt }); (await tx(async () => (await run('UPDATE licensing_verification SET delivered=1 WHERE id=?', challengeId)))); }
      catch { (await tx(async at => (await run('UPDATE licensing_verification SET used_at=? WHERE id=?', at, challengeId)))); fail('邮件发送未确认，请稍后重试', 503); }
      return { challengeId, expiresAt };
    },
    register(input) {
      return withHash(async () => {
        const passwordHash = await hashPassword(input.password), recoveryKey = randomToken();
        return (await consumeCode(input, 'register', async (email, at) => {
          if ((await get('SELECT id FROM licensing_accounts WHERE email=?', email))) fail('该邮箱已注册，请登录或找回账户', 409);
          const id = identifier('acct'); (await run("INSERT INTO licensing_accounts VALUES(?,?,?,?,'active',?,NULL,NULL)", id, email, passwordHash, sha256(recoveryKey), at));
          const account = (await get('SELECT * FROM licensing_accounts WHERE id=?', id)); (await audit(id, 'register', null, at));
          return { session: (await session(account, at)), account: (await accountView(account, at)), recoveryKey };
        }));
      });
    },
    login(input) {
      return withHash(async () => {
        const email = emailAddress(input.email);
        const account = (await tx(async at => { (await rate('login:' + email, at, 10, 600000)); return (await get('SELECT * FROM licensing_accounts WHERE email=?', email)); }));
        // Unknown accounts perform the same KDF work; no plaintext or reusable password is retained.
        const dummy = 'scrypt$32768$8$1$' + '0'.repeat(32) + '$' + 'A'.repeat(86);
        const valid = await checkPassword(input.password, account?.password_hash || dummy);
        if (!valid || !account || account.state !== 'active') fail('邮箱或密码不正确，或账户暂不可用', 401);
        return (await tx(async at => { const current = (await get('SELECT * FROM licensing_accounts WHERE id=?', account.id)); if (current.password_hash !== account.password_hash || current.state !== 'active') fail('账户状态已改变，请重新登录', 401); (await audit(current.id, 'login', null, at)); return { session: (await session(current, at)), account: (await accountView(current, at)) }; }));
      });
    },
    async logout(token) { return (await tx(async () => { if (typeof token === 'string') (await run('DELETE FROM licensing_sessions WHERE hash=?', sha256(token))); return { ok: true }; })); },
    async getAccount(token) { return (await tx(async at => (await accountView((await accountForSession(token, at)), at)))); },
    async exportAccount(token) { return (await tx(async at => {
      const owner = (await accountForSession(token, at));
      (await rate('account-export:' + owner.id, at, 3, 600000));
      const rows = async (sql, ...args) => { const result=(await all(sql,...args));if(result.length>2000)fail('账户资料超过客户端导出上限，原记录未改动',413);return result; };
      const devices=(await rows('SELECT id,name,state,revision,created_at,last_seen FROM licensing_devices WHERE account_id=? ORDER BY created_at,id LIMIT 2001',owner.id))
        .map(r=>({id:r.id,name:r.name,state:r.state,revision:r.revision,createdAt:iso(r.created_at),lastSeenAt:iso(r.last_seen)}));
      const paidPeriods=(await rows('SELECT id,provider,external_id,plan,status,starts_at,ends_at,paid_at,amount_fen,currency FROM licensing_periods WHERE account_id=? ORDER BY starts_at,id LIMIT 2001',owner.id))
        .map(r=>({id:r.id,provider:r.provider,transactionId:r.external_id,plan:r.plan,status:r.status,startsAt:r.starts_at,endsAt:r.ends_at,paidAt:r.paid_at,amountFen:r.amount_fen,currency:r.currency}));
      const manualSubscriptions=(await rows('SELECT id,plan,state,starts_at,ends_at,counts_for_fallback,created_at,revoked_at FROM licensing_manual_subscriptions WHERE account_id=? ORDER BY created_at,id LIMIT 2001',owner.id))
        .map(r=>({id:r.id,source:'manual',plan:r.plan,state:r.state,startsAt:r.starts_at,endsAt:r.ends_at,countsForFallback:r.counts_for_fallback===1,createdAt:iso(r.created_at),revokedAt:r.revoked_at===null?null:iso(r.revoked_at)}));
      const orders=(await rows('SELECT id,provider,merchant_order_id,plan,price_id,amount_fen,currency,state,created_at,expires_at,transaction_id,period_id,closed_at FROM licensing_purchase_orders WHERE account_id=? ORDER BY created_at,id LIMIT 2001',owner.id))
        .map(r=>({id:r.id,provider:r.provider,merchantOrderId:r.merchant_order_id,plan:r.plan,priceId:r.price_id,amountFen:r.amount_fen,currency:r.currency,state:r.state,createdAt:iso(r.created_at),expiresAt:iso(r.expires_at),transactionId:r.transaction_id,periodId:r.period_id,closedAt:r.closed_at}));
      const refunds=(await rows('SELECT r.provider,r.external_id,r.amount_fen,r.currency,r.refunded_at FROM licensing_refunds r JOIN licensing_periods p ON p.provider=r.provider AND p.external_id=r.external_id WHERE p.account_id=? ORDER BY r.refunded_at,r.external_id LIMIT 2001',owner.id))
        .map(r=>({provider:r.provider,transactionId:r.external_id,amountFen:r.amount_fen,currency:r.currency,refundedAt:r.refunded_at}));
      const activity=(await rows('SELECT action,target,at FROM licensing_audit WHERE account_id=? ORDER BY at,id LIMIT 2001',owner.id)).map(r=>({action:r.action,target:r.target,at:iso(r.at)}));
      const sessions=(await rows('SELECT created_at,expires_at FROM licensing_sessions WHERE account_id=? ORDER BY created_at LIMIT 2001',owner.id)).map(r=>({createdAt:iso(r.created_at),expiresAt:iso(r.expires_at)}));
      const result={type:'launchpad-account-export',schema:1,issuer,exportedAt:iso(at),
        account:{id:owner.id,email:owner.email,state:owner.state,createdAt:iso(owner.created_at)},entitlement:(await entitlement(owner,at)),
        devices,paidPeriods,manualSubscriptions,orders,refunds,activity,sessions,
        scope:{included:['account','entitlement','devices','paidPeriods','manualSubscriptions','orders','refunds','activity','sessionDates'],
          excluded:['authenticationSecrets','signedCredentials','internalOperatorNotes','rawPaymentNotifications','localComputerAndClientData']}};
      if(Buffer.byteLength(JSON.stringify(result))>512*1024)fail('账户资料超过客户端导出上限，原记录未改动',413);
      (await audit(owner.id,'account-export',null,at));return result;
    })); },
    async recover(input) {
      if (input.recoveryKey !== undefined) { const email = emailAddress(input.email); (await tx(async at => (await rate('recovery:' + email, at, 5, 3600000)))); }
      return withHash(async () => {
        const passwordHash = await hashPassword(input.password), recoveryKey = randomToken();
        const replace = async (account, at) => {
          if (!account || account.state !== 'active') fail('找回信息无效或账户暂不可用', 403);
          (await run('UPDATE licensing_accounts SET password_hash=?,recovery_hash=? WHERE id=?', passwordHash, sha256(recoveryKey), account.id));
          (await run('DELETE FROM licensing_sessions WHERE account_id=?', account.id)); (await audit(account.id, 'password-recovery', null, at));
          return { session: (await session(account, at)), account: (await accountView(account, at)), recoveryKey };
        };
        if (input.recoveryKey !== undefined) {
          const email = emailAddress(input.email);
          return (await tx(async at => { const account = (await get('SELECT * FROM licensing_accounts WHERE email=?', email));
            if (typeof input.recoveryKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.recoveryKey) || !account || !equal(account.recovery_hash, sha256(input.recoveryKey))) fail('找回信息无效或账户暂不可用', 403);
            return (await replace(account, at)); }));
        }
        return (await consumeCode(input, 'recover', async (email, at) => (await replace((await get('SELECT * FROM licensing_accounts WHERE email=?', email)), at))));
      });
    },
    async challenge(input, token) {
      const key = deviceKey(input.publicKey), id = deviceId(key), action = input.action;
      if (!['activate', 'trial', 'refresh'].includes(action)) fail('设备验证用途无效');
      return (await tx(async at => {
        const account = action === 'refresh' ? null : (await accountForSession(token, at));
        const existing = (await get('SELECT public_key FROM licensing_devices WHERE id=?', id));
        if (action === 'refresh' && (!existing || canonical(JSON.parse(existing.public_key)) !== canonical(key))) fail('设备尚未激活，请先登录恢复授权', 404);
        (await rate('device-challenge:' + id, at, 30, 60000)); (await run('DELETE FROM licensing_device_challenges WHERE expires_at<?', at - DAY));
        const payload = { schema: 1, purpose: 'launchpad-license-device', issuer, id: identifier('proof'), action, deviceId: id, accountId: account?.id || null, nonce: randomToken(), expiresAt: iso(at + 300000) };
        (await run('INSERT INTO licensing_device_challenges(id,device_id,public_key,account_id,action,payload,expires_at) VALUES(?,?,?,?,?,?,?)', payload.id, id, JSON.stringify(key), account?.id || null, action, JSON.stringify(payload), at + 300000));
        return payload;
      }));
    },
    async activate(input, token) { return (await consumeDevice(input, 'activate', token, async (proof, account, at) => (await activateSeat(proof, account, input.name, at)))); },
    async startTrial(input, token) { return (await consumeDevice(input, 'trial', token, async (proof, account, at) => (await activateSeat(proof, account, input.name, at, true)))); },
    async refresh(input) { return (await consumeDevice(input, 'refresh', null, async (proof, _account, at) => {
      const device = (await get('SELECT * FROM licensing_devices WHERE id=?', proof.device_id));
      if (!device || canonical(JSON.parse(device.public_key)) !== canonical(JSON.parse(proof.public_key))) fail('设备身份已改变，请重新登录恢复授权', 403);
      (await run('UPDATE licensing_devices SET last_seen=? WHERE id=?', at, device.id)); return (await issue(device, at));
    })); },
    async releaseDevice(id, token) { return (await tx(async at => {
      const account = (await accountForSession(token, at)), device = (await get('SELECT * FROM licensing_devices WHERE id=? AND account_id=?', id, account.id));
      if (!device) fail('设备不存在或不属于当前账户', 404);
      if (device.state === 'active') { (await run("UPDATE licensing_devices SET state='released',revision=revision+1,reason='seat-release' WHERE id=?", id)); (await audit(account.id, 'seat-release', id, at)); }
      return (await issue((await get('SELECT * FROM licensing_devices WHERE id=?', id)), at));
    })); },
    // Trusted operator APIs only. Payment adapters use the immutable purchase-order methods below.
    ...createAdminManagement({ tx, get, all, run, fail, audit, accountView, api: () => api }),
    adminBusinessSettings: businessSettings.adminBusinessSettings,
    adminUpdateBusinessSettings: businessSettings.adminUpdateBusinessSettings,
    ...createManualSubscriptions({tx,get,all,run,fail,audit,bump,accountView}),
    ...createPurchaseOrders({tx,get,all,run,fail,recordPayment,entitlement,audit,releases,purchasePricing}),
    ...createPaymentNotifications({tx,get,all,run,fail,audit,payments:()=>api}),
    async applyVerifiedPayment(input) { return (await tx(async at => (await recordPayment(input, at)))); },
    async applyVerifiedRefund(input) {
      const provider = external(input.provider), eventId = external(input.eventId), externalId = external(input.transactionId); amount(input.amountFen, input.currency); timestamp(input.refundedAt);
      if (input.full !== true) fail('部分退款需要渠道账期分配，暂不自动更改授权', 409);
      const payload = { provider, transactionId: externalId, amountFen: input.amountFen, currency: input.currency, refundedAt: input.refundedAt, full: true };
      return (await tx(async at => {
        if (Date.parse(input.refundedAt) > at + 300000) fail('退款时间晚于服务时间，请核实渠道时钟');
        const period = (await get('SELECT * FROM licensing_periods WHERE provider=? AND external_id=?', provider, externalId));
        return (await billingEvent(provider, eventId, 'refunded', payload, period?.account_id || null, at, async () => {
          const old = (await get('SELECT * FROM licensing_refunds WHERE provider=? AND external_id=?', provider, externalId));
          if (old) { if (old.amount_fen !== input.amountFen || old.currency !== input.currency) fail('同一交易退款内容冲突', 409); return { duplicate: true }; }
          if (period && (period.amount_fen !== input.amountFen || period.currency !== input.currency)) fail('全额退款与原订单金额不一致，未更改授权', 409);
          (await run('INSERT INTO licensing_refunds VALUES(?,?,?,?,?)', provider, externalId, input.amountFen, input.currency, input.refundedAt));
          if (period) { (await run("UPDATE licensing_periods SET status='refunded' WHERE id=?", period.id)); (await bump(period.account_id, 'refund', at)); }
          return { recorded: true, waitingForPayment: !period };
        }));
      }));
    },
    async setAccountState(accountId, state) { if (!['active', 'disabled'].includes(state)) fail('账户状态无效'); return (await tx(async at => {
      const account = (await get('SELECT * FROM licensing_accounts WHERE id=?', accountId)); if (!account) fail('账户不存在', 404);
      if (account.state !== state) { (await run('UPDATE licensing_accounts SET state=? WHERE id=?', state, accountId)); (await run('DELETE FROM licensing_sessions WHERE account_id=?', accountId)); (await bump(accountId, state === 'disabled' ? 'account-disabled' : 'refresh', at)); }
      return { ok: true };
    })); },
  };
  for (const [name, operation] of Object.entries(api)) api[name] = (...args) => {
    if (closing) fail('授权服务正在关闭', 503);
    const result = operation(...args);
    if (result && typeof result.then === 'function') { pending.add(result); result.then(() => pending.delete(result), () => pending.delete(result)); }
    return result;
  };
  let paymentTimer,workerBlockedUntil=0,lastReviewCount=0, workerRunning;
  const report=value=>{try{onPaymentNotificationEvent(value);}catch{}};
  const processNotifications=async ()=>{
    if(closing||Date.now()<workerBlockedUntil)return;
    try{
      const raw=now();if(!Number.isSafeInteger(raw)||raw<0)throw new Error('Invalid service clock');
      const at=Math.max(raw,Number((await get("SELECT value FROM licensing_meta WHERE meta_key='clock'")).value));
      if((await get("SELECT id FROM licensing_payment_notifications WHERE state='pending' AND retry_at<=? LIMIT 1",at)))(await api.processPaymentNotifications({limit:20}));
      const count=(await get("SELECT COUNT(*) n FROM licensing_payment_notifications WHERE state='review'")).n;
      if(count!==lastReviewCount){lastReviewCount=count;report({event:'payment-notifications-review',count});}
    }catch{workerBlockedUntil=Date.now()+60000;report({event:'payment-notifications-deferred'});}
  };
  const tick = () => {
    if (closing || workerRunning) return;
    workerRunning = processNotifications().finally(() => { workerRunning = undefined; });
    return workerRunning;
  };
  if(paymentWorker){await tick();paymentTimer=setInterval(tick,1000);paymentTimer.unref();}
  api.close = async () => { closing = true; clearInterval(paymentTimer); await workerRunning; await Promise.allSettled([...pending]); await closeStore(); };
  return api;
}

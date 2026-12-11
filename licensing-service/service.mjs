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

const DAY = 86400000, SESSION_TTL = 7 * DAY, ID = /^[A-Za-z0-9_-]{1,128}$/;
class ServiceError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const fail = (message, status) => { throw new ServiceError(message, status); };
const iso = value => new Date(value).toISOString();
function timestamp(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value)) || iso(Date.parse(value)) !== value) fail('账单时间无效'); return value; }
function external(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) fail('交易或事件标识无效'); return value; }
function amount(value, currency) { if (!Number.isSafeInteger(value) || value <= 0 || value > 100000000 || currency !== 'CNY') fail('交易金额或币种无效'); }

/** Trusted issuing core. Payment ingestion is deliberately absent from the customer HTTP surface. */
export async function createLicensingService({ dataDir, privateKey, keyId, authPepper, issuer, releases = [], now = Date.now, deliverCode, pricing, paymentWorker = true, onPaymentNotificationEvent = () => {} }) {
  const purchasePricing = pricing === undefined ? null : createPurchasePricing(pricing);
  if(typeof paymentWorker!=='boolean'||typeof onPaymentNotificationEvent!=='function')throw new Error('支付通知处理配置无效');
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(keyId) || typeof authPepper !== 'string' || authPepper.length < 32 ||
    typeof issuer !== 'string' || !issuer || issuer.length > 200) throw new Error('授权服务缺少签发密钥标识、认证密钥或服务身份');
  const signingKey = privateKey instanceof KeyObject ? privateKey : createPrivateKey(privateKey);
  if (signingKey.type !== 'private' || signingKey.asymmetricKeyType !== 'ec' || signingKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('授权服务需要独立的 P-256 签发私钥');
  const publicKey = createPublicKey(signingKey).export({ type: 'spki', format: 'pem' });
  const store = await openLicensingDatabase(dataDir, now), db = store.db;
  const get = (sql, ...args) => db.prepare(sql).get(...args), all = (sql, ...args) => db.prepare(sql).all(...args), run = (sql, ...args) => db.prepare(sql).run(...args);
  let hashing = 0, closing = false; const pending = new Set();
  try { store.transaction(at => calculateSubscription({ releases, at: iso(at) })); }
  catch (error) { await store.close(); throw error; }
  const tx = operation => store.transaction(operation);
  const audit = (account, action, target, at) => run('INSERT INTO audit VALUES(?,?,?,?,?)', identifier('audit'), account, action, target, at);
  function rate(scope, at, limit, duration) {
    const key = sha256(scope), row = get('SELECT * FROM rates WHERE scope=?', key);
    if (!row || at - row.window_at >= duration) run('INSERT INTO rates VALUES(?,?,1) ON CONFLICT(scope) DO UPDATE SET window_at=excluded.window_at,hits=1', key, at);
    else { if (row.hits >= limit) fail('请求过于频繁，请稍后重试', 429); run('UPDATE rates SET hits=hits+1 WHERE scope=?', key); }
    run('DELETE FROM rates WHERE window_at<?', at - DAY);
  }
  function accountForSession(token, at) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail('请登录授权账户', 401);
    const row = get('SELECT a.* FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.hash=? AND s.expires_at>?', sha256(token), at);
    if (!row) fail('登录已过期，请重新登录', 401);
    if (row.state !== 'active') fail('账户已停用，请联系支持', 403);
    return row;
  }
  function session(account, at) {
    const token = randomToken(); run('DELETE FROM sessions WHERE expires_at<=?', at);
    const old = all('SELECT hash FROM sessions WHERE account_id=? ORDER BY created_at DESC', account.id);
    for (const row of old.slice(9)) run('DELETE FROM sessions WHERE hash=?', row.hash);
    run('INSERT INTO sessions VALUES(?,?,?,?)', sha256(token), account.id, at, at + SESSION_TTL);
    return { token, expiresAt: iso(at + SESSION_TTL) };
  }
  function entitlement(account, at) {
    const periods = all('SELECT * FROM periods WHERE account_id=? ORDER BY starts_at,id', account.id).map(row => ({ id: row.id, plan: row.plan, status: row.status, startsAt: row.starts_at,
      endsAt: row.ends_at, paidAt: row.paid_at, anchorDay: row.anchor_day }));
    return manualSubscriptionEntitlement({ periods,grants:all('SELECT * FROM manual_subscriptions WHERE account_id=? ORDER BY starts_at,id',account.id), releases, at: iso(at), trial: account.trial_start === null ? null : { startsAt: iso(account.trial_start), endsAt: iso(account.trial_end) } });
  }
  function accountView(account, at) {
    const activeDevices = all("SELECT id,name,state,created_at,last_seen FROM devices WHERE account_id=? AND state='active' ORDER BY created_at", account.id);
    const recentReleased = all("SELECT id,name,state,created_at,last_seen FROM devices WHERE account_id=? AND state='released' ORDER BY last_seen DESC,id DESC LIMIT 20", account.id);
    const devices = [...activeDevices,...recentReleased].map(row => ({ id: row.id, name: row.name, state: row.state, createdAt: iso(row.created_at), lastSeenAt: iso(row.last_seen) }));
    return { id: account.id, email: account.email, createdAt: iso(account.created_at), entitlement: entitlement(account, at), seatLimit: 3,
      seatsUsed: activeDevices.length, devices };
  }
  function unresolvedFullRefund(accountId) {
    const rows=all(`SELECT n.payload,n.fingerprint FROM payment_notifications n JOIN purchase_orders o
      ON o.provider=n.provider AND o.merchant_order_id=n.merchant_order_id AND o.transaction_id=n.transaction_id
      JOIN periods p ON p.id=o.period_id WHERE o.account_id=? AND p.status='paid' AND n.type='refunded' AND n.state<>'applied'`,accountId);
    return rows.some(row=>{try{const payload=JSON.parse(row.payload);return sha256(canonical(payload))!==row.fingerprint||payload.full===true;}catch{return true;}});
  }
  function issue(device, at) {
    const account = get('SELECT * FROM accounts WHERE id=?', device.account_id), rights = entitlement(account, at);
    const revoked = device.state !== 'active' || account.state !== 'active';
    // Preserve existing credentials while preventing a new lease before a known full refund is resolved.
    if(!revoked&&unresolvedFullRefund(account.id))fail('退款状态正在核对，请稍后刷新；原本机凭据已保留',503);
    const activeEnd = revoked ? 0 : Math.max(rights.subscription.active ? Date.parse(rights.subscription.endsAt) : 0, rights.trial.active ? account.trial_end : 0);
    const claims = { schema: 2, product: 'launchpad-pro', licenseId: 'license_' + account.id, subjectId: account.id, deviceId: device.id, issuedAt: iso(at),
      subscriptionUntil: rights.subscription.endsAt, trialUntil: account.trial_end === null ? null : iso(account.trial_end), fallbackFeatureVersion: rights.fallback.featureVersion,
      leaseUntil: activeEnd > at ? iso(Math.min(at + 30 * DAY, activeEnd)) : null, revision: device.revision,
      deviceStatus: revoked ? 'revoked' : 'active', changeReason: account.state !== 'active' ? 'account-disabled' : device.reason };
    return { credential: signLicense({ claims, privateKey: signingKey, keyId }), deviceId: device.id, revision: device.revision,
      priorAccountRevocations: all('SELECT credential FROM device_revocations WHERE device_id=? AND account_id<>? ORDER BY revision',device.id,device.account_id).map(row=>row.credential),
      status: claims.deviceStatus, entitlement: rights, refreshAfter: iso(at + DAY), serverTime: iso(at) };
  }
  function bump(accountId, reason, at) { run('UPDATE devices SET revision=revision+1,reason=? WHERE account_id=?', reason, accountId); audit(accountId, reason, null, at); }
  async function withHash(operation) {
    if (hashing >= 2) fail('认证服务繁忙，请稍后重试', 429);
    hashing++; try { return await operation(); } finally { hashing--; }
  }
  function consumeCode(input, purpose, operation) {
    const result = tx(at => {
      const row = get('SELECT * FROM verification WHERE id=?', typeof input.challengeId === 'string' ? input.challengeId : '');
      if (!row || row.purpose !== purpose || !row.delivered || row.used_at !== null || row.expires_at <= at || row.attempts >= 5) return { error: new ServiceError('验证码无效、已使用或已过期', 403) };
      run('UPDATE verification SET attempts=attempts+1 WHERE id=?', row.id);
      if (!equal(row.digest, digestCode(authPepper, row.id, row.email, purpose, String(input.code)))) return { error: new ServiceError('验证码不正确', 403) };
      run('UPDATE verification SET used_at=? WHERE id=?', at, row.id);
      try { return { value: operation(row.email, at) }; } catch (error) { if (error instanceof ServiceError) return { error }; throw error; }
    });
    if (result.error) throw result.error; return result.value;
  }
  function consumeDevice(input, action, token, operation) {
    const result = tx(at => {
      const row = get('SELECT * FROM device_challenges WHERE id=?', typeof input.challengeId === 'string' ? input.challengeId : '');
      if (!row || row.action !== action || row.used_at !== null || row.expires_at <= at || row.attempts >= 5) return { error: new ServiceError('设备身份校验已失效，请重新发起', 403) };
      const account = action === 'refresh' ? null : accountForSession(token, at);
      if (account && row.account_id !== account.id) return { error: new ServiceError('设备校验不属于当前账户', 403) };
      run('UPDATE device_challenges SET attempts=attempts+1 WHERE id=?', row.id);
      if (!verifyDeviceProof(JSON.parse(row.payload), JSON.parse(row.public_key), input.signature)) return { error: new ServiceError('设备身份签名无效', 403) };
      run('UPDATE device_challenges SET used_at=? WHERE id=?', at, row.id);
      try { return { value: operation(row, account, at) }; } catch (error) { if (error instanceof ServiceError) return { error }; throw error; }
    });
    if (result.error) throw result.error; return result.value;
  }
  function activateSeat(challenge, account, name, at, beginTrial = false) {
    if (typeof name !== 'string' || !name.trim() || name.length > 60) fail('设备名称需要 1–60 个字符');
    if(unresolvedFullRefund(account.id))fail('退款状态正在核对，请稍后激活；原设备记录已保留',503);
    const old = get('SELECT * FROM devices WHERE id=?', challenge.device_id);
    if (old && old.account_id !== account.id && old.state === 'active') fail('此设备仍绑定其他账户，请先解绑或找回原账户', 409);
    const occupied = get("SELECT COUNT(*) total FROM devices WHERE account_id=? AND state='active'", account.id).total;
    if (!(old?.account_id === account.id && old.state === 'active') && occupied >= 3) fail('已激活 3 台设备，请先解绑一台旧设备', 409);
    const previousTrial = get('SELECT * FROM trial_devices WHERE device_id=?', challenge.device_id);
    let rights = entitlement(account, at);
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
      if(!get('SELECT account_id FROM device_revocations WHERE device_id=? AND account_id=?',old.id,old.account_id)&&get('SELECT COUNT(*) total FROM device_revocations WHERE device_id=?',old.id).total>=32)fail('此设备账户迁移记录已达上限，请联系支持；原设备绑定已保留',409);
      revocation = issue(old, at).credential;
      run('INSERT INTO device_revocations VALUES(?,?,?,?,?) ON CONFLICT(device_id,account_id) DO UPDATE SET revision=excluded.revision,credential=excluded.credential,created_at=excluded.created_at',old.id,old.account_id,old.revision,revocation,at);
    }
    if (beginTrial && account.trial_start === null) {
      run('UPDATE accounts SET trial_start=?,trial_end=? WHERE id=?', at, at + 7 * DAY, account.id);
      account = get('SELECT * FROM accounts WHERE id=?', account.id); rights = entitlement(account, at); audit(account.id, 'trial-start', challenge.device_id, at);
    }
    if ((beginTrial || rights.trial.active && !rights.subscription.active) && !previousTrial) run('INSERT INTO trial_devices VALUES(?,?,?)', challenge.device_id, account.id, at);
    if (old) run("UPDATE devices SET account_id=?,public_key=?,name=?,state='active',revision=revision+1,reason='issued',last_seen=? WHERE id=?", account.id, challenge.public_key, name.trim(), at, challenge.device_id);
    else run("INSERT INTO devices VALUES(?,?,?,?,'active',1,'issued',?,?)", challenge.device_id, account.id, challenge.public_key, name.trim(), at, at);
    audit(account.id, 'seat-activate', challenge.device_id, at);
    return { ...issue(get('SELECT * FROM devices WHERE id=?', challenge.device_id), at), ...(revocation ? { priorAccountRevocation: revocation } : {}) };
  }
  function billingEvent(provider, eventId, type, payload, accountId, at, work) {
    const fingerprint = sha256(canonical(payload)), previous = get('SELECT * FROM billing_events WHERE provider=? AND event_id=?', provider, eventId);
    if (previous) { if (previous.type !== type || previous.fingerprint !== fingerprint) fail('同一支付事件内容冲突', 409); return { duplicate: true }; }
    const result = work();
    run('INSERT INTO billing_events VALUES(?,?,?,?,?,?)', provider, eventId, type, fingerprint, accountId, at);
    return result;
  }
  function recordPayment(input, at) {
    const provider = external(input.provider), eventId = external(input.eventId), externalId = external(input.transactionId); amount(input.amountFen, input.currency);
    if (typeof input.accountId !== 'string' || !ID.test(input.accountId)) fail('订单账户无效');
    const period = { id: 'p_' + sha256(provider + ':' + externalId).slice(0, 48), plan: input.plan, status: 'paid', startsAt: timestamp(input.startsAt), endsAt: timestamp(input.endsAt), paidAt: timestamp(input.paidAt), anchorDay: input.anchorDay ?? new Date(input.startsAt).getUTCDate() };
    calculateSubscription({ periods: [period], releases, at: period.paidAt });
    const payload = { ...period, provider, transactionId: externalId, accountId: input.accountId, amountFen: input.amountFen, currency: input.currency };
    if (!get('SELECT id FROM accounts WHERE id=?', input.accountId)) fail('订单账户不存在', 404);
    if (Date.parse(period.paidAt) > at + 300000) fail('付款时间晚于服务时间，请核实渠道时钟');
    return billingEvent(provider, eventId, 'paid', payload, input.accountId, at, () => {
      const old = get('SELECT * FROM periods WHERE provider=? AND external_id=?', provider, externalId);
      if (old) {
        if (old.account_id !== input.accountId || old.plan !== period.plan || old.starts_at !== period.startsAt || old.ends_at !== period.endsAt || old.paid_at !== period.paidAt || old.amount_fen !== input.amountFen || old.currency !== input.currency || old.anchor_day !== (input.anchorDay ?? new Date(period.startsAt).getUTCDate())) fail('同一交易已记录为不同订阅，未重复发放', 409);
        return { duplicate: true };
      }
      const refund = get('SELECT * FROM refunds WHERE provider=? AND external_id=?', provider, externalId);
      if (refund && (refund.amount_fen !== input.amountFen || refund.currency !== input.currency)) fail('退款金额与付款不一致，需核实后处理，未发放授权', 409);
      run('INSERT INTO periods VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', period.id, input.accountId, provider, externalId, period.plan, refund ? 'refunded' : 'paid', period.startsAt, period.endsAt, period.paidAt,
        input.anchorDay ?? new Date(period.startsAt).getUTCDate(), input.amountFen, input.currency);
      bump(input.accountId, refund ? 'refund' : 'purchase', at); return { recorded: true, refunded: !!refund };
    });
  }
  const api = {
    metadata() { return { issuer, keyId, publicKey, seatLimit: 3, trialDays: 7, maximumLeaseDays: 30, accountExportSupported: true, emailConfigured: typeof deliverCode === 'function', paymentsEnabled: false }; },
    checkRequestRate(address, authentication = false) {
      if (typeof address !== 'string' || !address || address.length > 80) fail('请求来源无效');
      return tx(at => { rate('http:' + address, at, 120, 60000); if (authentication) rate('http-auth:' + address, at, 30, 60000); return { ok: true }; });
    },
    async requestCode(input) {
      const email = emailAddress(input.email), purpose = input.purpose;
      if (!['register', 'recover'].includes(purpose)) fail('验证码用途无效');
      if (typeof deliverCode !== 'function') fail('邮件通道尚未配置，暂不能注册或找回账户', 503);
      const code = String(randomInt(100000, 1000000)), challengeId = identifier('email');
      const expiresAt = tx(at => {
        rate('email:' + email, at, 1, 60000); run('DELETE FROM verification WHERE expires_at<?', at - DAY);
        run('INSERT INTO verification(id,email,purpose,digest,expires_at) VALUES(?,?,?,?,?)', challengeId, email, purpose, digestCode(authPepper, challengeId, email, purpose, code), at + 600000);
        return iso(at + 600000);
      });
      try { await deliverCode({ messageId: challengeId, email, purpose, code, expiresAt }); tx(() => run('UPDATE verification SET delivered=1 WHERE id=?', challengeId)); }
      catch { tx(at => run('UPDATE verification SET used_at=? WHERE id=?', at, challengeId)); fail('邮件发送未确认，请稍后重试', 503); }
      return { challengeId, expiresAt };
    },
    register(input) {
      return withHash(async () => {
        const passwordHash = await hashPassword(input.password), recoveryKey = randomToken();
        return consumeCode(input, 'register', (email, at) => {
          if (get('SELECT id FROM accounts WHERE email=?', email)) fail('该邮箱已注册，请登录或找回账户', 409);
          const id = identifier('acct'); run("INSERT INTO accounts VALUES(?,?,?,?,'active',?,NULL,NULL)", id, email, passwordHash, sha256(recoveryKey), at);
          const account = get('SELECT * FROM accounts WHERE id=?', id); audit(id, 'register', null, at);
          return { session: session(account, at), account: accountView(account, at), recoveryKey };
        });
      });
    },
    login(input) {
      return withHash(async () => {
        const email = emailAddress(input.email);
        const account = tx(at => { rate('login:' + email, at, 10, 600000); return get('SELECT * FROM accounts WHERE email=?', email); });
        // Unknown accounts perform the same KDF work; no plaintext or reusable password is retained.
        const dummy = 'scrypt$32768$8$1$' + '0'.repeat(32) + '$' + 'A'.repeat(86);
        const valid = await checkPassword(input.password, account?.password_hash || dummy);
        if (!valid || !account || account.state !== 'active') fail('邮箱或密码不正确，或账户暂不可用', 401);
        return tx(at => { const current = get('SELECT * FROM accounts WHERE id=?', account.id); if (current.password_hash !== account.password_hash || current.state !== 'active') fail('账户状态已改变，请重新登录', 401); audit(current.id, 'login', null, at); return { session: session(current, at), account: accountView(current, at) }; });
      });
    },
    logout(token) { return tx(() => { if (typeof token === 'string') run('DELETE FROM sessions WHERE hash=?', sha256(token)); return { ok: true }; }); },
    getAccount(token) { return tx(at => accountView(accountForSession(token, at), at)); },
    exportAccount(token) { return tx(at => {
      const owner = accountForSession(token, at);
      rate('account-export:' + owner.id, at, 3, 600000);
      const rows = (sql, ...args) => { const result=all(sql,...args);if(result.length>2000)fail('账户资料超过客户端导出上限，原记录未改动',413);return result; };
      const devices=rows('SELECT id,name,state,revision,created_at,last_seen FROM devices WHERE account_id=? ORDER BY created_at,id LIMIT 2001',owner.id)
        .map(r=>({id:r.id,name:r.name,state:r.state,revision:r.revision,createdAt:iso(r.created_at),lastSeenAt:iso(r.last_seen)}));
      const paidPeriods=rows('SELECT id,provider,external_id,plan,status,starts_at,ends_at,paid_at,amount_fen,currency FROM periods WHERE account_id=? ORDER BY starts_at,id LIMIT 2001',owner.id)
        .map(r=>({id:r.id,provider:r.provider,transactionId:r.external_id,plan:r.plan,status:r.status,startsAt:r.starts_at,endsAt:r.ends_at,paidAt:r.paid_at,amountFen:r.amount_fen,currency:r.currency}));
      const manualSubscriptions=rows('SELECT id,plan,state,starts_at,ends_at,counts_for_fallback,created_at,revoked_at FROM manual_subscriptions WHERE account_id=? ORDER BY created_at,id LIMIT 2001',owner.id)
        .map(r=>({id:r.id,source:'manual',plan:r.plan,state:r.state,startsAt:r.starts_at,endsAt:r.ends_at,countsForFallback:r.counts_for_fallback===1,createdAt:iso(r.created_at),revokedAt:r.revoked_at===null?null:iso(r.revoked_at)}));
      const orders=rows('SELECT id,provider,merchant_order_id,plan,price_id,amount_fen,currency,state,created_at,expires_at,transaction_id,period_id,closed_at FROM purchase_orders WHERE account_id=? ORDER BY created_at,id LIMIT 2001',owner.id)
        .map(r=>({id:r.id,provider:r.provider,merchantOrderId:r.merchant_order_id,plan:r.plan,priceId:r.price_id,amountFen:r.amount_fen,currency:r.currency,state:r.state,createdAt:iso(r.created_at),expiresAt:iso(r.expires_at),transactionId:r.transaction_id,periodId:r.period_id,closedAt:r.closed_at}));
      const refunds=rows('SELECT r.provider,r.external_id,r.amount_fen,r.currency,r.refunded_at FROM refunds r JOIN periods p ON p.provider=r.provider AND p.external_id=r.external_id WHERE p.account_id=? ORDER BY r.refunded_at,r.external_id LIMIT 2001',owner.id)
        .map(r=>({provider:r.provider,transactionId:r.external_id,amountFen:r.amount_fen,currency:r.currency,refundedAt:r.refunded_at}));
      const activity=rows('SELECT action,target,at FROM audit WHERE account_id=? ORDER BY at,id LIMIT 2001',owner.id).map(r=>({action:r.action,target:r.target,at:iso(r.at)}));
      const sessions=rows('SELECT created_at,expires_at FROM sessions WHERE account_id=? ORDER BY created_at LIMIT 2001',owner.id).map(r=>({createdAt:iso(r.created_at),expiresAt:iso(r.expires_at)}));
      const result={type:'launchpad-account-export',schema:1,issuer,exportedAt:iso(at),
        account:{id:owner.id,email:owner.email,state:owner.state,createdAt:iso(owner.created_at)},entitlement:entitlement(owner,at),
        devices,paidPeriods,manualSubscriptions,orders,refunds,activity,sessions,
        scope:{included:['account','entitlement','devices','paidPeriods','manualSubscriptions','orders','refunds','activity','sessionDates'],
          excluded:['authenticationSecrets','signedCredentials','internalOperatorNotes','rawPaymentNotifications','localComputerAndClientData']}};
      if(Buffer.byteLength(JSON.stringify(result))>512*1024)fail('账户资料超过客户端导出上限，原记录未改动',413);
      audit(owner.id,'account-export',null,at);return result;
    }); },
    recover(input) {
      if (input.recoveryKey !== undefined) { const email = emailAddress(input.email); tx(at => rate('recovery:' + email, at, 5, 3600000)); }
      return withHash(async () => {
        const passwordHash = await hashPassword(input.password), recoveryKey = randomToken();
        const replace = (account, at) => {
          if (!account || account.state !== 'active') fail('找回信息无效或账户暂不可用', 403);
          run('UPDATE accounts SET password_hash=?,recovery_hash=? WHERE id=?', passwordHash, sha256(recoveryKey), account.id);
          run('DELETE FROM sessions WHERE account_id=?', account.id); audit(account.id, 'password-recovery', null, at);
          return { session: session(account, at), account: accountView(account, at), recoveryKey };
        };
        if (input.recoveryKey !== undefined) {
          const email = emailAddress(input.email);
          return tx(at => { const account = get('SELECT * FROM accounts WHERE email=?', email);
            if (typeof input.recoveryKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.recoveryKey) || !account || !equal(account.recovery_hash, sha256(input.recoveryKey))) fail('找回信息无效或账户暂不可用', 403);
            return replace(account, at); });
        }
        return consumeCode(input, 'recover', (email, at) => replace(get('SELECT * FROM accounts WHERE email=?', email), at));
      });
    },
    challenge(input, token) {
      const key = deviceKey(input.publicKey), id = deviceId(key), action = input.action;
      if (!['activate', 'trial', 'refresh'].includes(action)) fail('设备验证用途无效');
      return tx(at => {
        const account = action === 'refresh' ? null : accountForSession(token, at);
        const existing = get('SELECT public_key FROM devices WHERE id=?', id);
        if (action === 'refresh' && (!existing || canonical(JSON.parse(existing.public_key)) !== canonical(key))) fail('设备尚未激活，请先登录恢复授权', 404);
        rate('device-challenge:' + id, at, 30, 60000); run('DELETE FROM device_challenges WHERE expires_at<?', at - DAY);
        const payload = { schema: 1, purpose: 'launchpad-license-device', issuer, id: identifier('proof'), action, deviceId: id, accountId: account?.id || null, nonce: randomToken(), expiresAt: iso(at + 300000) };
        run('INSERT INTO device_challenges(id,device_id,public_key,account_id,action,payload,expires_at) VALUES(?,?,?,?,?,?,?)', payload.id, id, JSON.stringify(key), account?.id || null, action, JSON.stringify(payload), at + 300000);
        return payload;
      });
    },
    activate(input, token) { return consumeDevice(input, 'activate', token, (proof, account, at) => activateSeat(proof, account, input.name, at)); },
    startTrial(input, token) { return consumeDevice(input, 'trial', token, (proof, account, at) => activateSeat(proof, account, input.name, at, true)); },
    refresh(input) { return consumeDevice(input, 'refresh', null, (proof, _account, at) => {
      const device = get('SELECT * FROM devices WHERE id=?', proof.device_id);
      if (!device || canonical(JSON.parse(device.public_key)) !== canonical(JSON.parse(proof.public_key))) fail('设备身份已改变，请重新登录恢复授权', 403);
      run('UPDATE devices SET last_seen=? WHERE id=?', at, device.id); return issue(device, at);
    }); },
    releaseDevice(id, token) { return tx(at => {
      const account = accountForSession(token, at), device = get('SELECT * FROM devices WHERE id=? AND account_id=?', id, account.id);
      if (!device) fail('设备不存在或不属于当前账户', 404);
      if (device.state === 'active') { run("UPDATE devices SET state='released',revision=revision+1,reason='seat-release' WHERE id=?", id); audit(account.id, 'seat-release', id, at); }
      return issue(get('SELECT * FROM devices WHERE id=?', id), at);
    }); },
    // Trusted operator APIs only. Payment adapters use the immutable purchase-order methods below.
    ...createAdminManagement({ tx, get, all, run, fail, audit, accountView, api: () => api }),
    ...createManualSubscriptions({tx,get,all,run,fail,audit,bump,accountView}),
    ...createPurchaseOrders({tx,get,all,run,fail,recordPayment,entitlement,audit,releases,purchasePricing}),
    ...createPaymentNotifications({tx,get,all,run,fail,audit,payments:()=>api}),
    applyVerifiedPayment(input) { return tx(at => recordPayment(input, at)); },
    applyVerifiedRefund(input) {
      const provider = external(input.provider), eventId = external(input.eventId), externalId = external(input.transactionId); amount(input.amountFen, input.currency); timestamp(input.refundedAt);
      if (input.full !== true) fail('部分退款需要渠道账期分配，暂不自动更改授权', 409);
      const payload = { provider, transactionId: externalId, amountFen: input.amountFen, currency: input.currency, refundedAt: input.refundedAt, full: true };
      return tx(at => {
        if (Date.parse(input.refundedAt) > at + 300000) fail('退款时间晚于服务时间，请核实渠道时钟');
        const period = get('SELECT * FROM periods WHERE provider=? AND external_id=?', provider, externalId);
        return billingEvent(provider, eventId, 'refunded', payload, period?.account_id || null, at, () => {
          const old = get('SELECT * FROM refunds WHERE provider=? AND external_id=?', provider, externalId);
          if (old) { if (old.amount_fen !== input.amountFen || old.currency !== input.currency) fail('同一交易退款内容冲突', 409); return { duplicate: true }; }
          if (period && (period.amount_fen !== input.amountFen || period.currency !== input.currency)) fail('全额退款与原订单金额不一致，未更改授权', 409);
          run('INSERT INTO refunds VALUES(?,?,?,?,?)', provider, externalId, input.amountFen, input.currency, input.refundedAt);
          if (period) { run("UPDATE periods SET status='refunded' WHERE id=?", period.id); bump(period.account_id, 'refund', at); }
          return { recorded: true, waitingForPayment: !period };
        });
      });
    },
    setAccountState(accountId, state) { if (!['active', 'disabled'].includes(state)) fail('账户状态无效'); return tx(at => {
      const account = get('SELECT * FROM accounts WHERE id=?', accountId); if (!account) fail('账户不存在', 404);
      if (account.state !== state) { run('UPDATE accounts SET state=? WHERE id=?', state, accountId); run('DELETE FROM sessions WHERE account_id=?', accountId); bump(accountId, state === 'disabled' ? 'account-disabled' : 'refresh', at); }
      return { ok: true };
    }); },
  };
  for (const [name, operation] of Object.entries(api)) api[name] = (...args) => {
    if (closing) fail('授权服务正在关闭', 503);
    const result = operation(...args);
    if (result && typeof result.then === 'function') { pending.add(result); result.then(() => pending.delete(result), () => pending.delete(result)); }
    return result;
  };
  let paymentTimer,workerBlockedUntil=0,lastReviewCount=0;
  const report=value=>{try{onPaymentNotificationEvent(value);}catch{}};
  const processNotifications=()=>{
    if(closing||Date.now()<workerBlockedUntil)return;
    try{
      const raw=now();if(!Number.isSafeInteger(raw)||raw<0)throw new Error('Invalid service clock');
      const at=Math.max(raw,Number(get("SELECT value FROM meta WHERE key='clock'").value));
      if(get("SELECT id FROM payment_notifications WHERE state='pending' AND retry_at<=? LIMIT 1",at))api.processPaymentNotifications({limit:20});
      const count=get("SELECT COUNT(*) n FROM payment_notifications WHERE state='review'").n;
      if(count!==lastReviewCount){lastReviewCount=count;report({event:'payment-notifications-review',count});}
    }catch{workerBlockedUntil=Date.now()+60000;report({event:'payment-notifications-deferred'});}
  };
  if(paymentWorker){processNotifications();paymentTimer=setInterval(processNotifications,1000);paymentTimer.unref();}
  api.close = async () => { closing = true; clearInterval(paymentTimer); await Promise.allSettled([...pending]); await store.close(); };
  return api;
}

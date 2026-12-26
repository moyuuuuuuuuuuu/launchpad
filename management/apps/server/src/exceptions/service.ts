import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import type { Config } from '../config.js';
import { exec, rows, transaction, type Executor } from '../db.js';
import { AppError, fail } from '../errors.js';
import { tokenHash } from '../password.js';
import { readIntegration } from '../integrations/configuration.js';
import { MailGateway, MailGatewayError } from '../integrations/mailer.js';
import type { Transport } from '../integrations/transport.js';
import { defaultSettings, digest, fingerprint, json, parseEvent, parseReport, rank, sanitize, type AlertSettings, type ExceptionEvent } from './contract.js';

const minute = 60000, hour = 3600000, day = 86400000;
const asDate = (v: string | Date) => v instanceof Date ? v : new Date(v.replace(' ', 'T') + (v.includes('Z') ? '' : 'Z'));
const time = (v: string | Date | null) => v ? asDate(v).getTime() : 0;
const windowAt = (now: Date, size: number) => new Date(Math.floor(now.getTime() / size) * size);
export interface Group { id: string; app_id: string; environment: string; source: string; category: string; severity: string; error_code: string; error_type: string; message: string;
  sample_json: ExceptionEvent | string; total_count: number; pending_count: number; digest_count: number; digest_since: string | null;
  first_seen_at: string; last_seen_at: string; cycle_started_at: string; last_notified_at: string | null; notified_severity: string; fatal_notified: number }
interface Delivery { id: string; app_id: string; environment: string; recipient: string; subject: string; body_text: string; mail_token: string; attempts: number; retry_until: string; lease_owner: string }
interface QueueItem { event: ExceptionEvent; attempts: number; retryAt: number; bytes: number }

export class ExceptionService {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private buffer: QueueItem[] = [];
  private bufferBytes = 0;
  private lost = 0;
  private lastCleanup = 0;
  constructor(private db: Pool, private config: Config, private transport?: Transport, private clock: () => Date = () => new Date(), private log: () => void = () => {}) {}
  // 表使用秒精度DATETIME；显式向下取整，避免MySQL将毫秒四舍五入到未来导致新任务暂不可领取。
  private now() { return new Date(Math.floor(this.clock().getTime() / 1000) * 1000); }
  async settings(db: Executor = this.db, lock = false): Promise<AlertSettings> {
    const [row] = await rows<{ config_json: AlertSettings | string }>(db, `SELECT config_json FROM admin_exception_settings WHERE id=1${lock ? ' FOR UPDATE' : ''}`);
    if (!row) throw new Error('异常告警尚未初始化');
    return { ...defaultSettings, ...json(row.config_json) };
  }
  private async budget(db: Executor, scope: unknown[], now: Date, size: number, max: number): Promise<boolean> {
    const key = digest(scope), start = windowAt(now, size);
    await exec(db, 'INSERT IGNORE INTO admin_exception_budgets (scope_key,window_at,hits) VALUES (?,?,0)', [key, start]);
    const [row] = await rows<{ hits: number }>(db, 'SELECT hits FROM admin_exception_budgets WHERE scope_key=? AND window_at=? FOR UPDATE', [key, start]);
    if (row.hits >= max) return false;
    await exec(db, 'UPDATE admin_exception_budgets SET hits=hits+1 WHERE scope_key=? AND window_at=?', [key, start]);
    return true;
  }
  private async mailReady(db: Executor, settings: AlertSettings): Promise<string | null> {
    if (!settings.enabled || !settings.recipients.length || !settings.admin_url) return null;
    const mail = await readIntegration(db, 'mail');
    return mail.enabled && mail.encrypted.project_token && this.config.CONFIG_ENCRYPTION_KEY ? mail.encrypted.project_token : null;
  }
  async receive(input: unknown, token: string, ip: string): Promise<{ event_id: string; status: 'accepted' | 'duplicate' }> {
    if (!this.config.EXCEPTION_INGEST_TOKEN || !/^[a-f0-9]{64}$/.test(token) ||
      !timingSafeEqual(Buffer.from(tokenHash(token), 'hex'), Buffer.from(tokenHash(this.config.EXCEPTION_INGEST_TOKEN), 'hex'))) fail(401, 'exceptions.credentials', '异常上报凭据无效或未配置');
    return this.collect(input, { ip });
  }
  // 内部调用只在本进程使用；外部路由必须经receive校验启动时载入的部署凭据。
  async capture(event: ExceptionEvent): Promise<{ event_id: string; status: 'accepted' | 'duplicate' }> {
    return this.collect(event);
  }
  private async collect(input: unknown, auth?: { ip: string }) {
    const result = await transaction(this.db, async db => {
      const settings = await this.settings(db, true);
      const report = parseReport(input);
      if (report.app_id !== undefined && report.app_id !== this.config.EXCEPTION_APP_ID || report.environment !== undefined && report.environment !== this.config.EXCEPTION_ENVIRONMENT) fail(403, 'exceptions.scope', '只能上报本项目当前部署环境的异常');
      const event = parseEvent({ ...report, app_id: this.config.EXCEPTION_APP_ID, environment: this.config.EXCEPTION_ENVIRONMENT }); event.event_id = event.event_id.toLowerCase();
      const now = this.now();
      if (auth) {
        const trust = event.source === 'browser' ? 'browser' : 'trusted';
        const allowed = await this.budget(db, ['ingest', event.app_id, event.environment, trust], now, minute, 300);
        const identity = await this.budget(db, ['identity', event.app_id, event.environment, auth.ip, trust], now, minute, 60);
        if (!allowed || !identity) {
          await exec(db, 'UPDATE admin_exception_settings SET throttled_count=throttled_count+1 WHERE id=1');
          return { limited: true as const };
        }
      }
      const payloadHash = digest(event);
      const [existing] = await rows<{ payload_hash: string }>(db, 'SELECT payload_hash FROM admin_exception_events WHERE app_id=? AND environment=? AND event_id=?', [event.app_id, event.environment, event.event_id]);
      if (existing) {
        if (existing.payload_hash !== payloadHash) fail(409, 'exceptions.id_conflict', '同一事件ID不能用于不同内容');
        return { event_id: event.event_id, status: 'duplicate' as const };
      }
      const occurred = Date.parse(event.occurred_at);
      if (occurred < now.getTime() - day || occurred > now.getTime() + 5 * minute) fail(400, 'exceptions.time', '异常发生时间超出允许范围');
      const safe = sanitize(event, settings), fp = fingerprint(safe);
      const [existingGroup] = await rows<Group>(db, 'SELECT * FROM admin_exception_groups WHERE fingerprint=?', [fp]);
      const active = existingGroup && time(existingGroup.last_seen_at) > now.getTime() - day;
      const severity = active && rank(existingGroup.severity) > rank(safe.severity) ? existingGroup.severity : safe.severity;
      const eligible = safe.environment === 'production' && Boolean(await this.mailReady(db, settings));
      const pending = eligible && safe.severity !== 'warning' ? 1 : 0, summary = eligible && safe.severity === 'warning' ? 1 : 0;
      const id = existingGroup?.id ?? randomUUID();
      if (!existingGroup) {
        await exec(db, `INSERT INTO admin_exception_groups (id,fingerprint,app_id,environment,source,category,severity,error_code,error_type,message,sample_json,total_count,pending_count,digest_count,digest_since,first_seen_at,last_seen_at,cycle_started_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?)`, [id, fp, safe.app_id, safe.environment, safe.source, safe.category, severity, safe.error.code, safe.error.type, safe.error.message, JSON.stringify(safe), pending, summary, summary ? now : null, now, now, now]);
      } else {
        await exec(db, `UPDATE admin_exception_groups SET total_count=total_count+1,severity=?,message=?,sample_json=?,last_seen_at=?,
          pending_count=pending_count+?,digest_count=digest_count+?,digest_since=IF(?=1,COALESCE(digest_since,?),digest_since),
          cycle_started_at=IF(?,cycle_started_at,?),last_notified_at=IF(?,last_notified_at,NULL),notified_severity=IF(?,notified_severity,''),fatal_notified=IF(?,fatal_notified,FALSE) WHERE id=?`,
          [severity, safe.error.message, JSON.stringify(safe), now, pending, summary, summary, now, Boolean(active), now, Boolean(active), Boolean(active), Boolean(active), id]);
      }
      await exec(db, 'INSERT INTO admin_exception_events (event_id,app_id,environment,group_id,payload_hash,content_json,occurred_at,received_at) VALUES (?,?,?,?,?,?,?,?)',
        [safe.event_id, safe.app_id, safe.environment, id, payloadHash, JSON.stringify(safe), new Date(occurred), now]);
      return { event_id: safe.event_id, status: 'accepted' as const };
    });
    if ('limited' in result) fail(429, 'exceptions.throttled', '异常上报过于频繁，请稍后重试');
    return result;
  }
  enqueue(event: ExceptionEvent) {
    const bytes = Buffer.byteLength(JSON.stringify(event));
    if (bytes > 65536) { this.lost++; return; }
    while (this.buffer.length && (this.buffer.length >= 1000 || this.bufferBytes + bytes > 10 * 1024 * 1024)) {
      const lowest = Math.min(...this.buffer.map(q => rank(q.event.severity)));
      if (rank(event.severity) < lowest) { this.lost++; return; }
      const low = this.buffer.findIndex(q => rank(q.event.severity) === lowest);
      const [removed] = this.buffer.splice(low, 1); this.bufferBytes -= removed.bytes; this.lost++;
    }
    this.buffer.push({ event, bytes, attempts: 0, retryAt: 0 }); this.bufferBytes += bytes;
  }
  private async drain() {
    for (const item of [...this.buffer].filter(q => q.retryAt <= this.now().getTime()).slice(0, 20)) {
      let remove = false;
      try { await this.capture(item.event); remove = true; }
      catch (error) {
        if (error instanceof AppError && error.status < 500 || Date.parse(item.event.occurred_at) < this.now().getTime() - day) { remove = true; this.lost++; }
        else { item.retryAt = this.now().getTime() + [5000, 30000, 120000, 600000, 1800000][Math.min(item.attempts++, 4)]; this.log(); }
      }
      if (remove) { const index = this.buffer.indexOf(item); if (index >= 0) { this.buffer.splice(index, 1); this.bufferBytes -= item.bytes; } }
    }
    if (this.lost) { const count = this.lost; await exec(this.db, 'UPDATE admin_exception_settings SET dropped_count=dropped_count+? WHERE id=1', [count]); this.lost -= count; }
  }
  private async freeze(db: Executor, settings: AlertSettings, token: string, scope: { app_id: string; environment: string }, kind: string, subject: string, body: string, now: Date, group?: string) {
    const notification = randomUUID();
    for (const recipient of settings.recipients) await exec(db, `INSERT INTO admin_exception_deliveries
      (id,notification_id,group_id,app_id,environment,kind,recipient,subject,body_text,mail_token,retry_at,retry_until,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [randomUUID(), notification, group ?? null, scope.app_id, scope.environment, kind, recipient, subject.slice(0, 200), body.slice(0, 18000), token, now, new Date(now.getTime() + day), now]);
  }
  async schedule() {
    await transaction(this.db, async db => {
      const settings = await this.settings(db, true), token = await this.mailReady(db, settings), now = this.now();
      if (!token || this.config.EXCEPTION_ENVIRONMENT !== 'production') return;
      const groups = await rows<Group>(db, "SELECT * FROM admin_exception_groups WHERE app_id=? AND environment=? AND pending_count>0 ORDER BY (severity='fatal') DESC,last_seen_at LIMIT 200", [this.config.EXCEPTION_APP_ID, this.config.EXCEPTION_ENVIRONMENT]);
      for (const group of groups) {
        const upgrade = group.severity === 'fatal' && !group.fatal_notified && Boolean(group.last_notified_at);
        if (group.last_notified_at && !upgrade && time(group.last_notified_at) > now.getTime() - 15 * minute) continue;
        if (!await this.budget(db, ['notify', group.app_id, group.environment], now, hour, 10)) {
          await exec(db, 'UPDATE admin_exception_groups SET digest_count=digest_count+pending_count,digest_since=COALESCE(digest_since,?),pending_count=0 WHERE id=?', [now, group.id]); continue;
        }
        const kind = upgrade ? 'escalation' : group.last_notified_at ? 'summary' : 'first';
        const sample = json<ExceptionEvent>(group.sample_json);
        const versions = await rows<{ release: string }>(db, "SELECT DISTINCT JSON_UNQUOTE(JSON_EXTRACT(content_json,'$.release')) AS `release` FROM admin_exception_events WHERE group_id=? AND received_at>=? ORDER BY `release` LIMIT 10", [group.id, group.last_notified_at ? asDate(group.last_notified_at) : asDate(group.cycle_started_at)]);
        const body = [`项目：${group.app_id}`, `环境：${group.environment}`, `等级：${group.severity}`, `类别：${group.category}`, `错误码：${group.error_code}`, `摘要：${group.message}`,
          `首次接收（UTC）：${group.first_seen_at}`, `最近接收（UTC）：${group.last_seen_at}`, `本轮次数：${group.pending_count}`, `版本：${versions.map(v => v.release).join(', ') || sample.release}`,
          `示例请求编号：${sample.request?.request_id ?? '无'}`, `详情（需登录）：${settings.admin_url.replace(/\/$/, '')}/exceptions?group=${group.id}`, '网关受理不等于最终送达。'].join('\n');
        await this.freeze(db, settings, token, group, kind, `【${group.app_id}】【${group.environment}】【${group.severity}】${group.category} ${group.error_code}`, body, now, group.id);
        await exec(db, 'UPDATE admin_exception_groups SET pending_count=0,last_notified_at=?,notified_severity=?,fatal_notified=IF(?=\'fatal\',TRUE,fatal_notified) WHERE id=?', [now, group.severity, group.severity, group.id]);
      }
      const digestGroups = await rows<Group>(db, 'SELECT * FROM admin_exception_groups WHERE app_id=? AND environment=? AND digest_count>0 AND digest_since<? ORDER BY digest_since LIMIT 300', [this.config.EXCEPTION_APP_ID, this.config.EXCEPTION_ENVIRONMENT, windowAt(now, hour)]);
      const scopes = new Map<string, Group[]>();
      for (const group of digestGroups) { const key = `${group.app_id}:${group.environment}`; scopes.set(key, [...scopes.get(key) ?? [], group]); }
      for (const values of scopes.values()) {
        const first = values[0];
        if (!await this.budget(db, ['digest', first.app_id, first.environment], now, hour, 1)) continue;
        const text = [`项目：${first.app_id}；环境：${first.environment}；小时摘要（UTC）：${now.toISOString()}`, `共 ${values.length} 组，${values.reduce((sum, group) => sum + Number(group.digest_count), 0)} 次；以下包含 warning 及因总量上限合并的异常：`,
          ...values.slice(0, 80).map(g => `${g.category} / ${g.severity} / ${g.error_code}：${g.digest_count} 次`), ...(values.length > 80 ? [`另有 ${values.length - 80} 组未逐一列出，完整记录请在后台查看。`] : []), `查看详情（需登录）：${settings.admin_url.replace(/\/$/, '')}/exceptions`].join('\n');
        await this.freeze(db, settings, token, first, 'digest', `【${first.app_id}】【production】异常小时摘要`, text, now);
        for (const group of values) await exec(db, 'UPDATE admin_exception_groups SET digest_count=0,digest_since=NULL WHERE id=?', [group.id]);
      }
    });
  }
  private async claim(): Promise<Delivery | null> {
    return transaction(this.db, async db => {
      const settings = await this.settings(db, true), now = this.now();
      if (this.config.EXCEPTION_ENVIRONMENT !== 'production' || !await this.mailReady(db, settings)) return null;
      await exec(db, "UPDATE admin_exception_deliveries SET status='failed',last_error='retry.expired',lease_owner=NULL,lease_until=NULL WHERE app_id=? AND environment=? AND status IN ('pending','uncertain','sending') AND retry_until<=? AND (lease_until IS NULL OR lease_until<=?)", [this.config.EXCEPTION_APP_ID, this.config.EXCEPTION_ENVIRONMENT, now, now]);
      const candidates = await rows<Delivery & { kind: string }>(db, `SELECT * FROM admin_exception_deliveries WHERE app_id=? AND environment=? AND retry_at<=? AND retry_until>?
        AND (status IN ('pending','uncertain') OR (status='sending' AND lease_until<=?)) ORDER BY (kind='escalation') DESC,created_at LIMIT 20 FOR UPDATE SKIP LOCKED`, [this.config.EXCEPTION_APP_ID, this.config.EXCEPTION_ENVIRONMENT, now, now, now]);
      for (const delivery of candidates) {
        // 前一小时的积压不能在恢复后与新通知一起突破收件人发送上限；同一冻结消息重试只占一次额度。
        const start = windowAt(now, hour), marker = digest(['attempted', delivery.id]);
        const [reserved] = await rows(db, 'SELECT hits FROM admin_exception_budgets WHERE scope_key=? AND window_at=?', [marker, start]);
        if (!reserved) {
          const allowed = await this.budget(db, ['dispatch', delivery.app_id, delivery.environment, delivery.recipient.toLowerCase(), delivery.kind === 'digest' ? 'digest' : 'realtime'], now, hour, delivery.kind === 'digest' ? 1 : 10);
          if (!allowed) { await exec(db, 'UPDATE admin_exception_deliveries SET retry_at=? WHERE id=?', [new Date(start.getTime() + hour), delivery.id]); continue; }
          await exec(db, 'INSERT INTO admin_exception_budgets (scope_key,window_at,hits) VALUES (?,?,1)', [marker, start]);
        }
        const owner = randomUUID();
        await exec(db, "UPDATE admin_exception_deliveries SET status='sending',attempts=attempts+1,lease_owner=?,lease_until=? WHERE id=?", [owner, new Date(now.getTime() + 90000), delivery.id]);
        return { ...delivery, attempts: delivery.attempts + 1, lease_owner: owner };
      }
      return null;
    });
  }
  private async deliver(delivery: Delivery) {
    try {
      const receipt = await new MailGateway(this.db, this.config.CONFIG_ENCRYPTION_KEY, this.transport).sendMessage({ to: delivery.recipient, subject: delivery.subject, text: delivery.body_text, idempotency_key: `exc:${delivery.id}` }, delivery.mail_token);
      await transaction(this.db, async db => {
        await this.settings(db, true);
        const updated = await exec(db, "UPDATE admin_exception_deliveries SET status='accepted',accepted_at=?,gateway_message_id=?,last_error='',lease_until=NULL,lease_owner=NULL WHERE id=? AND lease_owner=?", [this.now(), receipt.gateway_message_id, delivery.id, delivery.lease_owner]);
        if (updated.affectedRows) await exec(db, 'UPDATE admin_exception_settings SET last_accepted_at=? WHERE id=1', [this.now()]);
      });
    } catch (error) {
      const permanent = error instanceof MailGatewayError && error.permanent || error instanceof AppError && ['integrations.decrypt_failed', 'mail.idempotency_conflict'].includes(error.code);
      const delay = Math.max([5000, 30000, 120000, 600000, 1800000][Math.min(delivery.attempts - 1, 4)], error instanceof MailGatewayError ? error.retryAfter * 1000 : 0, error instanceof AppError && error.code === 'mail.in_progress' ? 65000 : 0);
      await exec(this.db, "UPDATE admin_exception_deliveries SET status=IF(last_error='alerts.disabled','failed',?),retry_at=?,last_error=IF(last_error='alerts.disabled','alerts.disabled',?),lease_owner=NULL,lease_until=NULL WHERE id=? AND lease_owner=?",
        [permanent ? 'failed' : 'uncertain', new Date(this.now().getTime() + delay), error instanceof AppError ? error.code : 'mail.uncertain', delivery.id, delivery.lease_owner]);
      this.log();
    }
  }
  async cleanup() {
    const now = this.now();
    await transaction(this.db, async db => {
      await this.settings(db, true);
      await exec(db, 'DELETE FROM admin_exception_events WHERE app_id=? AND environment=? AND received_at<? LIMIT 500', [this.config.EXCEPTION_APP_ID, this.config.EXCEPTION_ENVIRONMENT, new Date(now.getTime() - 30 * day)]);
      await exec(db, "DELETE FROM admin_exception_deliveries WHERE app_id=? AND environment=? AND created_at<? AND accepted_at<? AND status='accepted' LIMIT 500", [this.config.EXCEPTION_APP_ID, this.config.EXCEPTION_ENVIRONMENT, new Date(now.getTime() - 90 * day), new Date(now.getTime() - 90 * day)]);
      await exec(db, `DELETE FROM admin_exception_groups WHERE app_id=? AND environment=? AND last_seen_at<? AND pending_count=0 AND digest_count=0
        AND NOT EXISTS (SELECT 1 FROM admin_exception_events e WHERE e.group_id=admin_exception_groups.id)
        AND NOT EXISTS (SELECT 1 FROM admin_exception_deliveries d WHERE d.group_id=admin_exception_groups.id) LIMIT 100`, [this.config.EXCEPTION_APP_ID, this.config.EXCEPTION_ENVIRONMENT, new Date(now.getTime() - 90 * day)]);
      await exec(db, 'DELETE FROM admin_exception_budgets WHERE window_at<? LIMIT 1000', [new Date(now.getTime() - 7 * day)]);
      // 未完成任务及其邮件幂等记录永久保留，避免人工处理时破坏幂等。
      await exec(db, `DELETE FROM admin_mail_deliveries WHERE idempotency_key LIKE 'exc:%' AND created_at<?
        AND NOT EXISTS (SELECT 1 FROM admin_exception_deliveries d WHERE CONCAT('exc:',d.id)=admin_mail_deliveries.idempotency_key) LIMIT 500`, [new Date(now.getTime() - 90 * day)]);
    });
  }
  runOnce(): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      await this.drain(); await this.schedule();
      const tasks: Delivery[] = [];
      for (let i = 0; i < 3; i++) { const next = await this.claim(); if (next) tasks.push(next); else break; }
      await Promise.all(tasks.map(task => this.deliver(task)));
      if (this.now().getTime() - this.lastCleanup >= hour) { await this.cleanup(); this.lastCleanup = this.now().getTime(); }
    })().finally(() => { this.running = undefined; });
    return this.running;
  }
  start() { if (!this.timer) { this.timer = setInterval(() => { void this.runOnce().catch(this.log); }, 5000); this.timer.unref(); } }
  async stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; await this.running?.catch(this.log); }
}

import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import { exec, rows, transaction } from '../db.js';
import { fail, AppError } from '../errors.js';
import { parse } from '../validation.js';
import { resolvedIntegration, gatewayUrl, unseal } from './configuration.js';
import { transport as nativeTransport, readBounded, type Transport } from './transport.js';
const messageSchema = z.strictObject({ to: z.email().max(254), subject: z.string().trim().min(1).max(200), text: z.string().min(1).max(20000), idempotency_key: z.string().regex(/^[A-Za-z0-9_:.~-]{8,120}$/) });
export type MailMessage = z.infer<typeof messageSchema>;
export class MailGatewayError extends AppError {
  constructor(public permanent: boolean, public retryAfter: number = 0) { super(502, permanent ? 'mail.rejected' : 'mail.uncertain', permanent ? '网关拒绝请求，请核对项目配置后手工重试' : '发信结果尚未确认，请沿用原发信标识重试'); }
}
export class MailGateway {
  constructor(private db: Pool, private key: string, private send: Transport = nativeTransport) {}
  async sendMessage(input: MailMessage, sealedProjectToken?: string): Promise<{ id: string; gateway_message_id: string; status: 'accepted' }> {
    const message = parse(messageSchema, input);
    const projectToken = sealedProjectToken ? unseal(sealedProjectToken, this.key) : (await resolvedIntegration(this.db, this.key, 'mail')).secrets.project_token;
    const payload = { to: message.to, subject: message.subject, text: message.text };
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const reservation = await transaction(this.db, async connection => {
      // INSERT IGNORE配合唯一键防止并发双发；读取锁仅覆盖本次幂等记录，不跨网络持锁。
      const inserted = await exec(connection, 'INSERT IGNORE INTO admin_mail_deliveries (id,idempotency_key,payload_hash,recipient,status) VALUES (?,?,?,?,?)', [randomUUID(), message.idempotency_key, hash, message.to, 'sending']);
      const [row] = await rows<{ id: string; payload_hash: string; status: string; gateway_message_id: string | null; recent: number }>(connection, 'SELECT *,updated_at>DATE_SUB(UTC_TIMESTAMP(),INTERVAL 60 SECOND) AS recent FROM admin_mail_deliveries WHERE idempotency_key=? FOR UPDATE', [message.idempotency_key]);
      if (row.payload_hash !== hash) fail(409, 'mail.idempotency_conflict', '同一发信标识不能用于不同收件人或内容');
      if (row.status === 'accepted') return { ...row, done: true };
      if (!inserted.affectedRows && row.status === 'sending' && row.recent) fail(409, 'mail.in_progress', '该邮件请求正在处理中');
      await exec(connection, "UPDATE admin_mail_deliveries SET status='sending',updated_at=UTC_TIMESTAMP() WHERE id=?", [row.id]);
      return { ...row, done: false };
    });
    if (reservation.done) return { id: reservation.id, gateway_message_id: reservation.gateway_message_id!, status: 'accepted' };
    try {
      const response = await this.send(gatewayUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${projectToken}`, 'idempotency-key': message.idempotency_key }, body: JSON.stringify(payload) });
      if (response.status >= 400) {
        const retry = response.headers.get('retry-after') ?? '';
        const delay = /^\d+$/.test(retry) ? Number(retry) : Math.max(0, (Date.parse(retry) - Date.now()) / 1000);
        await response.body?.cancel();
        throw new MailGatewayError(response.status < 500 && ![408, 409, 425, 429].includes(response.status), Number.isFinite(delay) ? Math.min(86400, Math.ceil(delay)) : 0);
      }
      const bytes = await readBounded(response, 16384);
      const receipt = JSON.parse(bytes.toString('utf8')) as { id?: unknown };
      if (response.status !== 202 || typeof receipt.id !== 'string' || !receipt.id.trim() || receipt.id.length > 200) fail(502, 'mail.not_accepted', '网关未确认受理，请核对配置；重试时应沿用本次发信标识');
      await exec(this.db, "UPDATE admin_mail_deliveries SET status='accepted',gateway_message_id=? WHERE id=?", [receipt.id, reservation.id]);
      return { id: reservation.id, gateway_message_id: receipt.id, status: 'accepted' };
    } catch (error) {
      await exec(this.db, 'UPDATE admin_mail_deliveries SET status=?,updated_at=UTC_TIMESTAMP() WHERE id=?', [error instanceof MailGatewayError && error.permanent ? 'failed' : 'uncertain', reservation.id]);
      if (error instanceof AppError) throw error;
      fail(502, 'mail.uncertain', '发信结果尚未确认，请沿用原发信标识重试，不要创建新请求');
    }
  }
}

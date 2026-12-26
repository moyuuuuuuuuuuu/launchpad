import { createRequire } from 'node:module';
import { fail, AppError } from '../errors.js';
import { transport as nativeTransport, readBounded, type Transport } from './transport.js';
const require = createRequire(import.meta.url);
interface Signer { generateAuthorization(method: string, path: string, params: Record<string, string>, headers: Record<string, string>, timestamp?: string, expiration?: number, headersToSign?: string[]): string }
const Auth = require('@baiducloud/sdk/src/auth.js') as new (ak: string, sk: string) => Signer;
export interface BosOptions { endpoint: string; bucket: string; access_key_id: string; access_key_secret: string }
export class BosStorage {
  constructor(private options: BosOptions, private send: Transport = nativeTransport) {}
  private async request(method: string, key: string, body?: Buffer, contentType?: string) {
    const base = new URL(this.options.endpoint);
    if (base.protocol !== 'https:' || !/^[a-z][a-z0-9-]*\.bcebos\.com$/.test(base.hostname) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(this.options.bucket)) fail(400, 'storage.endpoint', 'BOS入口或存储桶无效');
    const url = new URL(`https://${this.options.bucket}.${base.hostname}/${key.split('/').map(encodeURIComponent).join('/')}`);
    const headers: Record<string, string> = { host: url.host };
    if (body) { headers['content-length'] = String(body.length); headers['content-type'] = contentType ?? 'application/octet-stream'; headers['x-bce-object-acl'] = 'private'; }
    headers.authorization = new Auth(this.options.access_key_id, this.options.access_key_secret).generateAuthorization(method, url.pathname, {}, headers, undefined, 300, Object.keys(headers));
    try {
      const response = await this.send(url, { method, headers, body: body ? new Uint8Array(body).buffer : undefined });
      if (!response.ok) { await response.body?.cancel(); fail(502, 'storage.remote_failed', 'BOS请求失败，请核对存储桶、区域和访问权限'); }
      return response;
    } catch (error) { if (error instanceof AppError) throw error; fail(502, 'storage.unavailable', 'BOS连接失败或超时'); }
  }
  async check(): Promise<void> { const response = await this.request('HEAD', ''); await response.body?.cancel(); }
  async put(key: string, body: Buffer, type: string): Promise<void> { const response = await this.request('PUT', key, body, type); await response.body?.cancel(); }
  async get(key: string, maxBytes: number): Promise<Buffer> { return readBounded(await this.request('GET', key), maxBytes); }
  async remove(key: string): Promise<void> { const response = await this.request('DELETE', key); await response.body?.cancel(); }
}

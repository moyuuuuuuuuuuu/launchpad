import { randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { exec, rows } from '../db.js';
import { fail } from '../errors.js';
import { resolvedIntegration, type StorageConfig } from './configuration.js';
import { BosStorage } from './bos.js';
import type { Transport } from './transport.js';
export interface AssetOwner { type: string; id: string }
export function identifyFile(bytes: Buffer): { contentType: string; extension: string } {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { contentType: 'image/png', extension: 'png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { contentType: 'image/jpeg', extension: 'jpg' };
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return { contentType: 'image/webp', extension: 'webp' };
  if (bytes.toString('ascii', 0, 5) === '%PDF-') return { contentType: 'application/pdf', extension: 'pdf' };
  fail(400, 'assets.type', '仅支持文件头有效的PNG、JPEG、WebP和PDF文件');
}
interface AssetRow { id: string; owner_type: string; owner_id: string; bucket: string; endpoint: string; object_key: string; original_name: string; content_type: string; byte_size: number }
export class AssetStorage {
  constructor(private db: Pool, private key: string, private send?: Transport) {}
  async connection() {
    const row = await resolvedIntegration(this.db, this.key, 'storage'); const config = row.config as StorageConfig;
    return { config, bos: new BosStorage({ endpoint: config.endpoint, bucket: config.bucket, access_key_id: row.secrets.access_key_id, access_key_secret: row.secrets.access_key_secret }, this.send) };
  }
  async upload(owner: AssetOwner, scene: string, name: string, bytes: Buffer) {
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(owner.type) || !/^[A-Za-z0-9_-]{1,64}$/.test(owner.id) || !/^[a-z][a-z0-9_-]{0,31}$/.test(scene)) fail(400, 'assets.owner', '文件归属或场景无效');
    const { config, bos } = await this.connection();
    if (!bytes.length || bytes.length > config.max_upload_mb * 1024 * 1024) fail(413, 'assets.size', `文件不能为空或超过${config.max_upload_mb}MB`);
    const { contentType, extension } = identifyFile(bytes); const id = randomUUID();
    const filename = name.replace(/[\x00-\x1f\x7f/\\]/g, '').slice(0, 180) || `file.${extension}`;
    const objectKey = `${config.prefix.replace(/\/+$/, '')}/${owner.type}/${owner.id}/${scene}/${new Date().toISOString().slice(0, 7)}/${id}.${extension}`;
    await bos.put(objectKey, bytes, contentType);
    try { await exec(this.db, 'INSERT INTO admin_assets (id,owner_type,owner_id,scene,bucket,endpoint,object_key,original_name,content_type,byte_size) VALUES (?,?,?,?,?,?,?,?,?,?)', [id, owner.type, owner.id, scene, config.bucket, config.endpoint, objectKey, filename, contentType, bytes.length]); }
    catch { await bos.remove(objectKey).catch(() => {}); fail(503, 'assets.persist_failed', '文件登记失败，请重试'); }
    return { id, name: filename, content_type: contentType, byte_size: bytes.length };
  }
  async read(id: string, owner: AssetOwner) {
    const [asset] = await rows<AssetRow>(this.db, 'SELECT * FROM admin_assets WHERE id=? AND owner_type=? AND owner_id=?', [id, owner.type, owner.id]);
    if (!asset) fail(404, 'assets.missing', '文件不存在或不属于当前用户');
    const { config, bos } = await this.connection();
    if (asset.bucket !== config.bucket || asset.endpoint !== config.endpoint) fail(409, 'assets.storage_changed', '该文件属于之前的存储配置，请恢复对应配置后访问');
    return { asset, bytes: await bos.get(asset.object_key, Math.min(asset.byte_size, 20 * 1024 * 1024)) };
  }
}

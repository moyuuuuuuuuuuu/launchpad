/** 项目前台可复用的HTTP客户端。业务端必须把上传地址绑定到自己的登录身份和归属校验。 */
export interface UploadedAsset { id: string; name: string; content_type: string; byte_size: number; url: string }
export function createRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16)); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const value = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}
export function createFoundationClient(options: { uploadUrl?: string; emailCodeUrl?: string; headers?: () => Record<string, string>; fetcher?: typeof fetch } = {}) {
  const send = options.fetcher ?? fetch;
  async function unwrap<T>(response: Response): Promise<T> {
    const result = await response.json(); if (!response.ok || result.code !== 'success') throw new Error(result.message || '请求失败'); return result.data as T;
  }
  return {
    async upload(file: File, signal?: AbortSignal): Promise<UploadedAsset> {
      const data = new FormData(); data.append('file', file);
      return unwrap(await send(options.uploadUrl ?? '/api/uploads', { method: 'POST', credentials: 'same-origin', headers: { 'X-Admin-Request': '1', ...options.headers?.() }, body: data, signal }));
    },
    async requestEmailCode(email: string, purpose: string): Promise<{ retry_after: number }> {
      if (!options.emailCodeUrl) throw new Error('请先接入本项目的验证码业务接口');
      return unwrap(await send(options.emailCodeUrl, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Admin-Request': '1', ...options.headers?.() }, body: JSON.stringify({ email, purpose }) }));
    },
  };
}

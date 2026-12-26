import { fail } from '../errors.js';
export type Transport = (url: string | URL, init: RequestInit) => Promise<Response>;
export const transport: Transport = (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20000) });
export async function readBounded(response: Response, limit: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader(); const chunks: Buffer[] = []; let length = 0;
  try {
    while (true) { const item = await reader.read(); if (item.done) break; length += item.value.length; if (length > limit) { await reader.cancel(); fail(502, 'integrations.response_size', '第三方响应超过允许大小'); } chunks.push(Buffer.from(item.value)); }
    return Buffer.concat(chunks);
  } finally { reader.releaseLock(); }
}

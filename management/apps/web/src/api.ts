import { ElMessage } from 'element-plus';
export class ApiError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal; silent?: boolean } = {}): Promise<T> {
  try {
    const response = await fetch(`/api${path}`, { method: options.method ?? 'GET', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Request': '1' }, signal: options.signal,
      body: options.method && options.method !== 'GET' ? JSON.stringify(options.body ?? {}) : undefined });
    const payload = await response.json();
    if (!response.ok || payload.code !== 'success') {
      if (response.status === 401 && path !== '/auth/login' && !options.silent) window.dispatchEvent(new Event('admin-session-expired'));
      throw new ApiError(response.status, payload.code, payload.message || '请求失败');
    }
    return payload.data as T;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    if (!options.silent) ElMessage.error(error instanceof ApiError ? error.message : '网络连接失败，请稍后重试');
    throw error;
  }
}

let csrf = '';
let unauthorized = () => {};
export function onUnauthorized(callback) { unauthorized = callback; }
export async function api(route, input, { quiet = false } = {}) {
  const response = await fetch('/api/' + route, { method: input === undefined ? 'GET' : 'POST', credentials: 'same-origin',
    headers: input === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: input === undefined ? undefined : JSON.stringify(input) });
  let data; try { data = await response.json(); } catch { throw new Error('管理服务响应无效，请检查连接'); }
  if (!response.ok) { if (response.status === 401 && !quiet) { csrf = ''; unauthorized(); } throw new Error(data.error || '操作失败，请重试'); }
  if (data.csrf) csrf = data.csrf;
  if (route === 'logout' || route === 'password') csrf = '';
  return data;
}

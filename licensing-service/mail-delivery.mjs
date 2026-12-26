const object = value => value && typeof value === 'object' && !Array.isArray(value);

/** Both protocols submit once; an uncertain result must never be blindly retried. */
export function createMailDelivery({ endpoint, token, protocol = 'launchpad', projectName = '启动台', fetchImpl = fetch, timeoutMs = 10000 }) {
  let target;
  try {
    target = new URL(endpoint);
    if (target.protocol !== 'https:' || target.username || target.password || target.hash || target.search) throw 0;
  } catch { throw new Error('邮件适配器必须使用无凭据、无查询参数的 HTTPS 地址'); }
  if (!['launchpad', 'project-mail'].includes(protocol)) throw new Error('邮件适配器协议无效');
  if(typeof projectName!=='string'||!projectName.trim()||projectName.length>50||/[\x00-\x1f\x7f]/.test(projectName))throw new Error('邮件项目名称无效');
  if (typeof token !== 'string' || token.length < 32 || token.length > 2048 || /\s/.test(token)
    || (protocol === 'project-mail' && !/^[A-Za-z0-9_-]{32,128}$/.test(token))) throw new Error('邮件适配器认证密钥无效');
  return async message => {
    if (!object(message) || typeof message.messageId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(message.messageId)
      || typeof message.email !== 'string' || message.email.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(message.email)
      || !['register', 'recover'].includes(message.purpose) || typeof message.code !== 'string' || !/^\d{6}$/.test(message.code)
      || typeof message.expiresAt !== 'string' || !Number.isFinite(Date.parse(message.expiresAt))) throw new Error('邮件发送内容无效');
    const { messageId, email, purpose, code, expiresAt } = message;
    const action = purpose === 'register' ? '注册账户' : '找回账户';
    const body = protocol === 'project-mail' ? {
      to: email, subject: `${projectName.trim()} · ${action}验证码`,
      text: `你正在${action}。\n\n验证码：${code}\n有效期至 ${new Date(expiresAt).toISOString()}（UTC）。\n\n请勿向他人透露验证码。如非本人操作，请忽略此邮件。`,
    } : { messageId, email, purpose, code, expiresAt };
    try {
      const response = await fetchImpl(target, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + token, 'Idempotency-Key': messageId },
        body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok || (protocol === 'project-mail' && response.status !== 202)
        || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel(); throw 0;
      }
      let size = 0; const chunks = [];
      for await (const chunk of response.body) {
        size += chunk.length; if (size > 1024) throw 0;
        chunks.push(chunk);
      }
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!object(value) || (protocol === 'project-mail'
        ? typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.id)
        : value.accepted !== true)) throw 0;
    } catch { throw new Error('邮件发送未确认，请稍后重试'); }
  };
}

// Mirrors the existing moyuu-project-mail handler, with one optional Launchpad project.
const reply = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/v1/send') return reply(404, { error: 'not_found' });
    if (request.method !== 'POST') return reply(405, { error: 'post_required' });
    if (!env.PROJECTS_JSON || !env.RESEND_API_KEY) return reply(503, { error: 'not_configured' });
    const token = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(request.headers.get('Authorization') || '')?.[1];
    if (!token) return reply(401, { error: 'unauthorized' });
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    let project;
    try {
      const additional = JSON.parse(env.PROJECTS_JSON_ADDITIONAL || '{}');
      project = additional[digest] || JSON.parse(env.PROJECTS_JSON)[digest];
    } catch { return reply(503, { error: 'not_configured' }); }
    // A dedicated digest avoids reading or replacing the other projects' encrypted maps.
    if (!project && /^[a-f0-9]{64}$/.test(env.LAUNCHPAD_TOKEN_SHA256 || '') && digest === env.LAUNCHPAD_TOKEN_SHA256) {
      project = { provider: 'mail', from: '启动台 <launchpad@mail.moyuu.ink>' };
    }
    if (!project) return reply(401, { error: 'unauthorized' });
    const providerKey = project.provider === 'mail' ? env.RESEND_MAIL_API_KEY : env.RESEND_API_KEY;
    if (!providerKey) return reply(503, { error: 'not_configured' });
    const requestId = request.headers.get('Idempotency-Key') || '';
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(requestId)) return reply(400, { error: 'invalid_idempotency_key' });
    const data = await request.json().catch(() => null);
    if (!data || typeof data.to !== 'string' || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(data.to)
      || typeof data.subject !== 'string' || !data.subject.trim() || data.subject.length > 255
      || /[\r\n]/.test(data.subject) || !['text', 'html'].some(key => typeof data[key] === 'string' && data[key].trim())
      || ['text', 'html'].some(key => data[key] !== undefined && (typeof data[key] !== 'string' || data[key].length > 100000))) return reply(400, { error: 'invalid_message' });
    try {
      const result = await fetch('https://api.resend.com/emails', {
        method: 'POST', headers: { Authorization: 'Bearer ' + providerKey, 'Content-Type': 'application/json', 'Idempotency-Key': digest + '/' + requestId },
        body: JSON.stringify({ from: project.from, to: [data.to], subject: data.subject, text: data.text, html: data.html }),
      });
      const body = await result.json();
      if (result.ok && body.id) return reply(202, { id: body.id });
      return reply(result.ok ? 502 : result.status, { error: body.name || 'provider_error' });
    } catch { return reply(502, { error: 'provider_unavailable' }); }
  },
};

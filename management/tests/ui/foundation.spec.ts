import { test, expect, type Page, type Cookie } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { testConfig } from '../helpers.js';
const config = testConfig();
const suffix = Date.now().toString().slice(-8);
const username = `ui_reader_${suffix}`;
const password = 'Ui-Review-Password-2026!';
const roleName = `页面验收角色${suffix}`;
let rootCookies: Cookie[] = [];
async function login(page: Page, user = config.ADMIN_USERNAME, pass = config.ADMIN_PASSWORD!) {
  if (user === config.ADMIN_USERNAME && rootCookies.length) {
    await page.context().addCookies(rootCookies); await page.goto('/'); await expect(page).not.toHaveURL(/\/login/); await expect(page.locator('.page-heading h1')).toBeVisible(); return;
  }
  await page.goto('/login');
  await page.getByLabel('管理员账号', { exact: true }).fill(user);
  await page.getByLabel('密码', { exact: true }).fill(pass);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.locator('.page-heading h1')).toBeVisible();
  if (user === config.ADMIN_USERNAME) rootCookies = (await page.context().cookies()).filter(cookie => cookie.name === 'admin_session');
}
test.describe('真实页面验收', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async () => { await mkdir('work/screenshots', { recursive: true }); });
  test('登录页与17个功能页面可用，显示真实业务统计且无运行错误', async ({ page }) => {
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('/admins'); await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('heading', { name: /登录.*管理后台/ })).toBeVisible();
    await page.screenshot({ path: 'work/screenshots/login.png', fullPage: true });
    await login(page);
    const pages = [['statistics', '数据统计'], ['admins', '管理员管理'], ['roles', '角色管理'], ['menus', '菜单管理'], ['permissions', '权限管理'], ['operation-logs', '操作日志'], ['login-logs', '登录日志'], ['sessions', '在线会话'], ['settings', '基础设置'], ['integrations', '第三方配置'], ['exceptions', '异常告警'], ['launchpad-accounts', '用户管理'], ['launchpad-devices', '设备管理'], ['launchpad-grants', '授权管理'], ['launchpad-audit', '操作记录'], ['launchpad-orders', '订单查询'], ['launchpad-notifications', '支付通知核查']];
    for (const [path, title] of pages) { await page.goto(`/${path}`); await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible(); await expect(page.locator('.el-loading-mask')).toHaveCount(0); }
    await page.goto('/statistics'); await expect(page.locator('.metrics strong')).toHaveText(['2', '1', '1', '50']);
    await page.goto('/admins'); await expect(page.getByText('超级管理员', { exact: true }).first()).toBeVisible();
    await page.screenshot({ path: 'work/screenshots/admins.png', fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
  test('菜单分组默认收起，点击分组后仍可展开访问业务页面', async ({ page }) => {
    await login(page);await page.goto('/statistics');
    for(const title of ['业务管理','系统管理','安全审计'])await expect(page.getByRole('menuitem',{name:title,exact:true})).toHaveAttribute('aria-expanded','false');
    await page.getByRole('menuitem',{name:'业务管理',exact:true}).click();
    await expect(page.getByRole('menuitem',{name:'用户管理',exact:true})).toBeVisible();
    await page.getByRole('menuitem',{name:'用户管理',exact:true}).click();await expect(page.getByRole('heading',{name:'用户管理',exact:true})).toBeVisible();
  });
  test('通过页面创建角色及管理员，实际登录验证只读权限', async ({ page, browser }) => {
    await login(page); await page.goto('/roles'); await page.getByRole('button', { name: '新增角色' }).click();
    let dialog = page.getByRole('dialog'); await dialog.getByLabel('角色名称', { exact: true }).fill(roleName); await dialog.locator('label.el-checkbox').filter({ hasText: '查看管理员管理' }).click(); await expect(dialog.getByRole('checkbox', { name: '查看管理员管理', exact: true })).toBeChecked(); await dialog.getByRole('button', { name: '保存', exact: true }).click(); await expect(dialog).not.toBeVisible(); await expect(page.getByText(roleName, { exact: true })).toBeVisible();
    await page.goto('/admins'); await page.getByRole('button', { name: '新增管理员' }).click(); dialog = page.getByRole('dialog');
    await dialog.getByLabel('登录账号', { exact: true }).fill(username); await dialog.getByLabel('显示名称', { exact: true }).fill('页面验收只读管理员'); await dialog.getByLabel('初始密码', { exact: true }).fill(password);
    await dialog.locator('.el-select__wrapper').click(); await page.getByRole('option', { name: roleName, exact: true }).click(); await dialog.getByLabel('显示名称', { exact: true }).click(); await dialog.getByRole('button', { name: '保存', exact: true }).click(); await expect(dialog).not.toBeVisible(); await expect(page.getByText(username, { exact: true })).toBeVisible();
    const context = await browser.newContext(); const reader = await context.newPage(); await login(reader, username, password); await expect(reader.getByRole('button', { name: '新增管理员' })).toHaveCount(0);
    expect((await reader.request.get('/api/settings')).status()).toBe(403);
    await reader.goto('/settings'); await expect(reader.getByText('你没有访问这个页面的权限', { exact: true })).toBeVisible(); await context.close();
  });
  test('菜单改名和修改路径后可导航，随后恢复默认入口', async ({ page }) => {
    await login(page); await page.goto('/menus');
    let row = page.locator('.el-table__body tr').filter({ has: page.getByText('管理员管理', { exact: true }) }); await row.getByRole('button', { name: '编辑', exact: true }).click();
    let dialog = page.getByRole('dialog'); await dialog.getByLabel('菜单名称', { exact: true }).fill('管理员目录'); await dialog.getByLabel('访问路径', { exact: true }).fill('/people'); await dialog.getByRole('button', { name: '保存', exact: true }).click(); await expect(dialog).not.toBeVisible();
    await page.locator('.sidebar-menu').getByText('管理员目录', { exact: true }).click(); await expect(page).toHaveURL(/\/people$/); await expect(page.getByRole('heading', { name: '管理员管理', exact: true })).toBeVisible();
    await page.goto('/menus'); row = page.locator('.el-table__body tr').filter({ has: page.getByText('管理员目录', { exact: true }) }); await row.getByRole('button', { name: '编辑', exact: true }).click(); dialog = page.getByRole('dialog'); await dialog.getByLabel('菜单名称', { exact: true }).fill('管理员管理'); await dialog.getByLabel('访问路径', { exact: true }).fill('/admins'); await dialog.getByRole('button', { name: '保存', exact: true }).click(); await expect(dialog).not.toBeVisible();
    await page.screenshot({ path: 'work/screenshots/menus.png', fullPage: true });
  });
  test('基础设置保存后品牌显示立即更新', async ({ page }) => {
    await login(page); await page.goto('/settings'); await page.getByLabel('网站名称', { exact: true }).fill('验收品牌'); await page.getByLabel('后台标题', { exact: true }).fill('验收控制台'); await page.getByRole('button', { name: '保存设置' }).click();
    await expect(page.locator('.brand-copy strong')).toHaveText('验收品牌'); await expect(page).toHaveTitle('基础设置 · 验收控制台');
    await page.getByLabel('网站名称', { exact: true }).fill('启动台'); await page.getByLabel('后台标题', { exact: true }).fill('启动台管理后台'); await page.getByRole('button', { name: '保存设置' }).click(); await expect(page.locator('.brand-copy strong')).toHaveText('启动台');
    await page.screenshot({ path: 'work/screenshots/settings.png', fullPage: true });
  });
  test('基础配置的登录有效期保存刷新后保留，后续新登录采用新时长', async ({ page, browser }) => {
    await login(page); await page.goto('/settings');
    const original=(await (await page.request.get('/api/settings/session')).json()).data.session_hours;
    const context=await browser.newContext();
    try {
      const input=page.getByRole('spinbutton',{name:'登录有效期（小时）',exact:true});await expect(input).toHaveValue(String(original));
      await input.fill('12');await page.getByRole('heading',{name:'登录与会话',exact:true}).click();
      const saved=page.waitForResponse(r=>r.url().endsWith('/api/settings/session')&&r.request().method()==='PUT');
      await page.getByRole('button',{name:'保存登录设置',exact:true}).click();expect((await saved).status()).toBe(200);
      await page.reload();await expect(page.getByRole('spinbutton',{name:'登录有效期（小时）',exact:true})).toHaveValue('12');
      const fresh=await context.request.post('http://127.0.0.1:36128/api/auth/login',{headers:{'x-admin-request':'1'},data:{username:config.ADMIN_USERNAME,password:config.ADMIN_PASSWORD}});
      expect(fresh.status()).toBe(200);expect(fresh.headers()['set-cookie']).toMatch(/Max-Age=43200(?:;|$)/);
      await page.screenshot({path:'work/screenshots/session-settings.png',fullPage:true});
    } finally {
      await context.request.post('http://127.0.0.1:36128/api/auth/logout',{headers:{'x-admin-request':'1'},data:{}}).catch(()=>{});await context.close();
      const restored=await page.request.put('/api/settings/session',{headers:{'x-admin-request':'1'},data:{session_hours:original}});expect(restored.status()).toBe(200);
    }
  });
  test('在线会话页面强制退出后，目标会话立即失效', async ({ page, browser }) => {
    await login(page); const context = await browser.newContext({ userAgent: 'FoundationUiRevokeAcceptance' }); const second = await context.newPage(); await login(second, username, password);
    await page.goto('/sessions'); await page.getByRole('textbox', { name: '搜索关键词' }).fill(username); await page.getByRole('button', { name: '查询', exact: true }).click(); const row = page.locator('.el-table__body tr').filter({ hasText: 'FoundationUiRevokeAcceptance' }); await row.getByRole('button', { name: '强制退出' }).click(); await page.locator('.el-message-box').getByRole('button', { name: '确认', exact: true }).click(); await expect(row).toHaveCount(0); expect((await second.request.get('/api/auth/me')).status()).toBe(401); await context.close();
    await page.goto('/operation-logs'); await page.getByRole('button', { name: '详情', exact: true }).first().click(); await expect(page.getByRole('heading', { name: '日志详情' })).toBeVisible(); await expect(page.getByText('请求ID', { exact: true })).toBeVisible();
  });
  test('手机宽度可以展开导航并访问功能页面', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 }); await login(page); await page.getByRole('button', { name: '折叠导航', exact: true }).click(); await expect(page.locator('.layout-sidebar')).toHaveClass(/mobile-open/);
    await page.getByRole('menuitem',{name:'系统管理',exact:true}).click();await page.locator('.sidebar-menu').getByText('角色管理', { exact: true }).click(); await expect(page.getByRole('heading', { name: '角色管理', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await page.screenshot({ path: 'work/screenshots/mobile.png', fullPage: true });
    await page.goto('/statistics'); await expect(page.getByRole('heading', { name: '数据统计', exact: true })).toBeVisible(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.goto('/exceptions'); await expect(page.getByRole('heading', { name: '异常告警', exact: true })).toBeVisible(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
  test('第三方配置表单保存凭据后清空输入，响应与页面不回显密钥', async ({ page }) => {
    await login(page); await page.goto('/integrations');
    const ak = 'UiAcceptanceBOSKey123456'; const sk = 'UiAcceptanceBOSSecret123456789'; const token = 'UiAcceptanceMailProjectToken123456789';
    await page.getByLabel('Access Key ID', { exact: true }).fill(ak); await page.getByLabel('Secret Access Key', { exact: true }).fill(sk); await page.getByRole('button', { name: '保存 BOS 配置', exact: true }).click();
    await expect(page.getByLabel('Access Key ID', { exact: true })).toHaveValue(''); await expect(page.getByLabel('Access Key ID', { exact: true })).toHaveAttribute('placeholder', '已配置，留空保留原值');
    await page.getByRole('tab', { name: '邮件网关', exact: true }).click(); await page.getByLabel('项目名称', { exact: true }).fill('页面测试项目'); await page.getByLabel('项目令牌', { exact: true }).fill(token); await page.getByRole('button', { name: '保存邮件配置', exact: true }).click(); await expect(page.getByLabel('项目令牌', { exact: true })).toHaveValue('');
    const result = await (await page.request.get('/api/integrations')).json(); for (const secret of [ak, sk, token]) expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.data.mail.secrets_configured.project_token).toBe(true);
    await page.screenshot({ path: 'work/screenshots/integrations.png', fullPage: true });
    for (const kind of ['storage', 'mail']) { const entry = result.data[kind]; const response = await page.request.put(`/api/integrations/${kind}`, { headers: { 'x-admin-request': '1' }, data: { enabled: false, config: entry.config, secrets: {}, clear_credentials: true } }); expect(response.status()).toBe(200); }
  });
  test('异常告警设置通过页面保存，默认只收集，不隐式启用发信', async ({ page }) => {
    await login(page); await page.goto('/exceptions'); await page.getByRole('tab', { name: '告警设置', exact: true }).click();
    await page.getByLabel('固定收件邮箱', { exact: true }).fill('owner@example.com'); await page.getByLabel('后台访问地址', { exact: true }).fill('https://admin.example.com');
    await page.getByText('安全摘要与诊断字段', { exact: true }).click(); await page.getByLabel('安全异常摘要', { exact: true }).fill('{"business.payment_mismatch":"支付状态与订单不一致"}'); await page.getByLabel('允许的诊断值', { exact: true }).fill('{"operation":["confirm_payment"]}');
    await page.getByRole('button', { name: '保存告警设置', exact: true }).click(); await expect(page.getByText('异常告警设置已保存', { exact: true })).toBeVisible();
    const value = (await (await page.request.get('/api/exception-settings')).json()).data; expect(value.enabled).toBe(false); expect(value.recipients).toEqual(['owner@example.com']); expect(value.message_templates['business.payment_mismatch']).toBe('支付状态与订单不一致');
  });
  test('页面仅保留三项，业务端使用部署凭据上报且无凭据管理接口', async ({ page }) => {
    await login(page); await page.goto('/exceptions'); await expect(page.locator('.exceptions-panel').getByRole('tab')).toHaveText(['异常记录', '通知记录', '告警设置']);
    for (const label of ['应用接入', '上报配置']) await expect(page.getByRole('tab', { name: label, exact: true })).toHaveCount(0);
    for (const label of ['项目标识', '接入名称', '上报地址', '新上报凭据']) await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
    const token = config.EXCEPTION_INGEST_TOKEN;
    const body = { schema_version: '1.0', event_id: crypto.randomUUID(), occurred_at: new Date().toISOString(), release: 'v1.0.0', source: 'server', category: 'business', severity: 'error', error: { code: 'business.payment_mismatch', type: 'BusinessException', message: 'PrivateCustomerEmail@example.com' } };
    const submit = (value = token) => page.request.post('/api/exception-events/v1', { headers: { authorization: `Bearer ${value}` }, data: body });
    expect((await submit()).status()).toBe(202); expect((await submit()).status()).toBe(200);
    await page.getByRole('tab', { name: '异常记录', exact: true }).click(); await page.getByRole('button', { name: '刷新', exact: true }).click(); const row = page.locator('.el-table__body tr').filter({ hasText: 'business.payment_mismatch' }); await expect(row).toBeVisible(); await row.getByRole('button', { name: '详情', exact: true }).click();
    const detail = page.getByRole('dialog', { name: '异常详情' }); await expect(detail.getByText('支付状态与订单不一致', { exact: true })).toBeVisible(); expect(await detail.innerText()).not.toContain('PrivateCustomerEmail@example.com'); await page.keyboard.press('Escape'); await expect(detail).not.toBeVisible();
    await page.screenshot({ path: 'work/screenshots/exceptions.png', fullPage: true });
    expect((await submit(`${token[0] === '0' ? '1' : '0'}${token.slice(1)}`)).status()).toBe(401);
    expect((await page.request.get('/api/exception-ingest')).status()).toBe(404);
    expect((await page.request.post('/api/exception-ingest/rotate', { headers: { 'x-admin-request': '1' }, data: {} })).status()).toBe(404);
    expect(await page.locator('body').innerText()).not.toContain(token);
    const state = await (await page.request.get('/api/exception-settings')).text(); expect(state).not.toContain(token); expect(state).not.toContain('EXCEPTION_INGEST_TOKEN');
  });
  test('基座浏览器错误自动收集，原始异常文本不上传', async ({ page }) => {
    await login(page); await page.goto('/exceptions'); const report = page.waitForResponse(r => r.url().endsWith('/api/exceptions/browser') && r.request().method() === 'POST');
    await page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'PrivateBrowserPassword123', filename: `${location.origin}/assets/main.js` }))); const response = await report; expect(response.status()).toBe(200); expect(response.request().postData()).not.toContain('PrivateBrowserPassword123');
    await page.getByRole('button', { name: '刷新', exact: true }).click(); await expect(page.getByText('browser.script', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))).not.toMatch(/(?:exception.*token|Bearer )/i);
  });
});




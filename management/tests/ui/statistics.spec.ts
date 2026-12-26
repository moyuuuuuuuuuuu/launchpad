import { test, expect, type Page } from '@playwright/test';
import { testConfig } from '../helpers.js';
const config = testConfig();
async function login(page: Page, username = config.ADMIN_USERNAME, password = config.ADMIN_PASSWORD!) {
  await page.goto('/login');
  await page.getByLabel('管理员账号', { exact: true }).fill(username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '数据统计', exact: true })).toBeVisible();
}

test('真实统计绘制趋势、订阅占比与设备图表，日期切换生效且适配超宽屏和手机', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 2537, height: 1100 }); await login(page);
  await expect(page.locator('.statistics-metrics strong')).toHaveText(['2', '1', '1', '50']);
  for (const title of ['变化趋势', '订阅占比', '设备状态']) await expect(page.getByRole('region', { name: title, exact: true }).locator('canvas').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: '统计明细', exact: true })).toBeVisible();
  const bounds = await page.locator('.statistics-dashboard').boundingBox(); expect(bounds!.width).toBeLessThanOrEqual(1760);
  await page.screenshot({ path: 'work/screenshots/statistics-wide.png', fullPage: true });
  const changed = page.waitForResponse(response => response.url().includes('/api/launchpad/statistics?') && response.status() === 200);
  await page.getByRole('radiogroup', { name: '快捷日期' }).getByText('7天', { exact: true }).click();
  await expect(page.getByRole('radio', { name: '7天', exact: true })).toBeChecked();
  expect((await (await changed).json()).data.daily).toHaveLength(7);
  await expect(page.getByRole('region', { name: '统计明细' }).getByText('7 天', { exact: true })).toBeVisible();
  await page.getByRole('radiogroup', { name: '趋势口径' }).getByText('累计数量', { exact: true }).click();
  await expect(page.getByRole('img', { name: '用户、设备与订阅历史记录的累计数量折线图' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.locator('.layout-sidebar').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'work/screenshots/statistics-mobile.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('统计查询失败显示不可用，不以虚构零值或图表代替错误', async ({ page }) => {
  await page.route('**/api/launchpad/statistics?**', route => route.abort());
  await login(page);
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.locator('.statistics-metrics strong')).toHaveText(['—', '—', '—', '—']);
  await expect(page.locator('.statistics-chart canvas')).toHaveCount(0);
  await expect(page.getByText('趋势数据暂不可用', { exact: true })).toBeVisible();
});

test('只有数据统计权限的管理员可读聚合图表，不请求用户或订单明细', async ({ page, browser }) => {
  await login(page);
  const suffix = Date.now().toString().slice(-9), username = `statistics_reader_${suffix}`, password = 'Isolated-Statistics-Reader-2026';
  const role = await page.request.post('/api/roles', { headers: { 'x-admin-request': '1' }, data: { name: `统计只读${suffix}`, description: '', enabled: true, permission_codes: ['statistics.read'] } });
  expect(role.status()).toBe(200);
  const admin = await page.request.post('/api/admins', { headers: { 'x-admin-request': '1' }, data: { username, display_name: '数据统计只读验收', password, role_ids: [(await role.json()).data.id], enabled: true } });
  expect(admin.status()).toBe(200);
  const context = await browser.newContext();
  try {
    const reader = await context.newPage(), requests: string[] = [];
    reader.on('request', request => { if (request.url().includes('/api/launchpad/')) requests.push(new URL(request.url()).pathname); });
    await login(reader, username, password);
    await expect(reader.locator('.statistics-metrics strong')).toHaveText(['2', '1', '1', '50']);
    await expect(reader.getByRole('region', { name: '订阅占比' }).locator('canvas').first()).toBeVisible();
    expect(requests).toEqual(['/api/launchpad/statistics']);
    expect((await reader.request.get('/api/launchpad/accounts')).status()).toBe(403);
  } finally { await context.close(); }
});

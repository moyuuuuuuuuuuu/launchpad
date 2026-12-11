import { defineConfig } from '@playwright/test';
const port = Number(process.env.LAUNCHPAD_ADMIN_DEMO_PORT || 7194);
export default defineConfig({
  testDir: './test', workers: 1, fullyParallel: false,
  use: { baseURL: `http://127.0.0.1:${port}`, channel: 'msedge', viewport: { width: 1440, height: 1000 }, screenshot: 'only-on-failure' },
  webServer: { command: `"${process.execPath}" dev-server.mjs`, url: `http://127.0.0.1:${port}`, reuseExistingServer: false },
});

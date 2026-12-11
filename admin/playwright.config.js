import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './test', workers: 1, fullyParallel: false,
  use: { baseURL: 'http://127.0.0.1:7194', channel: 'msedge', viewport: { width: 1440, height: 1000 }, screenshot: 'only-on-failure' },
  webServer: { command: `"${process.execPath}" dev-server.mjs`, url: 'http://127.0.0.1:7194', reuseExistingServer: false },
});

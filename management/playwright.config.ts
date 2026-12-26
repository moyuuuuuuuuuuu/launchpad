import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/ui', workers: 1, fullyParallel: false, timeout: 45000,
  reporter: [['list']], outputDir: 'work/ui-results',
  use: { baseURL: 'http://127.0.0.1:36128', headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined, viewport: { width: 1440, height: 1000 }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'npx tsx tests/serve.ts', url: 'http://127.0.0.1:36128/readyz', reuseExistingServer: false, timeout: 30000 },
});

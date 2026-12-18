import { defineConfig } from 'playwright/test';

const baseURL = 'http://127.0.0.1:5193';
export default defineConfig({
  testDir: 'tests',
  workers: 1,
  timeout: 24000,
  use: { baseURL, channel: process.env.PW_CHANNEL || 'chrome', viewport: { width: 1440, height: 930 } },
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 5193',
    url: baseURL,
    timeout: 60000,
  },
});

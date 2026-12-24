import { existsSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

export default defineConfig({
  workers: 1,
  testDir: './tests/e2e',
  use: {
    baseURL: 'http://127.0.0.1:4178',
    locale: 'zh-CN',
    viewport: { width: 1440, height: 960 },
    launchOptions: {
      executablePath:
        process.env.CHROMIUM_PATH ??
        (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined),
    },
  },
  webServer: {
    gracefulShutdown: { signal: 'SIGTERM', timeout: 8000 },
    command: 'npm run build && node --experimental-strip-types tests/integration/serve.ts',
    url: 'http://127.0.0.1:4178',
  },
})

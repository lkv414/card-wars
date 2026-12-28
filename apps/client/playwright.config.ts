import { defineConfig, devices } from '@playwright/test';

/**
 * Visual + accessibility pass (docs/UI.md «Визуальная проверка»).
 * Serves the built client (`vite preview`), so run `pnpm --filter @card-wars/client build` first.
 */
const PORT = 4179;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.pw.ts', // not *.spec/test.ts, so vitest never picks these up
  outputDir: './e2e-results/artifacts',
  fullyParallel: true,
  reporter: [['list'], ['html', { outputFolder: './e2e-results/report', open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    launchOptions: {
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    },
  },
  webServer: {
    command: `pnpm exec vite preview --port ${PORT} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'ipad-pro-13-portrait', use: { ...devices['Desktop Chrome'], viewport: { width: 1032, height: 1376 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } },
    { name: 'ipad-pro-13-landscape', use: { ...devices['Desktop Chrome'], viewport: { width: 1376, height: 1032 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } },
    { name: 'pixel-9-pro', use: { ...devices['Desktop Chrome'], viewport: { width: 427, height: 952 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 } },
    { name: 'galaxy-a55-portrait', use: { ...devices['Desktop Chrome'], viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 } },
    { name: 'galaxy-a55-landscape', use: { ...devices['Desktop Chrome'], viewport: { width: 800, height: 360 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 } },
  ],
});

import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const base = process.argv.includes('--baseline')
  ? 'http://127.0.0.1:8080'
  : 'http://127.0.0.1:3186';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || '/snap/bin/chromium',
  chromiumSandbox: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 360, height: 800 },
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.name));
  await page.goto(base + '/login');
  await page.locator('form input[type=password]').first().waitFor();
  await page.waitForLoadState('networkidle');
  const bytes = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((e) => new URL(e.name).pathname.endsWith('.js'))
      .reduce((sum, e) => sum + e.decodedBodySize, 0),
  );
  console.log('Login JS decoded bytes', bytes);
  if (process.argv.includes('--baseline')) {
    await browser.close();
    process.exit(0);
  }
  assert.ok(
    bytes > 0 && bytes < 602337,
    'Sign-in JS exceeds original Vite bundle',
  );
  const guide = await fetch(base + '/guide');
  assert.ok(
    (await guide.text()).includes('Protect your first workspace'),
    'Missing static guide',
  );
  const status = await fetch(base + '/status');
  assert.match(status.headers.get('cache-control') || '', /no-store/);
  const html = await status.text();
  assert.ok(
    html.includes('Checking services') && html.includes('Database ready'),
  );
  assert.equal((await fetch(base + '/api/v1/health/ready')).status, 200);
  await page.locator('a[href="/register"]').first().click();
  await page.waitForURL('**/register');
  await page.locator('form button[type=submit]').click();
  await page.locator('[aria-invalid=true]').first().waitFor();
  await page.goBack();
  await page.waitForURL('**/login');
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    for (const path of [
      '/guide',
      '/status',
      '/register',
      '/login',
      '/events',
    ]) {
      await page.goto(base + path);
      await page
        .locator(
          path === '/guide'
            ? 'h1'
            : path === '/status'
              ? '[data-check]'
              : 'form input[type=password]',
        )
        .first()
        .waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        path + ' overflow',
      );
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS public pages, server health, validation, history, protected redirect and responsive widths',
  );
} finally {
  await browser.close();
}

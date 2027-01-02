// Explicit opt-in: creates a synthetic local account, workspace and one report.
import { chromium } from 'playwright-core';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
if (!process.argv.includes('--synthetic'))
  throw Error('Pass --synthetic to create isolated QA records');
const base = 'http://127.0.0.1:3186';
const username = 'course' + randomBytes(6).toString('hex');
const password = randomBytes(21).toString('base64url') + '4aT!';
async function post(path, body, token) {
  const res = await fetch(base + '/api/v1' + path, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  assert.ok(res.ok, `${path}: ${res.status}`);
  return res.json();
}
await post('/auth/register', {
  username,
  email: username + '@example.test',
  displayName: 'Synthetic',
  password,
});
const { accessToken } = await post('/auth/login', {
  userId: username,
  password,
});
const ws = await post('/workspace', { name: username }, accessToken);
assert.ok(ws.id);
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || '/snap/bin/chromium',
  chromiumSandbox: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.name));
  page.on('response', (r) => {
    if (r.status() >= 400)
      console.log(
        'HTTP',
        r.status(),
        r.request().method(),
        new URL(r.url()).pathname
          .split('/')
          .at(-1)
          .replace(/[^a-z-]/gi, ''),
      );
  });
  await page.goto(base + '/login');
  await page.locator('input[type=text]').first().fill(username);
  await page.locator('input[type=password]').fill(password);
  await page.locator('button[type=submit]').click();
  // Only on a disposable stack: this also publishes and disables a synthetic rule.
  if (process.argv.includes('--policy')) {
    const button = (name) => page.getByRole('button', { name, exact: true }).first();
    await page.locator('a[href="/policies"]:visible').first().click();
    await button('Create Policy').click();
    await page.setViewportSize({ width: 360, height: 800 });
    await page.locator('#policy-name').fill('Course rule');
    await page.locator('#policy-status').selectOption('DISABLED');
    const categories = page.getByPlaceholder(/SENSITIVE_FILE/);
    await categories.fill('SENSITIVE_FILE');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole('dialog').getByRole('button', { name: 'Create Policy', exact: true }).click();
    await button('Publish').click();
    await button('Disable').waitFor();
    await button('Inspect').click();
    await button('Edit policy').click();
    await categories.fill('ENV_FILE');
    await button('Save version').click();
    await page.getByText(/Saved version v2/).waitFor();
    await button('Inspect').click();
    await page.getByRole('button', { name: 'Rollback / Activate' }).last().click();
    await page.getByText(/Activated version snapshot as v3/).waitFor();
    await button('Disable Policy').click();
    await button('Publish policy').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('a[href="/audit-logs"]:visible').first().click();
    await page.getByText('policy.EnablePolicy', { exact: true }).waitFor();
    await page.getByText('policy.DisablePolicy', { exact: true }).waitFor();
    assert.equal(await page.getByText('policy.ArchivePolicy', { exact: true }).count(), 0);
    console.log('PASS 360px policy creation, publish, edit, rollback, disable and desktop audit');
  }
  await page.locator('a[href="/reports"]:visible').first().click();
  await page.getByText('No saved reports yet.').waitFor();
  await page.getByLabel('Title', { exact: true }).fill('Course snapshot');
  await page.getByText('Create report', { exact: true }).click();
  await page.getByText('Course snapshot', { exact: true }).click();
  await page.getByText('No runs yet.').waitFor();
  await page.getByText('Run now', { exact: true }).click();
  await page.getByText('Check status', { exact: true }).click();
  await page.getByText('Run status refreshed.').waitFor();
  console.log('PASS login, report creation, details, run request and status');
  await page.locator('a[href="/review"]:visible').first().click();
  await page.getByLabel('Keyword', { exact: true }).fill('snapshot');
  await page.getByText('Show results').click();
  await page.getByText('Course snapshot', { exact: true }).waitFor();
  await page.setViewportSize({ width: 360, height: 800 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page
    .getByRole('combobox', { name: 'Review', exact: true })
    .selectOption({ label: 'Findings' });
  await page.getByText('Show results').click();
  await page.getByText('No matching records.').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS search, 360px signed-in layout, empty findings');
} finally {
  await browser.close();
}

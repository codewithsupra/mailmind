import { expect, test, type Page } from '@playwright/test';

/** One demo session is shared by every test in the file (sessions are rate limited), loaded fresh into each page. */
let token = '';

test.beforeAll(async ({ request }) => {
  const res = await request.post('/api/v1/demo/session');
  expect(res.status()).toBe(201);
  token = ((await res.json()) as { token: string }).token;
});

async function open(page: Page): Promise<void> {
  await page.addInitScript((t) => window.localStorage.setItem('mailmind.token', t), token);
  await page.goto('/');
  await expect(page.getByRole('listbox', { name: 'Messages' }).getByRole('option').first()).toBeVisible();
}

test('landing offers a one-click demo and starts it', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await page.getByRole('button', { name: /demo/i }).first().click();
  await expect(page.getByText('demo mailbox', { exact: false })).toBeVisible();
  await expect(page.getByRole('listbox', { name: 'Messages' }).getByRole('option').first()).toBeVisible();
});

test('opens a thread and shows every message in it', async ({ page }) => {
  await open(page);
  await page.getByRole('option', { name: /Q3 roadmap review/ }).click();
  await expect(page.getByRole('heading', { name: /Q3 roadmap review/ })).toBeVisible();
  await expect(page.getByText('Jo Lindqvist')).toBeVisible();
  await expect(page.getByText('Dev Patel').first()).toBeVisible();
});

test('keyboard shortcuts: j selects the next message, / opens search', async ({ page }) => {
  await open(page);
  const options = page.getByRole('listbox', { name: 'Messages' }).getByRole('option');
  await options.first().click();
  await page.keyboard.press('j');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('/');
  await expect(page.getByRole('dialog', { name: 'AI search and assistant' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('searching by meaning finds flight mail without the words matching', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: /Search & ask/ }).click();
  await page.getByRole('textbox', { name: 'Search your mail' }).fill('when is my flight to Portugal');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const first = page.locator('.hit').first();
  await expect(first).toBeVisible();
  await expect(first).toContainText(/flight|Lisbon|TAP/i);
  await expect(first).toContainText('% match');
});

test('composing in the demo never leaves the sandbox: it lands in Sent', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: /Compose/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^To/).fill('friend@example.com');
  await dialog.getByLabel(/Subject/).fill('E2E hello');
  await dialog.getByLabel(/Message|Body/).fill('Sent from a browser test.');
  await dialog.getByRole('button', { name: /^Send/ }).click();
  await expect(dialog).toBeHidden(); // closes once the server has accepted the message
  await page.getByRole('button', { name: /^Sent/ }).click();
  await expect(page.getByRole('option', { name: /E2E hello/ })).toBeVisible();
});

test('stays usable on a phone-sized screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
});

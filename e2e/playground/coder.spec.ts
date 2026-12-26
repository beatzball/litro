import { expect, test } from '@playwright/test';

/**
 * The coder login on a real server. Nitro answers 500 for an error that h3 did
 * not make, whatever `status` it has, and a bare h3 app does not show that.
 */
test('a login that does not come from the coder page is 403, with the reason', async ({ request }) => {
  const response = await request.post('/api/coder/session');
  expect(response.status()).toBe(403);
  expect((await response.json()).message).toBe('Sign in from the coder page on this server.');
});

test('the coder page shows why a login failed', async ({ page }) => {
  await page.goto('/coder');
  await page.waitForSelector('litro-outlet[data-litro-settled]');
  const answer = page.waitForResponse('**/api/coder/session');
  await page.getByRole('button', { name: /Sign in/ }).click();
  const { message } = await (await answer).json();
  expect(message).toBeTruthy();
  await expect(page.getByText(message)).toBeVisible();
});

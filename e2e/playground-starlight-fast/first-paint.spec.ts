import { test, expect } from '@playwright/test';

/** Block every script: what is visible is what the server rendered (CONTENT-005). */
test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) =>
    route.request().resourceType() === 'script' ? route.abort() : route.continue(),
  );
});

test('the home page is visible before any script has run', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('litro-outlet h1').first()).toBeVisible();
});

// FAST renders no article text on the server, so these two stay hidden.
for (const path of ['/docs/getting-started', '/blog/welcome']) {
  test(`${path} stays hidden until its article can render`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('litro-outlet h1').first()).toBeHidden();
  });
}

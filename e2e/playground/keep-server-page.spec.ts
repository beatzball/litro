import { test, expect } from '@playwright/test';
import { expectKept, openHeld, serverPage } from '../_shared/keep-server-page.js';

for (const path of ['/', '/blog', '/blog/hello-world', '/forms']) {
  test(`${path} keeps the page element the server sent`, async ({ page }) => {
    await expectKept(page, path);
  });
}

test('text typed before the app runs stays, with the focus, and the form works', async ({ page }) => {
  const release = await openHeld(page, '/forms');
  await page.fill('#gb-message', 'typed early');
  await page.locator('#gb-message').focus();
  await release();

  await expect(page.locator('#gb-message')).toHaveValue('typed early');
  await expect(page.locator('#gb-message')).toBeFocused();
  await page.locator('#gb-submit').click();
  await expect(page.locator('#enhanced-error')).toContainText('Name is required');
  await expect(page.locator('#gb-message')).toHaveValue('typed early');
});

test('a page reads its route parameter and does not ask the server for data again', async ({ page }) => {
  const dataRequests: string[] = [];
  page.on('request', (request) => {
    if (request.headers().accept === 'application/json') dataRequests.push(request.url());
  });
  const release = await openHeld(page, '/blog/hello-world');
  await release();
  await expect(page.locator('page-blog-slug')).toContainText('hello-world');
  expect(dataRequests).toEqual([]);
});

test('markup that does not match is rendered again, once', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await page.route('**/', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    // The digest names the template that the markup came from.
    const body = (await response.text()).replace(/(<page-home[\s\S]*?<!--lit-part )[^-]+?-->/, '$1AAAAAAAAAAA=-->');
    await route.fulfill({ response, body });
  });
  const release = await openHeld(page, '/');
  await release();

  expect((await serverPage(page)).kept).toBe(false);
  expect(warnings.join('\n')).toContain('could not take over its server-rendered markup');
  await expect(page.locator('page-home')).toHaveCount(1);
  await expect(page.locator('page-home h1')).toHaveCount(1);
  await expect(page.locator('page-home')).toContainText('Hello from the server');
});

test('the next page is swapped in, focused and announced', async ({ page }) => {
  const release = await openHeld(page, '/blog');
  await release();
  await page.click('litro-link[href="/blog/hello-world"]');
  await expect(page.locator('page-blog-slug')).toBeVisible();
  await expect(page.locator('#_litro_announce')).not.toBeEmpty();
  expect(await page.evaluate(() => document.activeElement?.localName)).toBe('litro-outlet');
});

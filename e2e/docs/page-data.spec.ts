import { test, expect, type Page } from '@playwright/test';

/** Page data is written into the HTML, so it carries what the page renders and no more. */
async function pageData(page: Page, path: string): Promise<string> {
  const html = await (await page.request.get(path)).text();
  const match = html.match(/id="__litro_data__">([\s\S]*?)<\/script>/);
  expect(match, `${path} has page data`).not.toBeNull();
  return match![1]!;
}

test('no page sends Markdown source or a second copy of a post', async ({ page }) => {
  for (const path of ['/blog', '/blog/welcome', '/blog/tags/announcement']) {
    expect(await pageData(page, path), path).not.toContain('"rawBody"');
  }

  const doc = JSON.parse(await pageData(page, '/docs/getting-started'));
  expect(Object.keys(doc.doc)).toEqual(['title']);
});

test('a post renders after a client navigation from the blog list', async ({ page }) => {
  await page.goto('/blog');
  await page.waitForSelector('litro-outlet[data-litro-settled]');
  await page.locator('a[href="/blog/welcome"]:visible').first().click();
  await expect(page).toHaveURL(/\/blog\/welcome$/);
  await expect(page.locator('litro-outlet h1:visible').first()).toBeVisible();
  await expect(page.locator('litro-outlet time:visible').first()).not.toContainText('Invalid');
});

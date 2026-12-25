import { expect, type Page } from '@playwright/test';

/**
 * Checks what the reader sees on a page whose data is not in the server's
 * HTML. It reads the heading and not `serverData`: an Elena element can have
 * the new value in the property and still show the old text.
 */
export async function expectBrowserData(page: Page, path: string, text: string): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(path);
  await page.waitForSelector('litro-outlet[data-litro-settled]');
  const heading = page.locator('litro-outlet h1');
  await expect(heading).toHaveCount(1);
  await expect(heading).toHaveText(text);
  await expect(heading).toBeVisible();
  expect(errors).toEqual([]);
}

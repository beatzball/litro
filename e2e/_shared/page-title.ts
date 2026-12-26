import { expect, type Page } from '@playwright/test';

/** Follows a link the way `<litro-link>` does, without needing one on the page. */
async function go(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/**
 * A navigation gives the tab the title that a full load gives it (issue 361).
 * `/` has no title of its own, so it is 'Litro'.
 */
export async function titleFollowsNavigation(page: Page, titled: { path: string; title: string }): Promise<void> {
  await page.goto(titled.path);
  await expect(page).toHaveTitle(titled.title);
  await page.goto('/');
  await expect(page).toHaveTitle('Litro');
  await page.waitForSelector('litro-outlet[data-litro-settled]');

  await go(page, titled.path);
  await expect(page).toHaveTitle(titled.title);
  await page.goBack();
  await expect(page).toHaveTitle('Litro');
  await page.goForward();
  await expect(page).toHaveTitle(titled.title);
}

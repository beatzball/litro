import { test } from '@playwright/test';
import { hearsAboutEdits } from '../_shared/dev-refresh.js';

test('the page hears about an edit under litro dev, and only there', async ({ page }) => {
  await hearsAboutEdits(page);
});

import { test, expect } from '@playwright/test';

const EMPTY: Record<string, string> = {
  string: '', null: '', undefined: '', nothing: '', between: '[]', attribute: '',
  nested: '', 'item-a': 'a', 'item-b': 'b', list: '', always: 'always',
};
const withText = (text: string): Record<string, string> => ({
  string: text, null: text, undefined: text, nothing: text, between: `[${text}]`, attribute: text,
  nested: text, 'item-a': `a${text}`, 'item-b': `b${text}`, list: text + text, always: 'always',
});

test('text that is empty on the server shows a later value', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/empty-text');

  const host = page.locator('page-empty-text');
  const texts = () =>
    host.evaluate((el, ids) =>
      Object.fromEntries(ids.map((id) => [id, el.shadowRoot!.getElementById(id)!.textContent])),
    Object.keys(EMPTY));
  // The server's own element, to prove that the page hydrated and was not drawn again.
  const always = await host.locator('#always').elementHandle();
  const slotted = () =>
    host.locator('empty-text-slot').evaluate((el) =>
      el.shadowRoot!.querySelector('slot')!.assignedNodes({ flatten: true }).map((n) => n.textContent).join(''));

  expect(await texts()).toEqual(EMPTY);
  // The first click can come before hydration.
  await expect(async () => {
    await host.getByRole('button', { name: 'Fill' }).click();
    expect(await host.locator('#nothing').textContent()).toBe('filled');
  }).toPass();
  expect(await texts()).toEqual(withText('filled'));
  expect(await slotted()).toBe('filled');

  await host.getByRole('button', { name: 'Change' }).click();
  expect(await texts()).toEqual(withText('changed'));

  await host.getByRole('button', { name: 'Empty' }).click();
  expect(await texts()).toEqual(EMPTY);
  expect(await slotted()).toBe('default content');

  expect(await always!.evaluate((el) => el.isConnected)).toBe(true);
  expect(errors).toEqual([]);
});

test('an empty text keeps the default content of a slot', async ({ page }) => {
  await page.goto('/empty-text');
  const slot = page.locator('page-empty-text empty-text-slot');
  await expect.poll(() => slot.evaluate((el) => (el as { hasUpdated?: boolean }).hasUpdated)).toBe(true);
  expect(await slot.evaluate((el) =>
    el.shadowRoot!.querySelector('slot')!.assignedNodes().length)).toBe(0);
});

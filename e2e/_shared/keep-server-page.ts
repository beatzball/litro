import { expect, type Page } from '@playwright/test';

/**
 * Checks that the router keeps the page element the server sent (issue 336).
 *
 * The app script is held back until the test has the element in hand, so
 * "before the app ran" is a fact and not a race.
 */

interface Probe {
  page: Element;
  /** Highest number of page elements in the outlet at one time. */
  most: number;
}
type ProbeWindow = typeof globalThis & { __probe: Probe };

const SETTLED = 'litro-outlet[data-litro-settled]';

/** The app entry, in a production build and in `litro dev`. */
const ENTRY = /\/app\.(js|ts)(\?|$)/;

/** Opens `path` with the app held back. Returns the function that lets it go. */
export async function openHeld(page: Page, path: string): Promise<() => Promise<void>> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(ENTRY, async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto(path, { waitUntil: 'commit' });
  await page.waitForFunction(() => document.querySelector('litro-outlet')?.nextElementSibling);
  await page.evaluate(() => {
    const outlet = document.querySelector('litro-outlet')!;
    const probe: Probe = { page: outlet.firstElementChild!, most: outlet.childElementCount };
    (window as unknown as ProbeWindow).__probe = probe;
    new MutationObserver(() => {
      probe.most = Math.max(probe.most, outlet.childElementCount);
    }).observe(outlet, { childList: true });
  });
  return async () => {
    release();
    await page.waitForSelector(SETTLED);
  };
}

/** What became of the server's page element. Call it once the page settled. */
export function serverPage(page: Page): Promise<{ kept: boolean; most: number; announced: string }> {
  return page.evaluate(() => {
    const { page: first, most } = (window as unknown as ProbeWindow).__probe;
    return {
      kept: document.querySelector('litro-outlet')!.firstElementChild === first,
      most,
      announced: document.getElementById('_litro_announce')?.textContent ?? '',
    };
  });
}

export async function expectKept(page: Page, path: string): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const release = await openHeld(page, path);
  await release();
  expect(await serverPage(page)).toEqual({ kept: true, most: 1, announced: '' });
  // The browser starts reading at the top of the document. The router moving
  // focus to the outlet would skip whatever comes before it.
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  expect(errors).toEqual([]);
}

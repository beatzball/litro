import { test, expect } from '@playwright/test';

/**
 * The page names every script it needs, so the browser asks for all of them
 * at once and does not discover them one after another.
 *
 * A preload under the wrong URL is worse than none: the browser downloads the
 * file and then downloads it again under the URL the module graph uses. So
 * the check that counts is that each script is requested once.
 *
 * Production build only. Under `litro dev` there are no chunks.
 */

const PAGES = ['/', '/blog', '/blog/hello-world', '/actions'];

for (const path of PAGES) {
  test(`${path} preloads what it runs, and requests each script once`, async ({ page, request }) => {
    const html = await (await request.get(path)).text();
    test.skip(/src="[^"]*\/app\.ts/.test(html), 'litro dev has no built chunks');

    const links = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(1);
    expect(new Set(links).size).toBe(links.length);
    // Directly before the entry, at the end of the body.
    expect(html).toMatch(/<link rel="modulepreload" href="[^"]+">\s*<script type="module" src="[^"]*app\.js\?v=/);
    expect(html.slice(0, html.indexOf('<body'))).not.toContain('modulepreload');

    const requested: string[] = [];
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (url.pathname.startsWith('/_litro/') && url.pathname.endsWith('.js')) requested.push(url.pathname + url.search);
    });
    const unused: string[] = [];
    page.on('console', (m) => {
      if (/preload/i.test(m.text())) unused.push(m.text());
    });

    await page.goto(path);
    await page.waitForSelector('litro-outlet[data-litro-settled]');
    await page.waitForLoadState('networkidle');

    const scripts = requested.filter((u) => !u.includes('/assets/litro-'));
    expect(scripts.filter((u, i) => scripts.indexOf(u) !== i), 'requested twice').toEqual([]);
    // Nothing is missing from the list, and nothing on it goes unused.
    const chunks = scripts.filter((u) => !u.startsWith('/_litro/app.js'));
    expect([...chunks].sort()).toEqual([...links].sort());
    expect(unused).toEqual([]);
  });
}

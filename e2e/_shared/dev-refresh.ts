import { expect, type Page } from '@playwright/test';

/**
 * Under `litro dev` the page listens for edits (issue 358). The test edits no
 * file: that would reload the pages of the other tests on the same server.
 *
 * `pnpm test:e2e:preview` runs the same specs against a production build, and
 * there the page must know nothing of Vite's dev client.
 */
export async function hearsAboutEdits(page: Page): Promise<void> {
  const messages: string[] = [];
  page.on('websocket', (socket) => {
    socket.on('framereceived', ({ payload }) => messages.push(String(payload)));
  });
  const html = await (await page.goto('/'))!.text();

  if (html.includes('src="/app.ts"')) {
    await expect.poll(() => messages).toContain('{"type":"connected"}');
  } else {
    expect(html).toContain('/_litro/app.js');
    expect(html).not.toContain('@vite');
  }
}

/**
 * An edit makes Nitro restart the dev server just after Vite told the page to
 * reload. The page must wait for the new server, or it can hang. The test plays
 * both parts itself, so it edits no file and restarts nothing.
 */
export async function waitsForTheNewServer(page: Page): Promise<void> {
  let send: ((message: string) => void) | undefined;
  await page.routeWebSocket(/token=/, (ws) => {
    ws.connectToServer();
    send = (message) => ws.send(message);
  });
  let restarted = false;
  let asked = 0;
  await page.route('**/@vite/client', async (route) => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    asked++;
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: restarted ? `${body}// new server` : body });
  });
  let loads = 0;
  page.on('load', () => loads++);

  const connected = page.waitForEvent('console', (m) => m.text().includes('[vite] connected'));
  await page.goto('/');
  await connected;
  await expect.poll(() => asked).toBeGreaterThan(0);

  const before = asked;
  send!('{"type":"full-reload","path":"*"}');
  await expect.poll(() => asked).toBeGreaterThan(before + 2);
  expect(loads).toBe(1);

  restarted = true;
  await expect.poll(() => loads).toBe(2);
}

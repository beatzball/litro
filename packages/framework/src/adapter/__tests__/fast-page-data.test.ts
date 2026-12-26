/**
 * FAST pages under parallel requests: each response shows its own page data.
 *
 * FAST SSR hands out the opening `<page-x` before it connects the element, so
 * a second render can start in that gap. Page data that travels through
 * anything the two renders share ends up in the wrong response. Requests that
 * wait on one shared promise (a de-duplicated fetch, a cache fill) resume in
 * the same tick, which makes the gap certain instead of rare. So these tests
 * use a shared promise, and real HTTP through the page handler.
 *
 * See `.agents/rules/adapters-ssr.md` (SSR-009).
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, createRouter, getQuery, toNodeListener, type H3Event } from 'nitro/h3';
import { fastAdapter } from '../fast/index.js';
import { createPageHandler } from '../../runtime/create-page-handler.js';
import { definePageData } from '../../runtime/page-data.js';

interface Data {
  owner: string;
}

let server: Server;
let base: string;

/** Every request in a round waits on this one promise. */
let gate: { promise: Promise<void>; open: () => void; waiting: number };

function newGate(): void {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  gate = { promise, open, waiting: 0 };
}

async function waitAtGate(): Promise<void> {
  gate.waiting++;
  await gate.promise;
}

beforeAll(async () => {
  // Same order as the adapter's manifestPreamble(): DOM shim, fastSSR(), then
  // the components.
  await import('@microsoft/fast-ssr/install-dom-shim.js');
  const { default: fastSSR } = await import('@microsoft/fast-ssr');
  (globalThis as Record<string, unknown>).__litro_fast_template_renderer__ = fastSSR({
    renderMode: 'async',
  }).templateRenderer;

  const { html } = await import('@microsoft/fast-element');
  const { LitroPage } = await import('../fast/runtime/LitroPage.js');

  class UserPage extends LitroPage {}
  UserPage.define({
    name: 'page-data-user',
    template: html<UserPage>`<p>user:${(x) => (x.serverData as Data | null)?.owner}</p>`,
  });
  class TeamPage extends LitroPage {}
  TeamPage.define({
    name: 'page-data-team',
    template: html<TeamPage>`<p>team:${(x) => (x.serverData as Data | null)?.owner}</p>`,
  });
  class PlainPage extends LitroPage {}
  PlainPage.define({
    name: 'page-data-plain',
    template: html<PlainPage>`<p>plain:${(x) => (x.serverData as Data | null)?.owner}</p>`,
  });

  const route = (path: string, componentTag: string) => ({
    path,
    componentTag,
    filePath: `pages${path}.ts`,
    isDynamic: false,
    isCatchAll: false,
  });
  const ownerData = definePageData(async (event: H3Event) => {
    const owner = String(getQuery(event).owner);
    await waitAtGate();
    return { owner };
  });

  const router = createRouter()
    .get(
      '/user',
      createPageHandler({
        route: route('/user', 'page-data-user'),
        pageModule: { pageData: ownerData },
        adapter: fastAdapter,
      }),
    )
    .get(
      '/team',
      createPageHandler({
        route: route('/team', 'page-data-team'),
        pageModule: { pageData: ownerData },
        adapter: fastAdapter,
      }),
    )
    .get(
      '/plain',
      createPageHandler({
        route: route('/plain', 'page-data-plain'),
        // Returns nothing to render, but waits like the others, so its render
        // starts in the same tick as theirs.
        pageModule: {
          pageData: definePageData(async () => {
            await waitAtGate();
            throw new Error('no data for this page');
          }),
        },
        adapter: fastAdapter,
      }),
    );

  server = createServer(toNodeListener(createApp().use(router)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  delete (globalThis as Record<string, unknown>).__litro_fast_template_renderer__;
});

/** Sends every path at once, and lets all of them past the gate together. */
async function inParallel(paths: string[]): Promise<string[]> {
  newGate();
  const responses = paths.map((path) => fetch(base + path).then((res) => res.text()));
  await vi.waitFor(() => expect(gate.waiting).toBe(paths.length));
  gate.open();
  return Promise.all(responses);
}

/** The owner that the component printed, not the one in `__litro_data__`. */
function rendered(html: string): string | undefined {
  return html.replace(/<!--.*?-->/gs, '').match(/<p>(\w+:[^<]*)<\/p>/)?.[1];
}

describe('FAST page data under parallel requests', () => {
  it('renders each user with their own data on one route', async () => {
    const owners = Array.from({ length: 20 }, (_, i) => `owner-${i}`);
    const pages = await inParallel(owners.map((owner) => `/user?owner=${owner}`));

    expect(pages.map(rendered)).toEqual(owners.map((owner) => `user:${owner}`));
  });

  it('keeps the data of two routes apart', async () => {
    const [user, team] = await inParallel(['/user?owner=alice', '/team?owner=blue']);

    expect(rendered(user)).toBe('user:alice');
    expect(rendered(team)).toBe('team:blue');
  });

  it('gives a page without data nothing from another request', async () => {
    const [plain, user] = await inParallel(['/plain', '/user?owner=alice']);

    expect(plain).not.toContain('alice');
    expect(rendered(user)).toBe('user:alice');
  });

  it('puts no page data on globalThis', async () => {
    const before = Object.keys(globalThis);
    const render = fastAdapter.renderPage('page-data-user', { owner: 'alice' });
    const iterator = render[Symbol.asyncIterator]();
    await iterator.next();

    expect(Object.keys(globalThis)).toEqual(before);
    await iterator.return?.();
  });
});

describe('FAST page markup', () => {
  async function renderAll(data: unknown): Promise<string> {
    let out = '';
    for await (const chunk of fastAdapter.renderPage('page-data-user', data)) out += chunk;
    return out;
  }

  it('never writes the data into the opening tag', async () => {
    const out = await renderAll({ owner: 'alice' });

    expect(out).toMatch(/^<page-data-user\s*><template shadowrootmode="open"/);
  });

  it('binds data that is falsy but present', async () => {
    for (const data of [0, '', false]) {
      await expect(renderAll(data)).resolves.toContain('</page-data-user>');
    }
  });
});

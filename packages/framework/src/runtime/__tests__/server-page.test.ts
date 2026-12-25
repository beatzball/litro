/**
 * `onBeforeEnter()` on a page that the router kept from the server's HTML
 * (issue 336). The three adapters have a page class each, with one contract.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { LitroLocation } from '@beatzball/litro-router';
import { buildShell } from '../shell.js';

const { LitroPage: Lit } = await import('../LitroPage.js');
const { LitroPage: Fast } = await import('../../adapter/fast/runtime/LitroPage.js');
const { LitroPage: Elena } = await import('../../adapter/elena/runtime/LitroPage.js');

const LOCATION: LitroLocation = { pathname: '/', params: {}, search: '', hash: '' };

interface Page extends HTMLElement {
  serverData: unknown;
  loading: boolean;
  onBeforeEnter(l: LitroLocation): Promise<void>;
}

const define: Record<string, (tag: string, own?: (l: LitroLocation) => Promise<unknown>) => void> = {
  lit(tag, own) {
    class P extends Lit {}
    if (own) P.prototype.fetchData = own;
    customElements.define(tag, P);
  },
  fast(tag, own) {
    class P extends Fast {}
    if (own) P.prototype.fetchData = own;
    P.define({ name: tag });
  },
  elena(tag, own) {
    class P extends Elena {
      static override tagName = tag;
    }
    if (own) P.prototype.fetchData = own;
    (P as unknown as { define(): void }).define();
  },
};

const fetchMock = vi.fn();
let count = 0;

/** A server page, upgraded in place as it is on a first load. */
function kept(adapter: string, options: { data?: unknown; failed?: boolean; own?: () => Promise<unknown> }): Page {
  const tag = `server-page-${adapter}-${++count}`;
  const script =
    options.data === undefined
      ? ''
      : `<script type="application/json" id="__litro_data__">${JSON.stringify(options.data)}</script>`;
  document.body.innerHTML =
    `${script}<litro-outlet${options.failed ? ' data-litro-data-failed' : ''}><${tag}></${tag}></litro-outlet>`;
  define[adapter]!(tag, options.own);
  return document.querySelector(tag) as Page;
}

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({ from: 'fetch' }) });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

for (const adapter of ['lit', 'fast', 'elena']) {
  describe(`a page kept from the server: ${adapter}`, () => {
    it('keeps the data object it already rendered with, and removes the script', async () => {
      const page = kept(adapter, { data: { items: [1] } });
      const rendered = page.serverData;
      expect(rendered).toEqual({ items: [1] });
      await page.onBeforeEnter(LOCATION);
      expect(page.serverData).toBe(rendered);
      expect(document.getElementById('__litro_data__')).toBeNull();
    });

    it('fetches nothing when the page has no data', async () => {
      const page = kept(adapter, {});
      await page.onBeforeEnter(LOCATION);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(page.serverData).toBeNull();
    });

    it('fetches the data when the server could not', async () => {
      const page = kept(adapter, { failed: true });
      await page.onBeforeEnter(LOCATION);
      expect(page.serverData).toEqual({ from: 'fetch' });
    });

    it('calls the page\'s own fetchData(), without the loading state', async () => {
      const loading: boolean[] = [];
      const page: Page = kept(adapter, {
        own: async () => {
          loading.push(page.loading);
          return { from: 'own' };
        },
      });
      await page.onBeforeEnter(LOCATION);
      expect(page.serverData).toEqual({ from: 'own' });
      expect(loading).toEqual([false]);
    });

    it('still fetches, with the loading state, on a navigation', async () => {
      const tag = kept(adapter, {}).localName;
      const page = document.createElement(tag) as Page;
      const entering = page.onBeforeEnter(LOCATION);
      expect(page.loading).toBe(true);
      await entering;
      expect(page.serverData).toEqual({ from: 'fetch' });
      expect(page.loading).toBe(false);
    });
  });
}

for (const [name, Base] of [
  ['FAST', Fast],
  ['Elena', Elena as unknown as typeof Fast],
] as const) {
  describe(`${name} LitroPage.keepServerPage`, () => {
    it('is off for a page with its own onBeforeEnter(), unless the page says otherwise', () => {
      class Plain extends Base {}
      class Own extends Base {
        override async onBeforeEnter(): Promise<void> {}
      }
      class Safe extends Own {
        static override keepServerPage = true;
      }
      expect([Plain, Own, Safe].map((c) => c.keepServerPage)).toEqual([true, false, true]);
    });
  });
}

describe('Elena LitroPage.keepServerPage', () => {
  // Elena does not render again when `serverData` changes, so a kept page
  // would never show data that arrives later. e2e/playground-elena/
  // browser-data.spec.ts looks at the screen.
  const keeps = (options: Parameters<typeof kept>[1]): boolean =>
    (kept('elena', options).constructor as typeof Elena).keepServerPage;
  const own = async (): Promise<unknown> => ({ from: 'own' });

  it('is on when the data is in the HTML, or when there is none to get', () => {
    expect(keeps({ data: { a: 1 } })).toBe(true);
    expect(keeps({ data: { a: 1 }, own })).toBe(true);
    expect(keeps({})).toBe(true);
  });

  it('is off when the page has to get its data in the browser', () => {
    expect(keeps({ own })).toBe(false);
    expect(keeps({ failed: true })).toBe(false);
    expect(keeps({ data: null, own })).toBe(false);
  });
});

describe('buildShell serverDataFailed', () => {
  it('marks the outlet only when the data is missing', () => {
    expect(buildShell('page-home', '', { serverDataFailed: true }).head).toContain(
      '<litro-outlet id="_litro_main" tabindex="-1" data-litro-data-failed>',
    );
    expect(buildShell('page-home', '').head).toContain('<litro-outlet id="_litro_main" tabindex="-1">');
  });
});

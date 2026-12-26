/**
 * A page whose render fails halfway still gets its client script, so the
 * browser can render it. Real adapters, real HTTP, through the page handler.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, toNodeListener } from 'nitro/h3';
import { html, LitElement } from 'lit';
import type { FrameworkAdapter } from '../types.js';
import { fastAdapter } from '../fast/index.js';
import { litAdapter } from '../lit/index.js';
import { createPageHandler } from '../../runtime/create-page-handler.js';
import { definePageData } from '../../runtime/page-data.js';

/** jsdom ships no types here, so tsc must not resolve it. A `jsdom` test
 *  environment is no option: FAST SSR needs its own DOM shim on the globals. */
const JSDOM_MODULE: string = 'jsdom';
let JSDOM: new (html: string) => { window: { document: Document } };

const fail = (): never => {
  throw new Error('render failed');
};

beforeAll(async () => {
  ({ JSDOM } = await import(/* @vite-ignore */ JSDOM_MODULE));
  await import('@microsoft/fast-ssr/install-dom-shim.js');
  const { default: fastSSR } = await import('@microsoft/fast-ssr');
  (globalThis as Record<string, unknown>).__litro_fast_template_renderer__ = fastSSR({
    renderMode: 'async',
  }).templateRenderer;
  const { html: fastHtml } = await import('@microsoft/fast-element');
  const { LitroPage } = await import('../fast/runtime/LitroPage.js');

  class FastGood extends LitroPage {}
  FastGood.define({ name: 'fast-good', template: fastHtml`<main><p>rendered</p></main>` });
  class FastBroken extends LitroPage {}
  FastBroken.define({ name: 'fast-broken', template: fastHtml`<main><p>start</p>${fail}</main>` });
  class FastBrokenConnect extends LitroPage {
    override connectedCallback() {
      fail();
    }
  }
  FastBrokenConnect.define({ name: 'fast-broken-connect', template: fastHtml`<p>x</p>` });

  class LitBroken extends LitElement {
    override render() {
      return html`<main><p>start</p><lit-broken-child></lit-broken-child></main>`;
    }
  }
  class LitBrokenChild extends LitElement {
    override render() {
      return fail();
    }
  }
  customElements.define('lit-broken', LitBroken);
  customElements.define('lit-broken-child', LitBrokenChild);
});
afterAll(() => {
  delete (globalThis as Record<string, unknown>).__litro_fast_template_renderer__;
});

let warn: ReturnType<typeof vi.spyOn>;
let server: Server | undefined;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  warn.mockRestore();
  await new Promise<unknown>((resolve) => (server ? server.close(resolve) : resolve(undefined)));
});

async function get(
  adapter: FrameworkAdapter,
  componentTag: string,
  pageModule: Record<string, unknown> = {},
) {
  const handler = createPageHandler({
    route: { path: '/', filePath: 'pages/x.ts', componentTag, isDynamic: false, isCatchAll: false },
    pageModule,
    adapter,
  });
  server = createServer(toNodeListener(createApp().use(handler)));
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const text = await (
    await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)
  ).text();
  // A script inside an open <template> or tag is not in the document.
  const scripts = new JSDOM(text).window.document.querySelectorAll('script[type="module"]');
  return { text, scripts };
}

const data = definePageData(async () => ({ title: 'from the server' }));

describe('a page whose render throws', () => {
  it.each([
    ['FAST, in the template', fastAdapter, 'fast-broken', '<p>start</p>'],
    ['FAST, before the shadow root', fastAdapter, 'fast-broken-connect', '<fast-broken-connect'],
    ['Lit, in a nested component', litAdapter, 'lit-broken', '<p>start</p>'],
  ])('still loads the client script: %s', async (_where, adapter, tag, sentBefore) => {
    const { text, scripts } = await get(adapter, tag, { pageData: data });

    expect(text).toContain(sentBefore);
    expect(scripts).toHaveLength(1);
    expect(text.trimEnd()).toMatch(/<\/html>$/);
    // The data is in the head, so the client has what it needs to render.
    expect(text).toContain('"title":"from the server"');
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[litro] SSR stream error'),
      tag,
      expect.any(String),
      expect.objectContaining({ message: 'render failed' }),
    );
  });
});

describe('a FAST page that extends LitroPage and has no data', () => {
  it('renders on the server when it exports no pageData', async () => {
    const { text, scripts } = await get(fastAdapter, 'fast-good');

    expect(text).toContain('<p>rendered</p>');
    expect(scripts).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('renders on the server when its fetcher fails', async () => {
    const { text, scripts } = await get(fastAdapter, 'fast-good', { pageData: definePageData(fail) });

    expect(text).toContain('<p>rendered</p>');
    expect(scripts).toHaveLength(1);
  });
});

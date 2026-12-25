/**
 * The real Lit outlet, router and hydration support together (issue 336).
 *
 * The outlet lets the router keep the server's page only when hydration
 * support is installed, so a check that wrongly says "not installed" would
 * turn the feature off without a sound. Only the real modules can show that.
 *
 * Markup that does match cannot be tested here: vitest loads Lit's development
 * build and the production build of its hydration support, and the two do not
 * fit together. `e2e/playground/keep-server-page.spec.ts` covers that case.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@lit-labs/ssr-client/lit-element-hydrate-support.js';

const { LitElement, html } = await import('lit');
await import('../LitroOutlet.js');

/** Loads one page whose server markup carries `digest`. */
async function load(tag: string, digest: string): Promise<{ first: Element; outlet: Element }> {
  document.body.innerHTML = '';
  const outlet = document.createElement('litro-outlet') as HTMLElement & { routes: unknown };
  outlet.innerHTML = `<${tag}></${tag}>`;
  const first = outlet.firstElementChild!;
  first.attachShadow({ mode: 'open' }).innerHTML = `<!--lit-part ${digest}--><p>content</p><!--/lit-part-->`;
  outlet.routes = [
    {
      path: '/',
      component: tag,
      action: () =>
        customElements.define(
          tag,
          class extends LitElement {
            override render() {
              return html`<p>content</p>`;
            }
          },
        ),
    },
  ];
  document.body.appendChild(outlet);
  await vi.waitFor(() => expect(outlet.hasAttribute('data-litro-settled')).toBe(true));
  return { first, outlet };
}

afterEach(() => vi.restoreAllMocks());

describe('<litro-outlet> on a first load', () => {
  it('tries to keep the page, and renders it again when its markup does not match', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Lit reports the mismatch as an unhandled rejection too, as it always has.
    const ignore = (): void => {};
    const others = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection').on('unhandledRejection', ignore);
    try {
      const { first, outlet } = await load('keep-wrong', 'AAAAAAAAAAA=');
      expect(first.isConnected).toBe(false);
      expect(outlet.children).toHaveLength(1);
      expect(outlet.firstElementChild!.shadowRoot!.querySelectorAll('p')).toHaveLength(1);
      expect(warn.mock.calls.flat().join(' ')).toContain('<keep-wrong> could not take over');
    } finally {
      process.off('unhandledRejection', ignore);
      for (const listener of others) process.on('unhandledRejection', listener);
    }
  });
});

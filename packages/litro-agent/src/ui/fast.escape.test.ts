/**
 * Agent UI prints a component's values as text, whoever made the renderer.
 *
 * An app can set the shared renderer by hand (`playground-fast` does, in
 * `components/demo-weather-card.ts`). Without a page manifest nothing else has
 * made that renderer safe. A file of its own: once a test has done it, the
 * library's class stays safe for the whole process.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@microsoft/fast-ssr/install-dom-shim.js';
import fastSSR from '@microsoft/fast-ssr';

const { templateRenderer } = fastSSR({ renderMode: 'async' });
(globalThis as Record<string, unknown>).__litro_fast_template_renderer__ = templateRenderer;

const { FASTElement, attr, customElement, html: fastHtml } = await import('@microsoft/fast-element');

@customElement({ name: 'city-card', template: fastHtml<CityCard>`<b>${(card) => card.city}</b>` })
class CityCard extends FASTElement {
  @attr city = '';
}
void CityCard;

const card = '<city-card city="&lt;img src=x onerror=alert(1)&gt;"></city-card>';

describe('uiFast with a renderer the app made', () => {
  afterEach(() => {
    vi.doUnmock('@beatzball/litro/adapter/fast/ssr-escape');
    vi.resetModules();
  });

  // First: after the next test the class is safe, and this one proves nothing.
  it('refuses to render with a litro that cannot make it safe', async () => {
    vi.doMock('@beatzball/litro/adapter/fast/ssr-escape', () => {
      throw new Error('Package subpath is not defined by "exports"');
    });
    const { uiFast } = await import('./fast.js');
    await expect(uiFast(card)).rejects.toThrow(/Update @beatzball\/litro/);
  });

  it('prints an attribute value as text', async () => {
    const { uiFast } = await import('./fast.js');
    const { html } = await uiFast(card);
    expect(html).toContain('<b>&lt;img src=x onerror=alert(1)&gt;</b>');
    expect(html).not.toContain('<img');
  });
});

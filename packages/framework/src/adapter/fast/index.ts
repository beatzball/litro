/**
 * adapter/fast/index.ts — FAST Element framework adapter
 *
 * Implements FrameworkAdapter for Microsoft FAST Element 2.x.
 *
 * SSR: @microsoft/fast-ssr renders components as Declarative Shadow DOM (DSD)
 * Hydration: @microsoft/fast-element/install-element-hydration patches FASTElement
 *            to respect the defer-hydration attribute
 * Styles: Shadow DOM with adoptedStyleSheets (same as Lit)
 */

import type { ViewTemplate } from '@microsoft/fast-element';
import type { FrameworkAdapter } from '../types.js';
import { batchRenderResult } from '../stream.js';
import { escapeBoundValues } from './ssr-escape.js';

/**
 * Render a FAST component to an AsyncIterable<string> of HTML chunks.
 *
 * The templateRenderer is initialized by the manifestPreamble (ssr-init.ts)
 * at module eval time — before any page components are defined. We import it
 * here to reuse the same singleton for every render call.
 *
 * serverData is bound to the page element as a property, the way Lit's adapter
 * does it. It must never travel through module or global state: the renderer
 * yields the opening `<page-x` before it connects the element, so another
 * request's render can start in between and would replace a shared value. That
 * showed one user's data in another user's page (SSR-009).
 */
async function* renderFastPage(
  tag: string,
  serverData: unknown,
): AsyncIterable<string> {
  // The templateRenderer was initialized by the manifest preamble (which runs
  // at module eval time, before any page component is defined) and stored on
  // globalThis. Retrieve it here.
  const templateRenderer = (globalThis as any).__litro_fast_template_renderer__;
  if (!templateRenderer) {
    throw new Error(
      '[litro:fast] templateRenderer not found. ' +
      'Ensure LITRO_ADAPTER=fast is set and the manifest preamble ran.',
    );
  }

  // The preamble does this too. It is repeated here so that no page renders
  // through a renderer that prints bound values unescaped (SSR-010).
  escapeBoundValues(templateRenderer, await import('@microsoft/fast-element'));

  // Without data, a plain HTML string is enough: FAST SSR finds registered
  // custom elements by tag name and renders their templates as DSD.
  const result = serverData != null
    ? templateRenderer.render(await pageTemplate(tag), undefined, { serverData })
    : templateRenderer.render(`<${tag}></${tag}>`);

  yield* batchRenderResult(result);
}

/** One compiled `<page-x :serverData="...">` template per page tag. It holds
 *  no data: the value comes from the source object of each render call. */
const pageTemplates = new Map<string, ViewTemplate<PageSource>>();

interface PageSource {
  serverData: unknown;
}

async function pageTemplate(tag: string): Promise<ViewTemplate<PageSource>> {
  let template = pageTemplates.get(tag);
  if (!template) {
    // Imported here and not at the top of the file: fast-element reads
    // `document` while it loads, and the DOM shim is only in place once the
    // manifest preamble has run (SSR-007).
    const { html } = await import('@microsoft/fast-element');
    // `html` is a template tag, so a tag name known only at run time needs a
    // strings array made by hand. FAST accepts one only if it has `raw`.
    const strings = [`<${tag} :serverData="`, `"></${tag}>`];
    template = html<PageSource>(
      Object.assign(strings, { raw: strings }) as TemplateStringsArray,
      (source) => source.serverData,
    );
    pageTemplates.set(tag, template);
  }
  return template;
}

export const fastAdapter: FrameworkAdapter = {
  name: 'fast',

  renderPage(tag: string, serverData: unknown): AsyncIterable<string> {
    return renderFastPage(tag, serverData);
  },

  getHeadScripts(_options: { isDev: boolean; basePath: string }): string {
    return '';
  },

  needsDSDPolyfill: true,

  clientEntryModule: '../adapter/fast/runtime/client.js',

  vitePlugins() {
    return [];
  },

  nitroConfig() {
    return {
      // FAST packages are intentionally NOT inlined. Keeping them external
      // ensures a single copy of @microsoft/fast-element across the entire
      // module graph (both page modules and the @beatzball/litro workspace
      // package). The manifest preamble's imports appear first in the bundle,
      // so Node evaluates the DOM shim → fastSSR() → fast-element in the
      // correct order. ensure-dom.ts provides a synchronous fallback shim
      // for the external @beatzball/litro dependency chain.
    };
  },

  serverPolyfills() {
    return ['@microsoft/fast-ssr/install-dom-shim.js'];
  },

  manifestPreamble() {
    // These imports MUST appear before any page module import in the manifest.
    // 1. DOM shim: provides globalThis.document etc. for @microsoft/fast-element
    //    which accesses document at module eval time.
    // 2. fastSSR(): patches FAST Element internals for SSR (SSRElementController,
    //    SSR template compiler). Must run before any component is defined.
    //
    // The templateRenderer is stored on globalThis so renderFastPage() can
    // retrieve it without re-initializing.
    //
    // IMPORTANT: The DOM shim import uses `import * as` (not bare `import`)
    // because Rollup tree-shakes bare side-effect-only imports of external
    // packages that lack "sideEffects" in package.json. A namespace binding
    // prevents this — `_domShim` is unused but Rollup can't prove it.
    return [
      `import * as _domShim from '@microsoft/fast-ssr/install-dom-shim.js';`,
      `globalThis.__litro_dom_shim__ = _domShim;`,
      `import _fastSSR from '@microsoft/fast-ssr';`,
      `var _ssrResult = _fastSSR({ renderMode: 'async' });`,
      `globalThis.__litro_fast_template_renderer__ = _ssrResult.templateRenderer;`,
      // Without this, FAST keeps every rendered element in memory.
      `import { skipDefinitionSubscriptions as _skipSubs } from '@beatzball/litro/adapter/fast/ssr-subscriptions';`,
      `_skipSubs();`,
      // Agent UI renders through the same renderer, without renderFastPage().
      `import * as _fastElement from '@microsoft/fast-element';`,
      `import { escapeBoundValues as _escapeBound } from '@beatzball/litro/adapter/fast/ssr-escape';`,
      `_escapeBound(_ssrResult.templateRenderer, _fastElement);`,
      // 3. <litro-link>: the element has to be in the server registry or FAST
      //    SSR prints a bare tag with no shadow root and no <a href>, which
      //    leaves every link dead with JavaScript off. It is imported after
      //    the DOM shim, so @microsoft/fast-element already has its globals.
      //    Defining before fastSSR() runs is fine — fastSSR swaps the
      //    template compiler, which is read at render time, not at define
      //    time. `import * as` + globalThis is BUILD-002.
      `import * as _litroLink from '@beatzball/litro/adapter/fast/runtime/LitroLink.js';`,
      `globalThis.__litro_link__ = _litroLink;`,
      // Ensure the adapter env var is available at runtime — nitro.config.ts
      // sets it at build time, but it's lost in the production bundle.
      `process.env.LITRO_ADAPTER = 'fast';`,
    ].join('\n');
  },
};

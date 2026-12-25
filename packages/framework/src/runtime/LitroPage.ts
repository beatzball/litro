/**
 * LitroPage.ts — Optional base class for pages that use framework-managed data fetching.
 *
 * Provides two things:
 *   1. `LitroPageMixin` — a class mixin for page authors who need to compose
 *      multiple base classes (e.g. combining LitroPage with another mixin).
 *   2. `LitroPage` — a ready-to-extend concrete base class equivalent to
 *      `LitroPageMixin(LitElement)`.
 *
 * Both are entirely optional. Page authors can implement `onBeforeEnter`
 * directly without using this base class if they prefer explicit control.
 *
 * ## Data flow
 *
 *   SSR load:
 *     Server calls `pageData.fetcher(event)`, serializes the result into the
 *     HTML shell as <script type="application/json" id="__litro_data__">.
 *     The client bootstraps, LitroRouter fires `onBeforeEnter()` on the
 *     page element, which calls `getServerData()` to read the script tag and
 *     stores the parsed value in `this.serverData`.
 *
 *   Client navigation (after initial SSR load):
 *     The script tag is gone (removed after first read). `getServerData()`
 *     returns null. `onBeforeEnter()` falls through to calling `fetchData()`,
 *     which the subclass overrides to hit an API route.
 *
 * ## Import note
 *
 *   This file imports from 'lit', 'lit/decorators.js', './page-data.js', and
 *   type-only from '@beatzball/litro-router'. It is safe to include in both the client bundle and
 *   SSR module graph. However, it must NOT be imported in Nitro server code
 *   directly — use it only in page source files and the client runtime barrel
 *   (litro/runtime).
 *
 *   The LitroLocation type import is type-only (erased at runtime) so it
 *   has zero runtime cost and will not trigger any window/DOM access.
 */

import { LitElement, type CSSResultGroup } from 'lit';
import { state } from 'lit/decorators.js';
import { getServerData, isServerPage, serverDataFailed } from './page-data.js';
import { pageReset } from './page-reset.js';
import type { LitroLocation } from '@beatzball/litro-router';

// Generic constructor constraint used by the mixin pattern.
type Constructor<T = LitElement> = new (...args: any[]) => T;

/**
 * Public API surface of the mixin — used as the explicit return type to
 * avoid TS4094 ("private/protected member of anonymous class type").
 */
export interface LitroPageInterface {
  serverData: unknown;
  loading: boolean;
  onBeforeEnter(location: LitroLocation): Promise<void>;
  fetchData(location: LitroLocation): Promise<unknown>;
}

/**
 * Mixin that adds framework-managed data fetching to any LitElement subclass.
 *
 * Usage:
 * ```ts
 * class MyPage extends LitroPageMixin(LitElement) {
 *   override async fetchData(location: LitroLocation) {
 *     const res = await fetch(`/api/items/${location.params.id}`);
 *     return res.json();
 *   }
 *   render() {
 *     return html`...`;
 *   }
 * }
 * ```
 */
export const LitroPageMixin = <T extends Constructor>(Base: T): (new (...args: any[]) => LitroPageInterface) & T => {
  class LitroPageClass extends Base {
    /**
     * The shadow-root box model, inherited by every page.
     *
     * Lit reads `static styles` off the prototype chain, so a page that
     * declares none of its own gets this and needs no change at all. A page
     * that DOES declare `static override styles` replaces this one, and must
     * compose instead:
     *
     *     static override styles = [pageReset, css`...`];
     *
     * `e2e/_shared/mobile-overflow.ts` is what catches a page that forgot.
     * See `.agents/rules/adapters-ssr.md` (SSR-008).
     */
    static styles: CSSResultGroup = pageReset;

    /**
     * The page data, populated either from the server-injected script tag
     * (on SSR load) or from `fetchData()` (on client navigation).
     *
     * Type is `unknown` at the mixin level; subclasses narrow it with a local
     * cast in render(): `const data = this.serverData as MyDataShape | null`.
     * Do NOT use `@state() declare serverData` — the `declare` modifier causes
     * jiti/oxc-transform to throw in SSG mode.
     */
    @state() serverData: unknown = null;

    /**
     * True while `fetchData()` is running on a client navigation.
     * Use this to show a loading indicator.
     */
    @state() loading = false;

    /**
     * Pre-populate serverData before Lit's first render fires.
     *
     * When a page module is lazily imported by the router, the browser upgrades
     * any already-connected SSR'd page element (customElements.define() triggers
     * an upgrade + connectedCallback for elements already in the DOM). At that
     * moment serverData is still null (default), so render() returns a
     * structurally different template than the DSD (e.g., "<p>Loading</p>" vs
     * "<starlight-page>"), causing a Lit hydration mismatch error.
     *
     * Fix: read the JSON script tag (WITHOUT removing it — getServerData() would
     * remove it, breaking onBeforeEnter()) and set serverData synchronously
     * after super.connectedCallback(). Lit batches requestUpdate() calls in the
     * same microtask, so this assignment is included in the very first render.
     *
     * The script tag is left in place for onBeforeEnter() to read and remove
     * normally when the router mounts the fresh page element.
     *
     * Guard: skipped when serverData is already non-null (i.e., this is a
     * router-created element whose onBeforeEnter() ran before connection).
     */
    override connectedCallback(): void {
      super.connectedCallback();
      if (this.serverData === null && typeof document !== 'undefined') {
        const scriptEl = document.getElementById('__litro_data__');
        if (scriptEl) {
          try {
            this.serverData = JSON.parse(scriptEl.textContent || '');
          } catch {
            // malformed JSON — ignore; first render will use null
          }
        }
      }
    }

    /**
     * LitroRouter lifecycle hook — called before the element enters the DOM.
     *
     * On first SSR load: reads server-serialized data from the script tag
     * (via `getServerData()`) and stores it in `this.serverData`. This is
     * synchronous from the component's perspective — the data is already in
     * the DOM as JSON.
     *
     * On client navigation: `getServerData()` returns null (the script tag
     * was consumed on first load). Falls through to calling `fetchData()` with
     * the current router location.
     *
     * @param location - The target LitroLocation (pathname, params, search, hash).
     */
    async onBeforeEnter(location: LitroLocation): Promise<void> {
      // Attempt to read SSR-injected data first.
      const initial = getServerData();
      const kept = isServerPage(this);
      if (initial !== null) {
        // A page kept from the server has this data since connectedCallback().
        // Setting an equal copy would only render everything again.
        if (!kept || this.serverData === null) this.serverData = initial;
        return;
      }
      if (kept && this.fetchData === LitroPageClass.prototype.fetchData && !serverDataFailed()) return;

      // No SSR data available. On a client-side navigation, call the subclass
      // hook to fetch data from an API route. A page kept from the server
      // does the same when it has a hook of its own, or when its fetcher
      // failed on the server. It shows content already, so it does not
      // switch to its loading state.
      this.loading = !kept;
      try {
        this.serverData = await this.fetchData(location);
      } finally {
        this.loading = false;
      }
    }

    /**
     * Override in page components to fetch data during client-side navigation.
     *
     * This is NOT called on the first SSR page load — data is read from the
     * server-injected script tag instead. It IS called on every subsequent
     * client navigation to this page.
     *
     * ## Default behavior
     *
     * The default implementation re-fetches the current page URL with
     * `Accept: application/json`. The SSR handler detects this header and
     * returns only the `definePageData` result as JSON, skipping the full HTML
     * render. This means pages that use `definePageData` get SPA navigation
     * data fetching for free — no `fetchData()` override is needed.
     *
     * ## Custom override
     *
     * Override this method to hit a different endpoint (e.g., a dedicated API
     * route) instead of relying on content negotiation:
     *
     * ```ts
     * override async fetchData(location: LitroLocation) {
     *   const res = await fetch(`/api/items/${location.params.id}`);
     *   return res.json();
     * }
     * ```
     *
     * @param location - The target LitroLocation with params and query.
     * @returns A JSON-serializable value that will be stored in `this.serverData`.
     */
    async fetchData(location: LitroLocation): Promise<unknown> {
      // Default: re-fetch page data from the server using content negotiation.
      // The SSR handler detects Accept: application/json and returns only the
      // definePageData result as JSON, skipping the full HTML render.
      // Subclasses can override this to hit a custom API endpoint instead.
      try {
        const res = await fetch(location.pathname + location.search, {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) return null;
        return res.json();
      } catch {
        return null;
      }
    }
  }

  return LitroPageClass as unknown as (new (...args: any[]) => LitroPageInterface) & T;
};

/**
 * Convenience base class for page components.
 *
 * Equivalent to `LitroPageMixin(LitElement)`. Extend this class when you
 * do not need to compose multiple mixins:
 *
 * ```ts
 * @customElement('page-home')
 * export class HomePage extends LitroPage {
 *   override async fetchData() {
 *     const res = await fetch('/api/hello');
 *     return res.json();
 *   }
 *
 *   render() {
 *     const data = this.serverData as { message: string } | null;
 *     if (this.loading) return html`<p>Loading...</p>`;
 *     return html`<h1>${data?.message}</h1>`;
 *   }
 * }
 * ```
 */
export class LitroPage extends LitroPageMixin(LitElement) {}

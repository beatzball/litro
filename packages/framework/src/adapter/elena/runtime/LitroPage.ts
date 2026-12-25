/**
 * LitroPage (Elena) — Optional base class for pages with framework-managed data fetching.
 *
 * Elena implementation mirroring the Lit/FAST LitroPage contract:
 *
 * - `serverData` — populated from SSR global, client script tag, or fetchData()
 * - `loading` — true while fetchData() is running
 * - `onBeforeEnter(location)` — router lifecycle hook
 * - `fetchData(location)` — override for client-side data fetching
 *
 * Elena uses `static props` for reactive properties (equivalent to Lit's @state
 * or FAST's @observable). A change after the first render shows only for a prop
 * whose name is all lowercase, so `loading` does and `serverData` does not: see
 * `keepServerPage` below.
 *
 * SSR data flow:
 *   Elena SSR calls `constructor()` then `render()` — no connectedCallback().
 *   The constructor reads `globalThis.__litro_ssr_page_data__` (set by the
 *   adapter's renderPage() before calling ssr()). This is safe because
 *   Node.js SSR is single-threaded and sequential.
 *
 * Client data flow:
 *   connectedCallback() reads from the server-injected <script id="__litro_data__">
 *   tag (same as Lit/FAST). On SPA navigation, onBeforeEnter() calls fetchData().
 */

import { Elena } from '@elenajs/core';
import { getServerData, hasServerData, isServerPage, serverDataFailed } from '../../../runtime/page-data.js';
import type { LitroLocation } from '@beatzball/litro-router';

export interface LitroPageInterface {
  serverData: unknown;
  loading: boolean;
  onBeforeEnter(location: LitroLocation): Promise<void>;
  fetchData(location: LitroLocation): Promise<unknown>;
}

export class LitroPage extends Elena(HTMLElement) implements LitroPageInterface {
  static props = ['serverData', 'loading'];

  serverData: unknown = null;
  loading = false;

  /**
   * Whether the router keeps this page's server-rendered element on a first
   * load. An Elena page must not simply be told to render again: a second
   * render rewrites the light DOM of the components inside it, and a layout
   * component loses its content. Nor does it render by itself when
   * `serverData` changes: Elena writes a changed prop to an attribute, HTML
   * makes that name lowercase, and Elena does not know `serverdata`.
   *
   * So a page is replaced instead when something changes after its first
   * render: it has its own `onBeforeEnter()`, or it has to get its data in
   * the browser. A page that shows its own changes can set
   * `static keepServerPage = true`.
   */
  static get keepServerPage(): boolean {
    const page = this.prototype;
    if (page.onBeforeEnter !== LitroPage.prototype.onBeforeEnter) return false;
    return hasServerData() || (page.fetchData === LitroPage.prototype.fetchData && !serverDataFailed());
  }
  static set keepServerPage(value: boolean) {
    // Some builds turn a static field into an assignment, which ends up here.
    Object.defineProperty(this, 'keepServerPage', { value, writable: true, configurable: true });
  }

  constructor() {
    super();
    // SSR path: Elena SSR calls constructor() → render(). No connectedCallback.
    // Read server data from the global set by the adapter's renderPage().
    if (typeof (globalThis as any).__litro_ssr_page_data__ !== 'undefined') {
      this.serverData = (globalThis as any).__litro_ssr_page_data__;
    }
  }

  override connectedCallback(): void {
    // Read __litro_data__ BEFORE super.connectedCallback() — Elena's
    // connectedCallback calls render(), so serverData must be populated
    // before the first render. Otherwise the page renders with null data,
    // replacing SSR'd content with "Loading..." before re-rendering.
    if (this.serverData === null && typeof document !== 'undefined') {
      const scriptEl = document.getElementById('__litro_data__');
      if (scriptEl) {
        try {
          this.serverData = JSON.parse(scriptEl.textContent || '');
        } catch {
          // malformed JSON — ignore
        }
      }
    }

    if (typeof super.connectedCallback === 'function') {
      super.connectedCallback();
    }
  }

  async onBeforeEnter(location: LitroLocation): Promise<void> {
    const initial = getServerData();
    // The same three cases as the Lit page: see runtime/LitroPage.ts.
    const kept = isServerPage(this);
    if (initial !== null) {
      if (!kept || this.serverData === null) this.serverData = initial;
      return;
    }
    if (kept && this.fetchData === LitroPage.prototype.fetchData && !serverDataFailed()) return;

    this.loading = !kept;
    try {
      this.serverData = await this.fetchData(location);
    } finally {
      this.loading = false;
    }
  }

  async fetchData(location: LitroLocation): Promise<unknown> {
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

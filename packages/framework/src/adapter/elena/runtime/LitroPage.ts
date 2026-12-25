/**
 * LitroPage (Elena) — Optional base class for pages with framework-managed data fetching.
 *
 * Elena implementation mirroring the Lit/FAST LitroPage contract:
 *
 * - `serverData` — populated by the adapter (SSR), the client script tag, or fetchData()
 * - `loading` — true while fetchData() is running
 * - `onBeforeEnter(location)` — router lifecycle hook
 * - `fetchData(location)` — override for client-side data fetching
 *
 * Elena uses `static props` for reactive properties (equivalent to Lit's @state
 * or FAST's @observable). Props declared in this array trigger batched re-renders.
 *
 * SSR data flow:
 *   Elena SSR calls `constructor()` then `render()` — no connectedCallback().
 *   The adapter's renderPage() sets `serverData` on the instance in between.
 *
 * Client data flow:
 *   connectedCallback() reads from the server-injected <script id="__litro_data__">
 *   tag (same as Lit/FAST). On SPA navigation, onBeforeEnter() calls fetchData().
 */

import { Elena } from '@elenajs/core';
import { getServerData } from '../../../runtime/page-data.js';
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
    if (initial !== null) {
      this.serverData = initial;
      return;
    }

    this.loading = true;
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

/**
 * pages/browser-data.ts — route: /browser-data
 *
 * A page with no `pageData`: it gets its data in the browser, on the first load
 * too. Used by e2e/playground/browser-data.spec.ts.
 */

import { html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { LitroPage } from '@beatzball/litro/runtime';

interface Data {
  message: string;
}

@customElement('page-browser-data')
export class BrowserDataPage extends LitroPage {
  override async fetchData(): Promise<Data> {
    return { message: 'Data from the browser' };
  }

  override render() {
    return html`<h1>${(this.serverData as Data | null)?.message ?? 'No data yet'}</h1>`;
  }
}

export default BrowserDataPage;

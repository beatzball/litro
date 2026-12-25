/**
 * pages/browser-data.ts — route: /browser-data
 *
 * A page with no `pageData`: it gets its data in the browser, on the first load
 * too. Used by e2e/playground-elena/browser-data.spec.ts.
 */

import { html } from '@elenajs/core';
import { LitroPage } from '@beatzball/litro/adapter/elena/page';

interface Data {
  message: string;
}

export class BrowserDataPage extends LitroPage {
  static override tagName = 'page-browser-data';

  override async fetchData(): Promise<Data> {
    return { message: 'Data from the browser' };
  }

  override render() {
    return html`<h1>${(this.serverData as Data | null)?.message ?? 'No data yet'}</h1>`;
  }
}

BrowserDataPage.define();

export default BrowserDataPage;

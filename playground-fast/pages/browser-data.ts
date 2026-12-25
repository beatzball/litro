/**
 * pages/browser-data.ts — route: /browser-data
 *
 * A page with no `pageData`: it gets its data in the browser, on the first load
 * too. Used by e2e/playground-fast/browser-data.spec.ts.
 */

import { html } from '@microsoft/fast-element';
import { LitroPage } from '@beatzball/litro/adapter/fast/page';

interface Data {
  message: string;
}

export class BrowserDataPage extends LitroPage {
  override async fetchData(): Promise<Data> {
    return { message: 'Data from the browser' };
  }
}

BrowserDataPage.define({
  name: 'page-browser-data',
  template: html<BrowserDataPage>`<h1>${x => (x.serverData as Data | null)?.message ?? 'No data yet'}</h1>`,
});

export default BrowserDataPage;

/**
 * pages/failed-data.ts — route: /failed-data
 *
 * A page whose fetcher fails while the server renders the page, and works when
 * the browser asks again. Used by e2e/playground-elena/browser-data.spec.ts.
 */

import { html } from '@elenajs/core';
import { LitroPage } from '@beatzball/litro/adapter/elena/page';
import { definePageData } from '@beatzball/litro/runtime/page-data.js';

interface Data {
  message: string;
}

export const pageData = definePageData<Data>(async (event) => {
  if (event.req.headers.get('accept') !== 'application/json') {
    throw new Error('This page fails on the server on purpose.');
  }
  return { message: 'Data from the second try' };
});

export class FailedDataPage extends LitroPage {
  static override tagName = 'page-failed-data';

  override render() {
    return html`<h1>${(this.serverData as Data | null)?.message ?? 'No data yet'}</h1>`;
  }
}

FailedDataPage.define();

export default FailedDataPage;

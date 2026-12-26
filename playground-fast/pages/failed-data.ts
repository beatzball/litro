/**
 * pages/failed-data.ts — route: /failed-data
 *
 * A page whose fetcher fails while the server renders the page, and works when
 * the browser asks again. Used by e2e/playground-fast/browser-data.spec.ts.
 */

import { html } from '@microsoft/fast-element';
import { LitroPage } from '@beatzball/litro/adapter/fast/page';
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

export class FailedDataPage extends LitroPage {}

FailedDataPage.define({
  name: 'page-failed-data',
  template: html<FailedDataPage>`<h1>${x => (x.serverData as Data | null)?.message ?? 'No data yet'}</h1>`,
});

export default FailedDataPage;

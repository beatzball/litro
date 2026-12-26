/**
 * pages/failed-data.ts — route: /failed-data
 *
 * A page whose fetcher fails while the server renders the page, and works when
 * the browser asks again. Used by e2e/playground/browser-data.spec.ts.
 */

import { html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { LitroPage } from '@beatzball/litro/runtime';
import { definePageData } from '@beatzball/litro';

interface Data {
  message: string;
}

export const pageData = definePageData<Data>(async (event) => {
  if (event.req.headers.get('accept') !== 'application/json') {
    throw new Error('This page fails on the server on purpose.');
  }
  return { message: 'Data from the second try' };
});

@customElement('page-failed-data')
export class FailedDataPage extends LitroPage {
  override render() {
    return html`<h1>${(this.serverData as Data | null)?.message ?? 'No data yet'}</h1>`;
  }
}

export default FailedDataPage;

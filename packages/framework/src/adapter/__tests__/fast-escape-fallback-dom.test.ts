/**
 * The start check of `ssr-escape.ts` accepts the DOM stand-in of
 * `ensure-dom.ts`. It has fewer features than the one from
 * `@microsoft/fast-ssr`, and whichever loads first wins. A check that is too
 * strict would stop the server for no reason.
 *
 * A file of its own, because the order of the imports is the test.
 */
import { expect, it } from 'vitest';
import '../fast/ensure-dom.js';
// Before fast-ssr, as `runtime/LitroPage.ts` does: FASTElement extends the
// HTMLElement that exists at this moment.
import { html } from '@microsoft/fast-element';

it('escapes with the stand-in too', async () => {
  const { templateRenderer } = await import('../fast/ssr-init.js');
  const template = html<{ name: string }>`<p>${(data) => data.name}</p>`;
  const chunks = templateRenderer.render(template, undefined, { name: '<img src=x>' });
  expect([...(chunks as Iterable<string>)].join('')).toBe('<p>&lt;img src=x&gt;</p>');
});

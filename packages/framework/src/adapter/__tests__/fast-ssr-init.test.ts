/**
 * `ssr-init.ts` hands out a renderer that is already safe (SSR-010).
 *
 * Agent UI renders through it in a process that has no page manifest. A file
 * of its own: the wrapper changes the library's class for the whole process,
 * so another test in this file could hide a missing call.
 */
import { expect, it } from 'vitest';
import { templateRenderer } from '../fast/ssr-init.js';

it('prints a bound string as text', async () => {
  const { html } = await import('@microsoft/fast-element');
  const template = html<{ name: string }>`<p>${(data) => data.name}</p>`;
  const chunks = templateRenderer.render(template, undefined, { name: '<img src=x>' });
  expect([...(chunks as Iterable<string>)].join('')).toBe('<p>&lt;img src=x&gt;</p>');
});

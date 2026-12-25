/**
 * runtime/recover-render.ts — a page that fails halfway still works
 *
 * The response has started by the time a component throws, so the status and
 * the markup already sent cannot be taken back. The client can still render
 * the page, if it gets its script. Without help it does not: the markup may
 * stop inside a tag or a `<template>`, and there the parser reads a `<script>`
 * as an attribute or as inert content.
 */

import { RENDER_FAILED_ATTRIBUTE } from './page-data.js';

/** Elements whose content is text up to their own end tag. */
const TEXT_ELEMENTS = new Set(['script', 'style', 'textarea', 'title']);

/**
 * Returns the text that ends `html` so that markup after it is parsed as part
 * of the page again: it closes the tag, comment or text element that is cut
 * off, every open `<template>`, and the page element.
 *
 * Other open elements need nothing. `</template>` closes all that is open
 * inside it.
 */
export function closeCutMarkup(html: string, componentTag: string): string {
  let openTemplates = 0;
  let ending = '';
  let started = false;
  let at = 0;

  while ((at = html.indexOf('<', at)) !== -1) {
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      if (end === -1) {
        ending = '-->';
        break;
      }
      at = end + 3;
      continue;
    }

    const name = /^<\/?([a-z][^\s/>]*)/i.exec(html.slice(at, at + 128))?.[1].toLowerCase();
    if (!name) {
      at += 1;
      continue;
    }
    const isEndTag = html[at + 1] === '/';

    // Find the `>` that ends the tag. One inside a quoted value does not.
    let quote = '';
    let end = at + 1;
    for (; end < html.length; end++) {
      const char = html[end];
      if (quote) {
        if (char === quote) quote = '';
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        break;
      }
    }
    if (end === html.length) ending = `${quote}>`;

    if (name === componentTag) started = true;
    if (name === 'template') openTemplates += isEndTag ? -1 : 1;
    if (!isEndTag && TEXT_ELEMENTS.has(name)) {
      const endTag = new RegExp(`</${name}`, 'gi');
      endTag.lastIndex = end;
      const close = endTag.exec(html);
      if (!close) {
        ending += `</${name}>`;
        break;
      }
      at = close.index;
      continue;
    }
    at = end;
  }

  // Nothing rendered: send the bare element, for the client to fill.
  if (!started) ending += `<${componentTag}>`;
  return `${ending}${'</template>'.repeat(Math.max(openTemplates, 0))}</${componentTag}>`;
}

/**
 * Passes a render through. If it throws, logs the error and ends the markup in
 * place of failing the stream, so the rest of the document can follow.
 */
export async function* recoverRender(
  render: AsyncIterable<string>,
  componentTag: string,
): AsyncGenerator<string, void, undefined> {
  // Kept for closeCutMarkup(). These strings exist already, so this costs no
  // copy.
  const sent: string[] = [];
  try {
    for await (const chunk of render) {
      sent.push(chunk);
      yield chunk;
    }
  } catch (err) {
    console.warn(
      '[litro] SSR stream error for',
      componentTag,
      '— the client renders this page.',
      err,
    );
    yield closeCutMarkup(sent.join(''), componentTag);
    // Tells the outlet that the page is not whole, so the router replaces it.
    yield `<template ${RENDER_FAILED_ATTRIBUTE}></template>`;
  }
}

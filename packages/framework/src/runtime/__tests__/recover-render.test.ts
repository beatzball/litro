// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { closeCutMarkup, recoverRender } from '../recover-render.js';

const FOOT = '</litro-outlet>\n<script type="module" src="/_litro/app.js"></script></body></html>';

/** Parses a page that was cut off after `sent`, as a browser would. */
function parse(sent: string): Document {
  const page = `<!DOCTYPE html><body><litro-outlet>${sent}${closeCutMarkup(sent, 'page-x')}${FOOT}`;
  return new DOMParser().parseFromString(page, 'text/html');
}

const SHADOW = '<template shadowrootmode="open">';

describe('closeCutMarkup', () => {
  it.each([
    ['nothing was sent', ''],
    ['in the page tag', '<page-x'],
    ['after the page tag', '<page-x>'],
    ['in the shadow root', `<page-x>${SHADOW}<main><p>text`],
    ['between table rows', `<page-x>${SHADOW}<table><tr><td>1</td>`],
    ['in a nested component', `<page-x>${SHADOW}<my-card>${SHADOW}<div><b>`],
    ['after a nested component', `<page-x>${SHADOW}<my-card>${SHADOW}</template></my-card><ul>`],
    ['in a plain template', `<page-x>${SHADOW}<template><p>`],
    ['in a tag', `<page-x>${SHADOW}<a href="/x"`],
    ['in a double-quoted value', `<page-x>${SHADOW}<a title="a > b`],
    ['in a single-quoted value', `<page-x>${SHADOW}<a title='<template>`],
    ['in a template tag', '<page-x><template shadowrootmode="open"'],
    ['in a style element', `<page-x>${SHADOW}<style>p > a { color: red`],
    ['in a style tag', `<page-x>${SHADOW}<style media="print`],
    ['in a script', `<page-x>${SHADOW}<script>if (a < b) document.write("<template>`],
    ['in a comment', `<page-x>${SHADOW}<!-- <template> `],
    ['after a bare <', `<page-x>${SHADOW}<p>1 < 2 and <`],
    ['after a style that names a template', `<page-x>${SHADOW}<STYLE>/* <template> */</STYLE><p>`],
    ['after a letter that grows in lower case', `<page-x>${SHADOW}${'\u0130'.repeat(20)}<style>a</style><p>`],
  ])('leaves the client script working when the render stops %s', (_where, sent) => {
    const document = parse(sent);
    const scripts = document.querySelectorAll('script[type="module"]');

    // A script inside a <template> is not in the document, so this finds only
    // one that a browser would run.
    expect(scripts).toHaveLength(1);
    expect(scripts[0].getAttribute('src')).toBe('/_litro/app.js');
    expect(document.querySelectorAll('page-x')).toHaveLength(1);
    expect(document.querySelector('page-x script[type="module"]')).toBeNull();
  });

  it('keeps the client script outside a template when light DOM is cut', () => {
    // `</page-x>` cannot close the open <div>, so the script lands inside it.
    // A browser runs it there too.
    expect(parse('<page-x><div><p>text').querySelectorAll('script[type="module"]')).toHaveLength(1);
  });

  it('sends a clean page element when only its tag was cut', () => {
    expect(closeCutMarkup('<page-x', 'page-x')).toBe('></page-x>');
    expect(closeCutMarkup('', 'page-x')).toBe('<page-x></page-x>');
  });
});

describe('recoverRender', () => {
  async function collect(iterable: AsyncIterable<string>): Promise<string> {
    let out = '';
    for await (const chunk of iterable) out += chunk;
    return out;
  }

  it('passes a good render through unchanged', async () => {
    async function* good() {
      yield '<page-x>';
      yield 'a</page-x>';
    }
    expect(await collect(recoverRender(good(), 'page-x'))).toBe('<page-x>a</page-x>');
  });

  it('logs the error with the tag, and ends the markup', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new Error('boom');
    async function* bad() {
      yield `<page-x>${SHADOW}<p>`;
      throw error;
    }
    expect(await collect(recoverRender(bad(), 'page-x'))).toBe(
      `<page-x>${SHADOW}<p></template></page-x><template data-litro-render-failed></template>`,
    );
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'page-x', expect.any(String), error);
    warn.mockRestore();
  });

  it('closes the render when the client leaves', async () => {
    let closed = false;
    async function* endless() {
      try {
        for (;;) yield 'x';
      } finally {
        closed = true;
      }
    }
    for await (const _chunk of recoverRender(endless(), 'page-x')) break;
    expect(closed).toBe(true);
  });
});

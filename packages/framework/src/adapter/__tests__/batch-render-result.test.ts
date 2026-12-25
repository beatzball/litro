import { PassThrough } from 'node:stream';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { html, LitElement } from 'lit';
import { render } from '@lit-labs/ssr';
import { collectResult } from '@lit-labs/ssr/lib/render-result.js';
import { batchRenderResult, iterableToReadable } from '../stream.js';
import { litAdapter } from '../lit/index.js';
import { fastAdapter } from '../fast/index.js';

const BATCH = 16 * 1024;

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const chunks: string[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

/** The bytes a client gets: each chunk is encoded on its own, as a socket does. */
async function bytes(result: Iterable<unknown>): Promise<string> {
  const out: Buffer[] = [];
  const socket = new PassThrough();
  iterableToReadable(batchRenderResult(result)).pipe(socket);
  for await (const chunk of socket) out.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(out).toString('utf8');
}

describe('batchRenderResult', () => {
  it('joins small parts into one chunk', async () => {
    expect(await collect(batchRenderResult(['<p>', 'a', '</p>']))).toEqual(['<p>a</p>']);
  });

  it('sends a chunk when enough text is gathered, and loses nothing', async () => {
    const parts = Array.from({ length: 10_000 }, (_, i) => `<li>${i}</li>`);
    const chunks = await collect(batchRenderResult(parts));

    expect(chunks.join('')).toBe(parts.join(''));
    expect(chunks.length).toBe(Math.ceil(parts.join('').length / BATCH));
  });

  it('yields nothing for an empty render', async () => {
    expect(await collect(batchRenderResult([]))).toEqual([]);
    expect(await collect(batchRenderResult(['', '']))).toEqual([]);
  });

  it('flattens nested results and Promises in document order', async () => {
    const result = [
      '1',
      Promise.resolve(['2', Promise.resolve(['3', '4']), '5']),
      Promise.resolve('6'),
      Promise.resolve(''),
      Promise.resolve([]),
      '7',
    ];
    expect((await collect(batchRenderResult(result))).join('')).toBe('1234567');
  });

  it('sends what is rendered before it waits on a Promise', async () => {
    let finish!: (value: string[]) => void;
    const slow = new Promise<string[]>((resolve) => (finish = resolve));
    const reader = batchRenderResult(['<h1>', 'now', '</h1>', slow, '<p>end</p>']);

    // `slow` is still pending here. Without the early send this never settles.
    expect((await reader.next()).value).toBe('<h1>now</h1>');
    finish(['<p>', 'later', '</p>']);
    expect((await reader.next()).value).toBe('<p>later</p><p>end</p>');
    expect((await reader.next()).done).toBe(true);
  });

  it.each([
    ['at the size limit', ['a'.repeat(BATCH - 1) + '\uD83D', '\uDE00b']],
    ['before a Promise', ['a\uD83D', Promise.resolve(['\uDE00b'])]],
    ['inside a large part', ['é'.repeat(BATCH), '漢字😀'.repeat(BATCH)]],
  ])('keeps a multi-byte character whole %s', async (_where, parts) => {
    expect(await bytes(parts)).toBe(await collectResult(parts as never));
    expect(await bytes(parts)).not.toContain('\uFFFD');
  });

  it('sends what was rendered before an error, then fails', async () => {
    function* broken() {
      yield '<p>ok</p>';
      throw new Error('render failed');
    }
    const reader = batchRenderResult(broken());

    expect((await reader.next()).value).toBe('<p>ok</p>');
    await expect(reader.next()).rejects.toThrow('render failed');
  });

  it('reports a Promise that rejects while the client is slow, without an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const reader = batchRenderResult(['<p>ok</p>', Promise.reject(new Error('fetch failed'))]);
      expect((await reader.next()).value).toBe('<p>ok</p>');
      await new Promise((resolve) => setTimeout(resolve, 20));

      await expect(reader.next()).rejects.toThrow('fetch failed');
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('closes the renderer when the reader stops early', async () => {
    const closed: string[] = [];
    function* inner() {
      try {
        yield 'x'.repeat(BATCH);
        yield 'never';
      } finally {
        closed.push('inner');
      }
    }
    function* outer() {
      try {
        yield Promise.resolve(inner());
      } finally {
        closed.push('outer');
      }
    }
    for await (const _chunk of batchRenderResult(outer())) break;

    expect(closed).toEqual(['inner', 'outer']);
  });
});

describe('adapters send the same HTML in fewer chunks', () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({ id: i, name: `näme <${i}> 😀` }));

  it('Lit', async () => {
    class BatchLit extends LitElement {
      static override properties = { serverData: {} };
      declare serverData: typeof rows;
      override render() {
        return html`<ul>${this.serverData.map((r) => html`<li id=${r.id}>${r.name}</li>`)}</ul>`;
      }
    }
    customElements.define('batch-lit', BatchLit);

    const chunks = await collect(litAdapter.renderPage('batch-lit', rows));
    // The digest comment names the template, so the wrapper has to be the same.
    const { html: staticHtml, unsafeStatic } = await import('lit/static-html.js');
    const tag = unsafeStatic('batch-lit');
    const direct = await collectResult(
      render(staticHtml`<${tag} .serverData=${rows}></${tag}>`),
    );

    expect(chunks.join('')).toBe(direct);
    expect(chunks.length).toBe(Math.ceil(direct.length / BATCH));
  });

  describe('FAST', () => {
    const store = globalThis as Record<string, unknown>;
    beforeAll(async () => {
      await import('@microsoft/fast-ssr/install-dom-shim.js');
      const { default: fastSSR } = await import('@microsoft/fast-ssr');
      store.__litro_fast_template_renderer__ = fastSSR({ renderMode: 'async' }).templateRenderer;
      return () => void delete store.__litro_fast_template_renderer__;
    });

    it('matches the renderer on its own', async () => {
      const { FASTElement, html: fastHtml, repeat } = await import('@microsoft/fast-element');
      class BatchFast extends FASTElement {
        rows = rows;
      }
      BatchFast.define({
        name: 'batch-fast',
        template: fastHtml<BatchFast>`<ul>${repeat(
          (x) => x.rows,
          fastHtml<(typeof rows)[number]>`<li id="${(r) => r.id}">${(r) => r.id}</li>`,
        )}</ul>`,
      });
      const renderer = store.__litro_fast_template_renderer__ as {
        render(markup: string): Iterable<string | Promise<string>>;
      };
      let direct = '';
      for (const part of renderer.render('<batch-fast></batch-fast>')) direct += await part;

      const chunks = await collect(fastAdapter.renderPage('batch-fast', undefined));
      expect(direct).toContain('<li id="199">');
      expect(chunks.join('')).toBe(direct);
      expect(chunks.length).toBe(Math.ceil(direct.length / BATCH));
    });
  });
});

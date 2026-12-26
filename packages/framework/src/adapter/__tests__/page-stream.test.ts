/** The body of a page: head first, at the client's pace, and closed when the client leaves. */
import { describe, expect, it, vi } from 'vitest';
import { pageStream } from '../stream.js';

const text = (chunk: { value?: Uint8Array }) => new TextDecoder().decode(chunk.value);

function render(count: number) {
  const log = { yielded: 0, closed: false };
  async function* chunks() {
    try {
      for (let i = 0; i < count; i++) {
        log.yielded++;
        yield i === 1 ? '' : `<p>${i}</p>`;
      }
    } finally {
      log.closed = true;
    }
  }
  return { log, chunks: chunks() };
}

describe('pageStream', () => {
  it('joins the head, the render and the foot, and skips empty chunks', async () => {
    const body = pageStream('<head>', render(3).chunks, '</html>', vi.fn());
    expect(await new Response(body).text()).toBe('<head><p>0</p><p>2</p></html>');
  });

  it('gives the head before the render starts', async () => {
    const { log, chunks } = render(3);
    const reader = pageStream('<head>', chunks, '', vi.fn()).getReader();
    expect(text(await reader.read())).toBe('<head>');
    expect(log.yielded).toBe(0);
  });

  it('renders only what the client reads, and closes the render when the client leaves', async () => {
    const { log, chunks } = render(100);
    const reader = pageStream('<head>', chunks, '', vi.fn()).getReader();
    await reader.read();
    await reader.read();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(log.yielded).toBe(1);
    await reader.cancel();
    expect(log.closed).toBe(true);
  });

  it('reports an error of the stream and still ends the response', async () => {
    const onError = vi.fn();
    async function* broken() {
      yield 'a';
      throw new Error('broken');
    }
    expect(await new Response(pageStream('<head>', broken(), 'foot', onError)).text()).toBe('<head>a');
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'broken' }));
  });
});

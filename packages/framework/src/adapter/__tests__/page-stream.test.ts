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

  it('does not start the render when the client leaves just before it', async () => {
    const onError = vi.fn();
    const { log, chunks } = render(3);
    const reader = pageStream('<head>', chunks, '', onError).getReader();
    await reader.read();
    const next = reader.read();
    await Promise.resolve();
    await reader.cancel();
    await next;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(log.yielded).toBe(0);
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports no error when the client leaves while the render waits', async () => {
    const onError = vi.fn();
    let finish!: () => void;
    let closed = false;
    async function* waits() {
      try {
        await new Promise<void>((resolve) => (finish = resolve));
        yield 'late';
      } finally {
        closed = true;
      }
    }
    const reader = pageStream('<head>', waits(), '', onError).getReader();
    await reader.read();
    const next = reader.read();
    await vi.waitFor(() => expect(finish).toBeDefined());
    const canceled = reader.cancel();
    finish();
    await Promise.all([next, canceled]);
    expect(closed).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });
});

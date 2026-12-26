/**
 * adapter/stream.ts — Framework-agnostic stream utilities
 *
 * Converts an AsyncIterable<string> (the common output of all adapter
 * renderPage() implementations) into a Node.js Readable stream for use
 * with a web Response.
 *
 * This replaces the direct dependency on @lit-labs/ssr's RenderResultReadable,
 * which was Lit-specific. The adapter now returns a standard AsyncIterable
 * and this utility handles the Node.js stream plumbing.
 */

import { Readable } from 'node:stream';

/** Characters gathered before a chunk goes out. One socket write per 16 KB,
 *  in place of one per template part (often a few characters). */
const BATCH_CHARS = 16 * 1024;

/**
 * Joins the many small strings of an SSR render into larger ones.
 *
 * Lit and FAST yield one string per template part, and each one became its own
 * socket write: 1429 of them for a 45 KB page. The joined text is the same,
 * byte for byte.
 *
 * Streaming still works. When the renderer yields a Promise, everything
 * rendered so far goes out before the wait.
 *
 * @param result - A renderer's output: strings, and Promises that resolve to a
 *   string or to a nested result (`RenderResult` in Lit, plain strings in FAST).
 */
export async function* batchRenderResult(
  result: Iterable<unknown>,
): AsyncGenerator<string, void, undefined> {
  let text = '';

  // Hands over the gathered text. A character outside the basic plane is two
  // UTF-16 units, and each chunk is encoded to UTF-8 on its own, so a chunk
  // must not end between the two. A first half at the end waits for the rest.
  function take(): string {
    const splitsPair = /[\uD800-\uDBFF]$/.test(text);
    const out = splitsPair ? text.slice(0, -1) : text;
    text = splitsPair ? text.slice(-1) : '';
    return out;
  }

  // Nested results are walked with a stack, not with recursion, so one buffer
  // serves all levels.
  const open: Iterator<unknown>[] = [result[Symbol.iterator]()];
  try {
    while (open.length > 0) {
      const next = open[open.length - 1].next();
      if (next.done) {
        open.pop();
        continue;
      }

      let part = next.value;
      if (isThenable(part)) {
        const pending = Promise.resolve(part);
        // The reader may be slow to come back after the yield below. Without a
        // handler, a rejection in that time would end the Node process. The
        // `await` still throws it.
        pending.catch(() => {});
        const ready = take();
        if (ready) yield ready;
        part = await pending;
      }

      if (typeof part === 'string') {
        text += part;
        if (text.length >= BATCH_CHARS) yield take();
      } else if (isIterable(part)) {
        open.push(part[Symbol.iterator]());
      }
    }
  } catch (err) {
    // Send what was rendered before the error, as an unbatched stream would.
    if (text) yield text;
    throw err;
  } finally {
    // The reader stopped early, or a part threw: close the renderer's
    // generators, innermost first.
    while (open.length > 0) open.pop()!.return?.();
  }
  if (text) yield text;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as PromiseLike<unknown> | null | undefined)?.then === 'function';
}

function isIterable(value: unknown): value is Iterable<unknown> {
  return typeof (value as Iterable<unknown> | null | undefined)?.[Symbol.iterator] === 'function';
}

/**
 * Converts an AsyncIterable<string> into a Node.js Readable stream.
 *
 * Respects backpressure: pauses iteration when the consumer signals it
 * can't accept more data (highWaterMark reached), and resumes when drained.
 *
 * @param iterable - Async iterable of HTML string chunks.
 * @returns A Node.js Readable that yields the same chunks.
 */
export function iterableToReadable(iterable: AsyncIterable<string>): Readable {
  const iterator = iterable[Symbol.asyncIterator]();
  return new Readable({
    encoding: 'utf-8',
    async read() {
      try {
        const { value, done } = await iterator.next();
        if (done) {
          this.push(null);
        } else {
          this.push(value);
        }
      } catch (err) {
        this.destroy(err as Error);
      }
    },
  });
}

/**
 * Joins `head`, the render and `foot` into one web stream, the response body
 * of a page.
 *
 * The server reads the next part only when the client has taken the last one,
 * and calls `cancel()` when the client leaves. That closes the renderer, so its
 * `finally` blocks run.
 */
export function pageStream(
  head: string,
  render: AsyncIterable<string>,
  foot: string,
  onError: (error: unknown) => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let iterator: AsyncIterator<string> | undefined;
  let sentHead = false;
  let canceled = false;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (!sentHead) {
          sentHead = true;
          controller.enqueue(encoder.encode(head));
          return;
        }
        try {
          if (!iterator) {
            // A render mostly runs without a pause, so Node would send the head
            // only when the render is over. Let it send the head first.
            if (typeof setImmediate === 'function') await new Promise((r) => setImmediate(r));
            if (canceled) return;
            iterator = render[Symbol.asyncIterator]();
          }
          for (;;) {
            const { value, done } = await iterator.next();
            // The client left during the wait, and the stream is closed already.
            if (canceled) return;
            if (done) break;
            // An empty chunk would not ask for the next one.
            if (value) {
              controller.enqueue(encoder.encode(value));
              return;
            }
          }
          controller.enqueue(encoder.encode(foot));
        } catch (error) {
          onError(error);
          if (canceled) return;
        }
        controller.close();
      },
      async cancel() {
        canceled = true;
        await iterator?.return?.();
      },
    },
    { highWaterMark: 0 },
  );
}

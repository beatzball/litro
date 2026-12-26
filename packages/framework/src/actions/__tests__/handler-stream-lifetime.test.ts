/**
 * A streaming action lives as long as its client, and runs at its client's
 * pace. Tested on a real Node server, and through h3's web handler, which is
 * how the edge presets run it.
 */
import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, createRouter, toNodeListener, toWebHandler } from 'nitro/h3';
import { createActionHandler } from '../handler.js';
import { hashActionId } from '../hash.js';
import { createStreamDecoder, serializeValue } from '../serialize.js';

/** What the running action did. New for each test, and each action keeps the
 *  one it started with, so a generator left over from another test cannot
 *  write to it. */
let log: { yielded: number; finished: boolean; started: boolean };
let releaseSlowStart: () => void;

const BIG = 'x'.repeat(256 * 1024);
const BIG_COUNT = 200;

const actions = {
  /** Never ends on its own. */
  async *ticks() {
    const mine = log;
    mine.started = true;
    try {
      for (let i = 0; ; i++) {
        mine.yielded++;
        yield i;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    } finally {
      mine.finished = true;
    }
  },
  /** 50 MB, as fast as it is asked for. */
  async *big() {
    const mine = log;
    try {
      for (let i = 0; i < BIG_COUNT; i++) {
        mine.yielded++;
        yield { i, data: BIG };
      }
    } finally {
      mine.finished = true;
    }
  },
  async slowStart() {
    await new Promise<void>((resolve) => (releaseSlowStart = resolve));
    return actions.ticks();
  },
  /** seroval cannot serialize a function in JSON mode. */
  async *unserializable() {
    const mine = log;
    try {
      yield 'ok';
      yield () => {};
      yield 'never';
    } finally {
      mine.finished = true;
    }
  },
  async *failingCleanup() {
    const mine = log;
    try {
      for (;;) {
        yield 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    } finally {
      mine.finished = true;
      throw new Error('cleanup failed');
    }
  },
};

const app = createApp().use(
  createRouter().post(
    '/__litro/action/:id',
    createActionHandler([{ relPath: 'actions/life.server', module: actions }]),
  ),
);
const pathOf = (name: keyof typeof actions) =>
  `/__litro/action/${hashActionId('actions/life.server', name)}`;
const headers = { 'content-type': 'application/json', 'x-litro-action': '1' };
const body = serializeValue([]);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  log = { yielded: 0, finished: false, started: false };
});
afterEach(() => {
  vi.restoreAllMocks();
});

function decode(text: string) {
  const line = createStreamDecoder();
  return text
    .split('\n')
    .filter(Boolean)
    .map((l) => line(l));
}

describe('streaming actions on a Node server', () => {
  let server: Server;

  beforeEach(async () => {
    server = createServer(toNodeListener(app));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  function send(name: keyof typeof actions) {
    const { port } = server.address() as AddressInfo;
    const req = request({ host: '127.0.0.1', port, path: pathOf(name), method: 'POST', headers });
    req.on('error', () => {}); // a test that hangs up gets ECONNRESET
    req.end(body);
    const response = new Promise<IncomingMessage>((resolve) => req.on('response', resolve));
    return { req, response };
  }

  it('stops the action when the client disconnects, and runs its finally', async () => {
    const { req, response } = send('ticks');
    const res = await response;
    res.on('error', () => {});
    await new Promise((resolve) => res.once('data', resolve));
    req.destroy();

    await vi.waitFor(() => expect(log.finished).toBe(true));
    const { yielded } = log;
    await pause(50);
    expect(log.yielded).toBe(yielded);
  });

  it('never starts the stream when the client left before the first value', async () => {
    const { req } = send('slowStart');
    await vi.waitFor(() => expect(releaseSlowStart).toBeTypeOf('function'));
    req.destroy();
    await pause(50);
    releaseSlowStart();
    await pause(50);

    expect(log.started).toBe(false);
  });

  it('waits for a client that stops reading, then sends it everything', async () => {
    const { response } = send('big');
    const res = await response;
    res.pause();
    await pause(300);
    // What fits in the socket buffers, and no more. Unchecked, it is all 200.
    expect(log.yielded).toBeLessThan(BIG_COUNT / 4);

    let text = '';
    res.setEncoding('utf8');
    for await (const chunk of res) text += chunk;
    const items = decode(text);
    expect(items).toHaveLength(BIG_COUNT + 1);
    expect(items.at(-1)).toEqual({ kind: 'done' });
    expect(items[BIG_COUNT - 1]).toMatchObject({ value: { i: BIG_COUNT - 1 } });
    expect(log.finished).toBe(true);
  });

  it('stops an action whose client disconnects while it is not reading', async () => {
    const { req, response } = send('big');
    const res = await response;
    res.on('error', () => {});
    res.pause();
    await pause(100);
    req.destroy();

    await vi.waitFor(() => expect(log.finished).toBe(true));
    expect(log.yielded).toBeLessThan(BIG_COUNT / 4);
  });

  it('closes the action when a value cannot be serialized', async () => {
    const res = await send('unserializable').response;
    let text = '';
    for await (const chunk of res) text += chunk;

    expect(decode(text).map((item) => item.kind)).toEqual(['value', 'error']);
    await vi.waitFor(() => expect(log.finished).toBe(true));
  });

  it('logs an error from the cleanup, and does not crash', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { req, response } = send('failingCleanup');
    (await response).on('error', () => {}).resume();
    req.destroy();

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('streaming action'),
        expect.objectContaining({ message: 'cleanup failed' }),
      ),
    );
  });
});

describe('streaming actions on a web runtime (no Node response)', () => {
  const handle = toWebHandler(app);
  const send = (name: keyof typeof actions) =>
    handle(new Request(`http://localhost${pathOf(name)}`, { method: 'POST', headers, body }));

  it('streams every value', async () => {
    const res = await send('big');
    const items = decode(await res.text());

    expect(items).toHaveLength(BIG_COUNT + 1);
    expect(items.at(-1)).toEqual({ kind: 'done' });
  });

  it('waits for the reader, and stops the action when the reader cancels', async () => {
    const reader = (await send('big')).body!.getReader();
    await reader.read();
    await pause(50);
    expect(log.yielded).toBeLessThan(5);

    await reader.cancel();
    expect(log.finished).toBe(true);
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { fileSessionStore, validateSessionId } from './file.js';
import type { SessionEventKind } from './types.js';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'litro-agent-store-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}

describe('fileSessionStore', () => {
  it('assigns monotonic seq starting at 1 and persists to <id>.jsonl', async () => {
    const store = fileSessionStore({ dir });
    const a = await store.append('s1', { ts: 1, kind: 'message', payload: { role: 'user', text: 'hi' } });
    const b = await store.append('s1', { ts: 2, kind: 'turn-end', payload: null });
    expect([a.seq, b.seq]).toEqual([1, 2]);
    const raw = await readFile(join(dir, 's1.jsonl'), 'utf-8');
    expect(raw.trim().split('\n')).toHaveLength(2);
  });

  it('read streams from fromSeq inclusive and preserves order', async () => {
    const store = fileSessionStore({ dir });
    for (let i = 0; i < 5; i++) await store.append('s1', { ts: i, kind: 'text-delta', payload: String(i) });
    const events = await collect(store.read('s1', 3));
    expect(events.map((e) => e.seq)).toEqual([3, 4, 5]);
  });

  it('seq survives process restart (re-derived from the file)', async () => {
    const first = fileSessionStore({ dir });
    await first.append('s1', { ts: 1, kind: 'message', payload: 'a' });
    const second = fileSessionStore({ dir });   // fresh instance = fresh process
    const ev = await second.append('s1', { ts: 2, kind: 'message', payload: 'b' });
    expect(ev.seq).toBe(2);
  });

  it('serializes concurrent appends (no interleaved lines, strictly increasing seq)', async () => {
    const store = fileSessionStore({ dir });
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.append('s1', { ts: i, kind: 'text-delta', payload: i })));
    const events = await collect(store.read('s1'));
    expect(events.map((e) => e.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  // Issue #118 regression. `ensureDir()` caches its resolved mkdir promise,
  // so a store that has written once never calls mkdir again. When the
  // directory then disappeared (a `rm -rf`, a log rotation, a tmpfs reaper)
  // every later append failed ENOENT for the life of the process -- the
  // agent endpoint 500s on every turn until the server restarts.
  it('recovers when the session directory is deleted under a live store', async () => {
    const store = fileSessionStore({ dir });
    await store.append('s1', { ts: 1, kind: 'message', payload: 'a' });

    // The directory (and the log in it) vanishes underneath the store.
    await rm(dir, { recursive: true, force: true });

    // The next append must recreate the directory rather than fail forever.
    const ev = await store.append('s1', { ts: 2, kind: 'message', payload: 'b' });
    expect(ev.seq).toBe(2);
    const events = await collect(store.read('s1'));
    expect(events.map((e) => e.payload)).toEqual(['b']);

    // And the store keeps working afterwards -- one recovery, not a one-off.
    const ev2 = await store.append('s1', { ts: 3, kind: 'message', payload: 'c' });
    expect(ev2.seq).toBe(3);
  });

  it('tolerates malformed lines and reads an absent session as empty', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'bad.jsonl'), '{"seq":1,"ts":1,"kind":"message","payload":"ok"}\nnot-json\n{"seq":3,"ts":3,"kind":"turn-end","payload":null}\n');
    const store = fileSessionStore({ dir });
    const events = await collect(store.read('bad'));
    expect(events.map((e) => e.seq)).toEqual([1, 3]);
    expect(await collect(store.read('missing'))).toEqual([]);
  });
});

// Issue #118: two servers sharing one project directory (the e2e suite runs
// exactly that -- see e2e/playground/agent-resume.spec.ts) need separate
// session state, or one wiping its logs destroys the other's.
describe('fileSessionStore default directory', () => {
  const saved = process.env.LITRO_AGENT_SESSIONS_DIR;
  afterEach(() => {
    if (saved === undefined) delete process.env.LITRO_AGENT_SESSIONS_DIR;
    else process.env.LITRO_AGENT_SESSIONS_DIR = saved;
  });

  it('honors LITRO_AGENT_SESSIONS_DIR when no explicit dir is given', async () => {
    process.env.LITRO_AGENT_SESSIONS_DIR = dir;
    const store = fileSessionStore();
    await store.append('s1', { ts: 1, kind: 'message', payload: 'a' });
    const raw = await readFile(join(dir, 's1.jsonl'), 'utf-8');
    expect(raw).toContain('"payload":"a"');
  });

  it('an explicit dir still wins over the env var', async () => {
    process.env.LITRO_AGENT_SESSIONS_DIR = join(dir, 'from-env');
    const explicit = join(dir, 'explicit');
    const store = fileSessionStore({ dir: explicit });
    await store.append('s1', { ts: 1, kind: 'message', payload: 'a' });
    const raw = await readFile(join(explicit, 's1.jsonl'), 'utf-8');
    expect(raw).toContain('"payload":"a"');
  });
});

describe('validateSessionId', () => {
  it('accepts [A-Za-z0-9_-]{1,64} and rejects traversal/oversize', () => {
    expect(() => validateSessionId('abc_DEF-123')).not.toThrow();
    for (const bad of ['../etc', 'a/b', '', 'x'.repeat(65), 'a.b']) {
      expect(() => validateSessionId(bad)).toThrow(/session id/i);
    }
  });
});

describe('fileSessionStore -- read by kind', () => {
  it('yields only the kinds asked for, in order, and honors fromSeq', async () => {
    const store = fileSessionStore({ dir });
    await store.append('s1', { ts: 1, kind: 'message', payload: 'a' });
    await store.append('s1', { ts: 2, kind: 'text-delta', payload: { text: '"kind":"message"' } });
    await store.append('s1', { ts: 3, kind: 'error', payload: null });
    await store.append('s1', { ts: 4, kind: 'message', payload: 'b' });

    const seqs = async (from: number, kinds: SessionEventKind[]) =>
      (await collect(store.read('s1', from, { kinds }))).map((e) => e.seq);
    expect(await seqs(0, ['message'])).toEqual([1, 4]);
    expect(await seqs(0, ['error', 'message'])).toEqual([1, 3, 4]);
    expect(await seqs(2, ['message'])).toEqual([4]);
    expect(await seqs(0, [])).toEqual([]);
    expect(await collect(store.read('s1'))).toHaveLength(4);
  });

  it('does not parse the lines it passes over', async () => {
    const store = fileSessionStore({ dir });
    for (let i = 0; i < 50; i++) await store.append('s1', { ts: i, kind: 'text-delta', payload: { text: 'x' } });
    await store.append('s1', { ts: 99, kind: 'message', payload: 'a' });

    const parse = vi.spyOn(JSON, 'parse');
    try {
      await collect(store.read('s1', 0, { kinds: ['message'] }));
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      parse.mockRestore();
    }
  });

  it('still finds events in a log whose lines another tool rewrote, and skips broken ones', async () => {
    const lines = [
      '{ "kind": "message", "payload": "spaced", "ts": 1, "seq": 1 }',
      '{"kind":"text-delta","seq":2,"ts":2,"payload":"reordered"}',
      '{"seq":3,"ts":1.5,"kind":"message","payload":"fractional ts"}',
      '{"seq":4,"ts":4,"kind":"message","payl',
      '{"seq":5,"ts":5,"kind":"message","payload":"last"}',
    ];
    await writeFile(join(dir, 's1.jsonl'), lines.join('\n') + '\n');

    const events = await collect(fileSessionStore({ dir }).read('s1', 0, { kinds: ['message'] }));
    expect(events.map((e) => e.payload)).toEqual(['spaced', 'fractional ts', 'last']);
  });
});

/**
 * The turn loop driven by the real Anthropic adapter against a local HTTP
 * server: how a turn ends for each `stop_reason`, and what the next request
 * then carries.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { runTurn, type TurnDeps } from './loop.js';
import { anthropic } from '../providers/anthropic.js';
import { fileSessionStore } from '../sessions/file.js';
import { resolveTelemetry } from '../telemetry/runtime.js';
import { recordingTracer } from '../telemetry/recording.js';
import { defineTool } from '../index.js';
import type { SessionEvent } from '../sessions/types.js';
import type { StandardSchemaV1 } from '@beatzball/litro/actions';

type Frame = Record<string, unknown> & { type: string };
type Block = Record<string, unknown> & { type: string };
interface Reply {
  frames: Frame[];
  /** Cut the socket after the frames instead of ending the body. */
  drop?: boolean;
}
interface WireRequest {
  max_tokens: number;
  messages: Array<{ role: string; content: unknown }>;
}

let dir: string;
let server: Server;
let baseURL: string;
let replies: Reply[];
let requests: WireRequest[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'litro-agent-anthropic-'));
  replies = [];
  requests = [];
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      requests.push(JSON.parse(raw) as WireRequest);
      const reply = replies.shift();
      if (!reply) return void res.writeHead(500).end('no reply scripted');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const body = reply.frames.map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join('');
      if (reply.drop) res.write(body, () => setTimeout(() => res.destroy(), 20));
      else res.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

const start: Frame = { type: 'message_start', message: { usage: { input_tokens: 10 } } };
const ended = (stop_reason: string, stop_details: unknown = null): Frame[] => [
  { type: 'message_delta', delta: { stop_reason, stop_details }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
];
const text = (index: number, value: string): Frame[] => [
  { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index, delta: { type: 'text_delta', text: value } },
  { type: 'content_block_stop', index },
];
const toolUse = (index: number, json = '{"text":"hi"}', id = 'toolu_1'): Frame[] => [
  { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name: 'echo', input: {} } },
  { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json } },
  { type: 'content_block_stop', index },
];
const thinking = (index: number, value: string, signature: string): Frame[] => [
  { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: value } },
  { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature } },
  { type: 'content_block_stop', index },
];

const anyInput: StandardSchemaV1<unknown, { text: string }> = {
  '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value: value as { text: string } }) },
};

function setup(extra: Partial<TurnDeps> = {}) {
  const ran: unknown[] = [];
  const emitted: SessionEvent[] = [];
  const store = fileSessionStore({ dir });
  const echo = defineTool({
    description: 'echo',
    input: anyInput,
    execute: async (input) => {
      ran.push(input);
      return { echoed: input };
    },
  });
  const model = anthropic({ model: 'claude-opus-5-6', apiKey: 'test-key', baseURL });
  const deps: TurnDeps = {
    agent: { name: 'a', config: { model, instructions: 'be terse' }, tools: new Map([['echo', echo]]) },
    store,
    sessionId: 's1',
    event: undefined,
    emit: (ev) => emitted.push(ev),
    ...extra,
  };
  const kinds = () => emitted.map((e) => e.kind);
  const error = () => emitted.find((e) => e.kind === 'error')?.payload;
  return { deps, ran, emitted, store, kinds, error };
}

describe('Anthropic stop reasons', () => {
  it('refusal after a complete tool block: the tool does not run, and the app gets code and category', async () => {
    replies = [
      {
        frames: [
          start,
          ...toolUse(0),
          ...ended('refusal', { type: 'refusal', category: 'cyber', explanation: 'Declined: cyber harm.' }),
        ],
      },
    ];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(t.kinds()).toEqual(['message', 'error', 'turn-end']);
    expect(t.error()).toEqual({ message: 'Declined: cyber harm.', code: 'refusal', category: 'cyber' });
  });

  it('refusal with no output and null details: still an error, with a message of its own', async () => {
    replies = [{ frames: [start, ...ended('refusal', { type: 'refusal', category: null, explanation: null })] }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.kinds()).toEqual(['message', 'error', 'turn-end']);
    expect(t.error()).toEqual({ message: expect.stringMatching(/declined/), code: 'refusal' });
  });

  it('a refused turn is not sent again, and the turns around it are', async () => {
    const answer = (value: string): Reply => ({ frames: [start, ...text(0, value), ...ended('end_turn')] });
    replies = [
      answer('first answer'),
      { frames: [start, ...text(0, 'partial'), ...ended('refusal')] },
      answer('third answer'),
    ];
    const t = setup();
    await runTurn(t.deps, 'first');
    await runTurn(t.deps, 'refused question');
    await runTurn(t.deps, 'third');

    expect(requests[2]!.messages).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'third' },
    ]);
  });

  it('max_tokens after text: keeps the text in the conversation and reports the cut-off', async () => {
    replies = [
      { frames: [start, ...text(0, 'half an ans'), ...ended('max_tokens')] },
      { frames: [start, ...text(0, 'wer'), ...ended('end_turn')] },
    ];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.kinds()).toEqual(['message', 'text-delta', 'message', 'error', 'turn-end']);
    expect(t.error()).toMatchObject({ code: 'max_tokens', message: expect.stringContaining('16000') });

    await runTurn(t.deps, 'go on');
    expect(requests[1]!.messages).toEqual([
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'half an ans' },
      { role: 'user', content: 'go on' },
    ]);
  });

  it('max_tokens while thinking: an error, and no empty assistant message in the log', async () => {
    replies = [{ frames: [start, ...thinking(0, 'hmm', 'sig'), ...ended('max_tokens')] }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.kinds()).toEqual(['message', 'error', 'turn-end']);
    expect(t.error()).toMatchObject({ code: 'max_tokens' });
  });

  it.each([
    ['complete', '{"text":"hi"}'],
    ['cut in the middle', '{"te'],
  ])('max_tokens with a tool block that is %s: does not run it, and names the cause', async (_name, json) => {
    replies = [{ frames: [start, ...toolUse(0, json), ...ended('max_tokens')] }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([]);
    expect(t.error()).toMatchObject({ code: 'max_tokens' });
  });

  it('model_context_window_exceeded is a cut-off with its own code', async () => {
    replies = [{ frames: [start, ...text(0, 'half'), ...ended('model_context_window_exceeded')] }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.error()).toMatchObject({ code: 'context_window' });
  });

  it('a connection that drops mid-answer ends the turn with an error instead of throwing', async () => {
    replies = [{ frames: [start, ...text(0, 'half'), ...toolUse(1)], drop: true }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([]);
    expect(t.kinds()).toEqual(['message', 'text-delta', 'message', 'error', 'turn-end']);
    expect(t.error()).toMatchObject({ code: 'incomplete' });
  });

  it.each(['pause_turn', 'schema_enforcement_failed', 'a_reason_from_the_future'])(
    '%s is reported, never taken for success',
    async (reason) => {
      replies = [{ frames: [start, ...text(0, 'x'), ...toolUse(1), ...ended(reason)] }];
      const t = setup();
      await runTurn(t.deps, 'question');

      expect(t.ran).toEqual([]);
      expect(t.kinds()).toEqual(['message', 'text-delta', 'error', 'turn-end']);
      expect(t.error()).toMatchObject({ code: 'unexpected_stop', message: expect.stringContaining(reason) });
    },
  );

  it('end_turn with a tool block does not run the tool and does not hide it', async () => {
    replies = [{ frames: [start, ...toolUse(0), ...ended('end_turn')] }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([]);
    expect(t.error()).toMatchObject({ code: 'unexpected_stop' });
  });

  it('one unreadable tool input stops every call of that answer', async () => {
    replies = [{ frames: [start, ...toolUse(0), ...toolUse(1, '{"te', 'toolu_2'), ...ended('tool_use')] }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([]);
    expect(t.error()).toMatchObject({ message: expect.stringMatching(/parse tool input/) });
  });

  it('an empty answer with end_turn is not replayed on the next turn', async () => {
    replies = [{ frames: [start, ...ended('end_turn')] }, { frames: [start, ...text(0, 'ok'), ...ended('end_turn')] }];
    const t = setup();
    await runTurn(t.deps, 'one');
    await runTurn(t.deps, 'two');

    expect(requests[1]!.messages).toEqual([
      { role: 'user', content: 'one' },
      { role: 'user', content: 'two' },
    ]);
  });
});

describe('Anthropic thinking blocks', () => {
  const toolRound: Frame[] = [
    start,
    ...thinking(0, '', 'sig-a'),
    { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'opaque' } },
    { type: 'content_block_stop', index: 1 },
    ...text(2, 'Checking.'),
    ...toolUse(3),
    ...ended('tool_use'),
  ];
  const wholeMessage: Block[] = [
    { type: 'thinking', thinking: '', signature: 'sig-a' },
    { type: 'redacted_thinking', data: 'opaque' },
    { type: 'text', text: 'Checking.' },
    { type: 'tool_use', id: 'toolu_1', name: 'echo', input: { text: 'hi' } },
  ];
  const final: Frame[] = [start, ...thinking(0, 'secret reasoning', 'sig-b'), ...text(1, 'Done.'), ...ended('end_turn')];

  it('go back with the tool result: every block, in order, unchanged', async () => {
    replies = [{ frames: toolRound }, { frames: final }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([{ text: 'hi' }]);
    expect(requests[1]!.messages).toEqual([
      { role: 'user', content: 'question' },
      { role: 'assistant', content: wholeMessage },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: JSON.stringify({ echoed: { text: 'hi' } }) },
        ],
      },
    ]);
  });

  it('never reach the session log, the wire or a trace', async () => {
    replies = [{ frames: toolRound }, { frames: final }];
    const tracer = recordingTracer();
    const t = setup({ telemetry: resolveTelemetry({ tracer, captureContent: true }) });
    await runTurn(t.deps, 'question');

    const log: SessionEvent[] = [];
    for await (const ev of t.store.read('s1')) log.push(ev);
    const seen = JSON.stringify([log, t.emitted, tracer.spans.map((s) => s.attributes)]);
    expect(tracer.byName('chat')).toHaveLength(2);
    expect(seen).toContain('Checking.');
    for (const hidden of ['sig-a', 'opaque', 'sig-b', 'secret reasoning']) expect(seen).not.toContain(hidden);
  });
});

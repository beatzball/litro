/**
 * The turn loop driven by the real OpenAI-compatible adapter against a local
 * HTTP server: how a turn ends for each `finish_reason`. The Anthropic
 * counterpart is `loop.anthropic.test.ts`.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { runTurn, type TurnDeps } from './loop.js';
import { openaiCompatible } from '../providers/openai-compatible.js';
import { fileSessionStore } from '../sessions/file.js';
import { GEN_AI, resolveTelemetry } from '../telemetry/runtime.js';
import { recordingTracer } from '../telemetry/recording.js';
import { defineTool } from '../index.js';
import type { SessionEvent } from '../sessions/types.js';
import type { StandardSchemaV1 } from '@beatzball/litro/actions';

type Frame = Record<string, unknown> | '[DONE]';
interface Reply {
  frames: Frame[];
  /** Cut the socket after the frames instead of ending the body. */
  drop?: boolean;
}

let dir: string;
let server: Server;
let baseURL: string;
let replies: Reply[];
let requests: Array<{ messages: Array<{ role: string; content: string }> }>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'litro-agent-openai-'));
  replies = [];
  requests = [];
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      requests.push(JSON.parse(raw));
      const reply = replies.shift();
      if (!reply) return void res.writeHead(500).end('no reply scripted');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const body = reply.frames.map((f) => `data: ${typeof f === 'string' ? f : JSON.stringify(f)}\n\n`).join('');
      if (reply.drop) res.write(body, () => setTimeout(() => res.destroy(), 20));
      else res.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

const text = (content: string): Frame => ({ choices: [{ delta: { content } }] });
const toolCall = (args = '{"text":"hi"}', index = 0): Frame => ({
  choices: [{ delta: { tool_calls: [{ index, id: `call_${index}`, function: { name: 'echo', arguments: args } }] } }],
});
const finish = (finish_reason: string): Frame[] => [{ choices: [{ delta: {}, finish_reason }] }, '[DONE]'];
const answer = (content: string): Reply => ({ frames: [text(content), ...finish('stop')] });

const anyInput: StandardSchemaV1<unknown, { text: string }> = {
  '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value: value as { text: string } }) },
};

function setup(extra: Partial<TurnDeps> = {}) {
  const ran: unknown[] = [];
  const emitted: SessionEvent[] = [];
  const echo = defineTool({
    description: 'echo',
    input: anyInput,
    execute: async (input) => {
      ran.push(input);
      return { echoed: input };
    },
  });
  const model = openaiCompatible({ model: 'test-model', apiKey: 'test-key', baseURL });
  const deps: TurnDeps = {
    agent: { name: 'a', config: { model, instructions: 'be terse' }, tools: new Map([['echo', echo]]) },
    store: fileSessionStore({ dir }),
    sessionId: 's1',
    event: undefined,
    emit: (ev) => emitted.push(ev),
    ...extra,
  };
  return {
    deps,
    ran,
    kinds: () => emitted.map((e) => e.kind),
    error: () => emitted.find((e) => e.kind === 'error')?.payload,
  };
}

describe('OpenAI-compatible finish reasons', () => {
  it.each([
    ['complete', '{"text":"hi"}'],
    ['cut in the middle', '{"te'],
  ])('length with a tool call that is %s: does not run it, and names the cause', async (_name, args) => {
    replies = [{ frames: [toolCall(args), ...finish('length')] }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(t.kinds()).toEqual(['message', 'error', 'turn-end']);
    expect(t.error()).toMatchObject({ code: 'max_tokens' });
  });

  it('length after text: keeps the text in the conversation and reports the cut-off', async () => {
    replies = [{ frames: [text('half an ans'), ...finish('length')] }, answer('wer')];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.kinds()).toEqual(['message', 'text-delta', 'message', 'error', 'turn-end']);
    expect(t.error()).toMatchObject({ code: 'max_tokens' });

    await runTurn(t.deps, 'go on');
    expect(requests[1]!.messages.slice(1)).toEqual([
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'half an ans' },
      { role: 'user', content: 'go on' },
    ]);
  });

  it('content_filter: does not run the tool, reports a refusal, and leaves the turn out of later requests', async () => {
    replies = [{ frames: [text('partial'), toolCall(), ...finish('content_filter')] }, answer('ok')];
    const t = setup();
    await runTurn(t.deps, 'filtered question');

    expect(t.ran).toEqual([]);
    expect(t.kinds()).toEqual(['message', 'text-delta', 'error', 'turn-end']);
    expect(t.error()).toEqual({ message: expect.any(String), code: 'refusal', category: 'content_filter' });

    await runTurn(t.deps, 'next');
    expect(requests[1]!.messages.slice(1)).toEqual([{ role: 'user', content: 'next' }]);
  });

  it.each(['function_call', 'abort', 'a_reason_from_the_future'])(
    '%s is reported, never taken for success',
    async (reason) => {
      replies = [{ frames: [text('x'), toolCall(), ...finish(reason)] }];
      const t = setup();
      await runTurn(t.deps, 'question');

      expect(t.ran).toEqual([]);
      expect(t.kinds()).toEqual(['message', 'text-delta', 'error', 'turn-end']);
      expect(t.error()).toMatchObject({ code: 'unexpected_stop', message: expect.stringContaining(reason) });
    },
  );

  it.each([
    ['drops', true],
    ['ends', false],
  ])('a body that %s with no finish reason and no [DONE] is a cut-off', async (_name, drop) => {
    replies = [{ frames: [text('half'), toolCall()], drop }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([]);
    expect(t.kinds()).toEqual(['message', 'text-delta', 'message', 'error', 'turn-end']);
    expect(t.error()).toMatchObject({ code: 'incomplete' });
  });

  it('one unreadable tool input stops every call of that answer', async () => {
    replies = [{ frames: [toolCall(), toolCall('{"te', 1), ...finish('tool_calls')] }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([]);
    expect(t.error()).toMatchObject({ message: expect.stringMatching(/parse arguments/) });
  });

  it('tool_calls with no tool call in the answer is reported', async () => {
    replies = [{ frames: [...finish('tool_calls')] }];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.error()).toMatchObject({ code: 'unexpected_stop' });
  });

  it('a cut-off call still reports its tokens, from a usage frame that follows the finish reason', async () => {
    const usage: Frame = { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } };
    replies = [{ frames: [text('half'), finish('length')[0]!, usage, '[DONE]'] }];
    const tracer = recordingTracer();
    const t = setup({ telemetry: resolveTelemetry({ tracer }) });
    await runTurn(t.deps, 'question');

    const chat = tracer.byName('chat')[0]!;
    expect(chat.attributes[GEN_AI.outputTokens]).toBe(3);
    expect(chat.error?.type).toBe('max_tokens');
  });

  // Some servers end a tool call with `stop`, and some send no reason at all
  // before `[DONE]`. Both say that the answer is complete.
  it.each([
    ['tool_calls', finish('tool_calls')],
    ['stop', finish('stop')],
    ['only [DONE]', ['[DONE]'] as Frame[]],
  ])('a finished answer still runs its tool: %s', async (_name, end) => {
    replies = [{ frames: [toolCall(), ...end] }, answer('done')];
    const t = setup();
    await runTurn(t.deps, 'question');

    expect(t.ran).toEqual([{ text: 'hi' }]);
    expect(t.kinds()).toEqual(['message', 'tool-call', 'tool-result', 'text-delta', 'message', 'turn-end']);
  });
});

/**
 * Anthropic provider adapter: fetch + manual SSE parsing over the Messages
 * API (`POST ${baseURL}/v1/messages`, `stream: true`). Mirrors the sibling
 * openai-compatible adapter's conventions (buffered line reader, single
 * `done` discipline, non-2xx -> one provider-error -> return) but the wire
 * format differs — Anthropic frames carry a leading `event: <type>` line
 * ahead of each `data: <json>` line, so both are tracked.
 *
 * Note: this reader (readLines) is a near-duplicate of the one in
 * openai-compatible.ts. Left un-shared for v0 per the task brief — flagged
 * here as a candidate consolidation (e.g. `src/providers/sse.ts`) once a
 * third SSE-based adapter shows up.
 */
import type {
  ChatMessage,
  Provider,
  ProviderErrorCode,
  ProviderEvent,
  ProviderRequest,
  ProviderUsage,
  ToolSpec,
} from './types.js';
import { AgentError } from '../errors.js';

// Current models think by default and thinking counts toward the limit, so a
// small default cuts answers off before their first word.
const DEFAULT_MAX_TOKENS = 16_000;

/** Options for the anthropic provider factory. */
export interface AnthropicOptions {
  model: string;
  /** Falls back to process.env.ANTHROPIC_API_KEY. Missing key throws
   *  AgentError lazily, on the first stream() iteration. */
  apiKey?: string;
  baseURL?: string;
  /** Output limit for each model call, thinking included. Default 16000. An
   *  answer that reaches it ends the turn with a `max_tokens` error. */
  maxTokens?: number;
  /** Prompt caching. Default true. Turn it off for an endpoint that rejects
   *  `cache_control`, or for an agent whose sessions are one short call each:
   *  a cache write costs more than plain input, and only a later read earns
   *  it back. */
  cache?: boolean;
}

/** One content block of the response, rebuilt from its stream frames. Blocks
 *  go back to the API as they came, so unknown fields are kept. */
interface WireBlock {
  type: string;
  text?: string;
  thinking?: string;
  signature?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

interface WireDelta {
  type: 'text_delta' | 'input_json_delta' | 'thinking_delta' | 'signature_delta' | string;
  text?: string;
  partial_json?: string;
  thinking?: string;
  signature?: string;
}

interface WireMessageDelta {
  stop_reason?: string | null;
  stop_details?: { category?: string | null; explanation?: string | null } | null;
}

interface WireUsage {
  /** Only the input after the last cache breakpoint. */
  input_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  output_tokens?: number;
}

interface WireFrame {
  type?: string;
  message?: { usage?: WireUsage };
  index?: number;
  content_block?: WireBlock;
  delta?: WireDelta | WireMessageDelta;
  usage?: WireUsage;
  error?: { type?: string; message?: string };
}

function toWireMessages(messages: ChatMessage[]): unknown[] {
  // The Messages API requires strict user/assistant alternation, and expects
  // all tool_result blocks belonging to one assistant turn to arrive in a
  // SINGLE immediately-following user message. A run of consecutive
  // `tool`-role ChatMessages (e.g. an assistant turn with multiple tool
  // calls) must therefore be merged into one wire user message, not emitted
  // as one user message per tool result — the latter produces consecutive
  // top-level user messages, which the API rejects.
  const out: unknown[] = [];
  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (m.role === 'tool') {
      const content: unknown[] = [];
      while (i < messages.length && messages[i].role === 'tool') {
        const tm = messages[i];
        content.push({ type: 'tool_result', tool_use_id: tm.toolCallId, content: tm.content });
        i++;
      }
      out.push({ role: 'user', content });
      continue;
    }
    out.push(toWireMessage(m));
    i++;
  }
  return out;
}

function toWireMessage(m: ChatMessage): unknown {
  // The API wants the assistant message of a tool loop back whole: every
  // thinking block, in its original order, unedited. Rebuilding it from text
  // and tool calls would lose the reasoning that led to the call.
  if (m.role === 'assistant' && m.providerContent) return { role: 'assistant', content: m.providerContent };
  if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
    const content: unknown[] = [];
    if (m.content) content.push({ type: 'text', text: m.content });
    for (const tc of m.toolCalls) {
      content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input });
    }
    return { role: 'assistant', content };
  }
  return { role: m.role, content: m.content };
}

const CACHE_CONTROL = { type: 'ephemeral' } as const;

/**
 * The cache breakpoints: two of the four a request may have.
 *
 * - The top-level field marks the last block, and moves forward as the
 *   conversation grows, so each call reads what the call before it wrote.
 * - The one on the system prompt covers tools and instructions, which every
 *   session of an agent shares. It also still matches when a round adds more
 *   blocks than the API looks back over (20).
 *
 * An empty system prompt cannot be marked, and stays a plain string.
 */
function cachedPrompt(system: string): Record<string, unknown> {
  return {
    cache_control: CACHE_CONTROL,
    system: system === '' ? system : [{ type: 'text', text: system, cache_control: CACHE_CONTROL }],
  };
}

/** The API reports cached input apart from `input_tokens`; the total is the
 *  sum. The cache counts are left out when there are none to report. */
function inputUsage(usage: WireUsage | undefined): ProviderUsage {
  if (usage?.input_tokens === undefined) return {};
  const read = usage.cache_read_input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  return {
    inputTokens: usage.input_tokens + read + write,
    ...(read > 0 && { cacheReadTokens: read }),
    ...(write > 0 && { cacheWriteTokens: write }),
  };
}

function toWireTool(t: ToolSpec): unknown {
  return { name: t.name, description: t.description, input_schema: t.parameters };
}

/** Buffers bytes across reads and yields complete lines (newline-delimited),
 *  including a trailing partial line once the stream ends. Same pattern as
 *  openai-compatible.ts's readLines. */
async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        yield buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
      }
      if (done) {
        const rest = buffer.replace(/\r$/, '');
        if (rest) yield rest;
        return;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Stream may already be closed or errored — nothing to cancel.
    }
    reader.releaseLock();
  }
}

/** Turns a finished response into the events that end the stream. Tool calls
 *  are released only here, once the stop reason says to run them: a refusal or
 *  a cut-off can arrive after a complete `tool_use` block. */
function* finish(
  stop: WireMessageDelta | undefined,
  blocks: WireBlock[],
  toolInputs: Map<WireBlock, string>,
  usage: ProviderUsage | undefined,
  maxTokens: number,
): Generator<ProviderEvent, void, undefined> {
  const fail = (code: ProviderErrorCode, message: string, category?: string | null): ProviderEvent => ({
    type: 'provider-error',
    message,
    code,
    ...(category && { category }),
    ...(usage && { usage }),
  });
  const reason = stop?.stop_reason;

  switch (reason) {
    case 'tool_use': {
      const calls: ProviderEvent[] = [];
      for (const [block, json] of toolInputs) {
        try {
          block.input = JSON.parse(json || '{}');
        } catch (err) {
          yield {
            type: 'provider-error',
            message: `anthropic provider: failed to parse tool input for "${block.name}": ${
              err instanceof Error ? err.message : String(err)
            }`,
            ...(usage && { usage }),
          };
          return;
        }
        calls.push({ type: 'tool-call', id: block.id ?? '', name: block.name ?? '', input: block.input });
      }
      if (calls.length === 0) break;
      yield* calls;
      yield { type: 'done', ...(usage && { usage }), providerContent: blocks };
      return;
    }
    case 'end_turn':
    case 'stop_sequence':
      // A tool call with one of these is not a call to run, and dropping it
      // without a word would hide that.
      if (toolInputs.size > 0) break;
      yield usage ? { type: 'done', usage } : { type: 'done' };
      return;
    case 'refusal': {
      const { category, explanation } = stop?.stop_details ?? {};
      yield fail('refusal', explanation || 'The model declined to answer this request.', category);
      return;
    }
    case 'max_tokens':
      yield fail('max_tokens', `The answer was cut off: it reached the limit of ${maxTokens} output tokens.`);
      return;
    case 'model_context_window_exceeded':
      yield fail('context_window', "The answer was cut off: the conversation fills the model's context window.");
      return;
    case undefined:
    case null:
      yield fail('incomplete', 'The answer was cut off: the reply ended before the model finished.');
      return;
    default:
      break;
  }
  yield fail('unexpected_stop', `The model stopped in a way this app does not handle (${reason}).`);
}

/** Creates a `Provider` that speaks the Anthropic Messages API streaming
 *  wire format over `${baseURL}/v1/messages`. */
export function anthropic(opts: AnthropicOptions): Provider {
  return {
    info: { system: 'anthropic', model: opts.model },
    async *stream(req: ProviderRequest): AsyncGenerator<ProviderEvent, void, undefined> {
      const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
      if (!apiKey) {
        throw new AgentError('anthropic provider: missing API key (set apiKey or ANTHROPIC_API_KEY)');
      }

      const baseURL = opts.baseURL ?? 'https://api.anthropic.com';
      const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;

      const res = await fetch(`${baseURL}/v1/messages`, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: opts.model,
          max_tokens: maxTokens,
          stream: true,
          ...(opts.cache === false ? { system: req.system } : cachedPrompt(req.system)),
          messages: toWireMessages(req.messages),
          tools: req.tools.map(toWireTool),
        }),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        yield {
          type: 'provider-error',
          message: `anthropic provider request failed with status ${res.status}: ${text.slice(0, 500)}`,
          status: res.status,
        };
        return;
      }

      if (!res.body) {
        yield { type: 'provider-error', message: 'anthropic provider response had no body' };
        return;
      }

      let input: ProviderUsage = {};
      let outputTokens: number | undefined;
      const usage = (): ProviderUsage | undefined =>
        input.inputTokens !== undefined || outputTokens !== undefined ? { ...input, outputTokens } : undefined;
      // Keyed by the frame's content-block `index`. Anthropic content blocks
      // don't interleave today, but keying defensively (matching the
      // sibling openai-compatible adapter's pattern) avoids silent
      // corruption if that ever changes.
      const blocks = new Map<number, WireBlock>();
      const toolInputs = new Map<WireBlock, string>();
      let stop: WireMessageDelta | undefined;
      let currentEvent = '';

      try {
        read: for await (const line of readLines(res.body)) {
          if (line.startsWith('event: ')) {
            currentEvent = line.slice('event: '.length).trim();
            continue;
          }
          if (!line.startsWith('data: ')) continue;

          const payload = line.slice('data: '.length);
          let frame: WireFrame;
          try {
            frame = JSON.parse(payload) as WireFrame;
          } catch {
            continue;
          }

          const eventType = currentEvent || frame.type;

          switch (eventType) {
            case 'message_start': {
              input = inputUsage(frame.message?.usage);
              break;
            }
            case 'content_block_start': {
              if (!frame.content_block) break;
              const block = { ...frame.content_block };
              blocks.set(frame.index ?? 0, block);
              if (block.type === 'tool_use') toolInputs.set(block, '');
              break;
            }
            case 'content_block_delta': {
              const delta = frame.delta as WireDelta | undefined;
              if (delta?.type === 'text_delta' && delta.text) yield { type: 'text-delta', text: delta.text };
              const block = blocks.get(frame.index ?? 0);
              if (!delta || !block) break;
              if (delta.type === 'text_delta') {
                block.text = (block.text ?? '') + (delta.text ?? '');
              } else if (delta.type === 'input_json_delta') {
                toolInputs.set(block, (toolInputs.get(block) ?? '') + (delta.partial_json ?? ''));
              } else if (delta.type === 'thinking_delta') {
                block.thinking = (block.thinking ?? '') + (delta.thinking ?? '');
              } else if (delta.type === 'signature_delta') {
                block.signature = delta.signature;
              }
              break;
            }
            case 'message_delta': {
              outputTokens = frame.usage?.output_tokens ?? outputTokens;
              stop = frame.delta as WireMessageDelta | undefined;
              break;
            }
            case 'message_stop':
              break read;
            case 'error': {
              yield {
                type: 'provider-error',
                message: `anthropic provider error: ${frame.error?.message ?? 'unknown error'}`,
              };
              return;
            }
            default:
              break;
          }
        }
      } catch {
        // The connection dropped in the middle of the body. `finish` reports it,
        // unless the stop reason had already arrived.
      }

      // A body that ended early shows up here as a missing stop reason.
      yield* finish(stop, [...blocks.values()], toolInputs, usage(), maxTokens);
    },
  };
}

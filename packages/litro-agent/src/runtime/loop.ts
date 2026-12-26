/**
 * The turn loop — the agent runtime's core. Consumes a user message, drives
 * the provider (and any tools it calls) to completion, and persists every
 * step as a `SessionEvent` before it is ever handed to the caller's `emit`
 * callback.
 *
 * Ordering rule (the keystone, see design doc 5.5): every event is appended
 * to the store *before* it is emitted to the wire. `appendEmit()` below is
 * the ONLY path that produces a `SessionEvent` in this module, specifically
 * to keep that invariant in one place: append, await it, THEN emit the
 * event the store handed back (which carries the assigned `seq`).
 */
import type { H3Event } from 'nitro/h3';
import type { AgentConfig, ToolConfig, ToolDefinition } from '../index.js';
import { TOOL_CONFIG } from '../index.js';
import { toolInputJSONSchema } from './json-schema.js';
import { errorMessage, errorType, runTool } from './tool-call.js';
import type { ChatMessage, ProviderErrorCode, ProviderEvent, ProviderRequest, ToolCallPart, ToolSpec } from '../providers/types.js';
import type { SessionEvent, SessionEventKind, SessionStore } from '../sessions/types.js';
import type { AgentSpan } from '../telemetry/types.js';
import { NOOP_TELEMETRY, type Telemetry, type Usage } from '../telemetry/runtime.js';

export interface TurnDeps {
  agent: { name: string; config: AgentConfig; tools: Map<string, ToolDefinition> };
  store: SessionStore;
  sessionId: string;
  event: H3Event | undefined;
  /** Wire callback -- called AFTER the corresponding append() resolves. */
  emit: (ev: SessionEvent) => void;
  /** Runaway guard: max number of PROVIDER CALLS in a single turn. Default 8. */
  maxToolRounds?: number;
  /** Span emitter. Omitted (or unconfigured) means the shared no-op — the
   *  loop's behavior is identical either way; telemetry never changes what
   *  is appended to the store or written to the wire. */
  telemetry?: Telemetry;
}

const DEFAULT_MAX_TOOL_ROUNDS = 8;

/** Appends `{ kind, payload }` to the store, then emits the event the store
 *  returned (carrying its assigned `seq`). Every session event in this
 *  module goes through here so append-before-emit is structurally
 *  impossible to get wrong. */
async function appendEmit(deps: TurnDeps, kind: SessionEventKind, payload: unknown): Promise<SessionEvent> {
  const ev = await deps.store.append(deps.sessionId, { ts: Date.now(), kind, payload });
  deps.emit(ev);
  return ev;
}

/** Builds the provider-facing tool list. Each tool's `parameters` is the
 *  JSON Schema its Standard Schema vendor produces, or a permissive `{ type:
 *  'object' }` when the vendor cannot produce one (see `toolInputJSONSchema`). */
function buildToolSpecs(tools: Map<string, ToolDefinition>): ToolSpec[] {
  const specs: ToolSpec[] = [];
  for (const [name, def] of tools) {
    const cfg = def[TOOL_CONFIG] as ToolConfig<unknown>;
    specs.push({ name, description: cfg.description, parameters: toolInputJSONSchema(cfg.input) });
  }
  return specs;
}

/** Conversation memory is message-level only in v0: replays every `message`
 *  session event (user + assistant text) from prior turns AND the current
 *  turn's just-appended user message. Tool-call/tool-result/ui events from
 *  PAST turns are intentionally NOT replayed -- the model only ever sees
 *  the accumulated final text of past turns, never their tool exchanges.
 *
 *  Two things in the log are left out on purpose:
 *  - An assistant message with no text (a model may end its turn with nothing
 *    to say). There is nothing in it to replay, and an API may reject it.
 *  - A turn the model refused, user message included. Anthropic documents that
 *    later requests keep getting refused while the declined turn stays in the
 *    history. */
async function replayMessages(store: SessionStore, sessionId: string): Promise<ChatMessage[]> {
  const out: ChatMessage[] = [];
  let turnStart = 0;
  for await (const ev of store.read(sessionId, 0, { kinds: ['message', 'error'] })) {
    // A custom store may ignore `kinds` and yield everything.
    if (ev.kind === 'error' && (ev.payload as { code?: ProviderErrorCode } | null)?.code === 'refusal') {
      out.length = turnStart;
      continue;
    }
    if (ev.kind !== 'message') continue;
    const p = ev.payload as { role: 'user' | 'assistant'; text: string };
    if (p.role === 'user') turnStart = out.length;
    else if (p.text === '') continue;
    out.push({ role: p.role, content: p.text });
  }
  return out;
}

/** Runs one tool call to completion and records it: looks the tool up,
 *  validates input via its Standard Schema, executes it, persists the
 *  appropriate event(s), and returns the string to feed back to the provider
 *  as the `tool` message's `content`. The html half of a UIResult -- and any
 *  tool's raw internal error stack -- never reaches this return value.
 *
 *  The steps themselves live in `./tool-call.ts`, which the MCP server calls
 *  too. Everything that makes this the CHAT loop's version -- the store
 *  appends, their order, and the span -- stays here.
 *
 *  Emits one `execute_tool` span parented to the TURN span, not to the
 *  `chat` round that happened to dispatch the call: the tool run is a
 *  sibling of the model call, not a child of it. */
async function runToolCall(
  deps: TurnDeps,
  tel: Telemetry,
  turnSpan: AgentSpan,
  callEvent: SessionEvent,
  call: { id: string; name: string; input: unknown },
): Promise<string> {
  const toolDef = deps.agent.tools.get(call.name);
  const toolCfg = toolDef ? (toolDef[TOOL_CONFIG] as ToolConfig<unknown>) : undefined;

  const span = tel.startTool(turnSpan, {
    name: call.name,
    callId: call.id,
    description: toolCfg?.description,
    input: call.input,
  });

  /** Single exit for every failure path: persist the tool-result error
   *  event, close the span with its semconv `error.type`, and hand the
   *  model the same message. */
  const fail = async (type: string, message: string): Promise<string> => {
    const payload = { error: { message } };
    await appendEmit(deps, 'tool-result', payload);
    tel.endTool(span, { ui: false, result: payload, error: { type, message } });
    return JSON.stringify(payload);
  };

  try {
    const outcome = await runTool(
      toolCfg,
      call.name,
      call.input,
      { event: deps.event, session: { id: deps.sessionId, seq: callEvent.seq } },
      {
        // `withActiveSpan` makes the tool span ambient where the tracer can
        // do so, so any instrumentation inside execute() nests under it.
        around: (fn) => tel.withActiveSpan(span, fn),
        onProgress: async (value) => void (await appendEmit(deps, 'tool-progress', value)),
      },
    );

    if (outcome.kind === 'ui') {
      // The model must NEVER see `html` -- only `data` is fed back into the
      // conversation. The full UIResult (html included) goes to the wire via
      // the `ui` event, not into any ChatMessage.
      await appendEmit(deps, 'ui', outcome.result);
      tel.endTool(span, { ui: true, result: outcome.result });
      return JSON.stringify(outcome.data);
    }

    if (outcome.kind === 'value') {
      await appendEmit(deps, 'tool-result', outcome.value);
      tel.endTool(span, { ui: false, result: outcome.value });
      return JSON.stringify(outcome.value);
    }

    return await fail(outcome.type, outcome.message);
  } catch (err) {
    // A store append failing mid-tool would otherwise leave the span open.
    // Close it, then let the error propagate to the turn's own handler.
    tel.endTool(span, { ui: false, error: { type: errorType(err), message: errorMessage(err) } });
    throw err;
  }
}

/** Accumulates per-round token usage into the turn total. Absent counts
 *  stay absent — a provider that reports nothing produces no usage
 *  attributes rather than zeros. */
function addUsage(total: Usage, round: Usage): void {
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const) {
    const count = round[key];
    if (count !== undefined) total[key] = (total[key] ?? 0) + count;
  }
}

/** Errors that cut a good answer short, as opposed to discarding it. */
const TRUNCATED: ReadonlySet<ProviderErrorCode | undefined> = new Set<ProviderErrorCode>([
  'max_tokens',
  'context_window',
  'incomplete',
]);

/** The turn body. Returns the turn's terminal error (for the span), or
 *  undefined on a clean finish. Separated from `runTurn` purely so the
 *  `invoke_agent` span has exactly one place to close, whichever of the
 *  four exit paths the turn takes. */
async function runTurnBody(
  deps: TurnDeps,
  userText: string,
  tel: Telemetry,
  turnSpan: AgentSpan,
  usage: Usage,
  counters: { rounds: number },
): Promise<{ type: string; message: string } | undefined> {
  const maxToolRounds = deps.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  const cfg = deps.agent.config;
  const providerInfo = cfg.model.info;

  // 1. Log the user's turn first -- everything below can see it via replay.
  await appendEmit(deps, 'message', { role: 'user', text: userText });

  const toolSpecs = buildToolSpecs(deps.agent.tools);
  const baseMessages = await replayMessages(deps.store, deps.sessionId);

  // In-memory only: the assistant-with-toolCalls + tool-result messages
  // built up across this turn's rounds. Never persisted as `message`
  // events -- only the turn's final accumulated assistant text is (step 6).
  const turnMessages: ChatMessage[] = [];

  // Each round's non-empty narration text (e.g. text emitted before a tool
  // call), collected across every provider round in this turn so it isn't
  // dropped from the durable assistant `message` -- only the LAST round's
  // text would otherwise survive into future turns' reconstructed memory.
  const roundTexts: string[] = [];

  let round = 0;
  for (;;) {
    round += 1;
    if (round > maxToolRounds) {
      const message = 'tool round limit exceeded';
      await appendEmit(deps, 'error', { message });
      await appendEmit(deps, 'turn-end', null);
      return { type: 'tool_round_limit_exceeded', message };
    }
    counters.rounds = round;

    const req: ProviderRequest = {
      system: cfg.instructions,
      messages: [...baseMessages, ...turnMessages],
      tools: toolSpecs,
    };

    let accumulatedText = '';
    const toolCallParts: ToolCallPart[] = [];
    const toolResultMessages: ChatMessage[] = [];
    let providerError: Extract<ProviderEvent, { type: 'provider-error' }> | undefined;
    let providerContent: unknown[] | undefined;
    const roundUsage: Usage = {};

    // One `chat` span per provider call. Tool spans dispatched from inside
    // this stream are parented to `turnSpan`, not to this one.
    const chatSpan = tel.startChat(turnSpan, {
      provider: providerInfo?.system,
      model: providerInfo?.model,
      round,
      request: req,
    });

    try {
      for await (const ev of cfg.model.stream(req)) {
        if (ev.type === 'text-delta') {
          accumulatedText += ev.text;
          await appendEmit(deps, 'text-delta', { text: ev.text });
        } else if (ev.type === 'tool-call') {
          const call = { id: ev.id, name: ev.name, input: ev.input };
          const callEvent = await appendEmit(deps, 'tool-call', call);
          toolCallParts.push(call);
          const content = await runToolCall(deps, tel, turnSpan, callEvent, call);
          toolResultMessages.push({ role: 'tool', toolCallId: ev.id, content });
        } else if (ev.type === 'provider-error') {
          providerError = ev;
          if (ev.usage) Object.assign(roundUsage, ev.usage);
          break;
        } else if (ev.type === 'done') {
          // The provider's own token accounting, when it reports any. The
          // generator finishes right after this, ending the for-await
          // naturally -- `done` needs no control-flow handling.
          providerContent = ev.providerContent;
          if (ev.usage) {
            Object.assign(roundUsage, ev.usage);
          }
        }
      }
    } catch (err) {
      // A throwing provider generator (or a store append failing mid-round)
      // must not leave the chat span open.
      tel.endChat(chatSpan, {
        text: accumulatedText,
        toolCalls: toolCallParts.length,
        usage: roundUsage,
        error: { type: errorType(err), message: errorMessage(err) },
      });
      throw err;
    }

    addUsage(usage, roundUsage);
    tel.endChat(chatSpan, {
      text: accumulatedText,
      toolCalls: toolCallParts.length,
      usage: roundUsage,
      error: providerError ? { type: providerError.code ?? 'provider_error', message: providerError.message } : undefined,
    });

    if (accumulatedText.length > 0) roundTexts.push(accumulatedText);

    if (providerError) {
      const { message, status, code, category } = providerError;
      // The user has read a cut-off answer, so the conversation remembers it:
      // "go on" has to mean something on the next turn.
      if (TRUNCATED.has(code) && roundTexts.length > 0) {
        await appendEmit(deps, 'message', { role: 'assistant', text: roundTexts.join('\n\n') });
      }
      await appendEmit(deps, 'error', {
        message,
        status,
        ...(code !== undefined && { code }),
        ...(category !== undefined && { category }),
      });
      await appendEmit(deps, 'turn-end', null);
      return { type: code ?? 'provider_error', message };
    }

    if (toolCallParts.length === 0) {
      // Clean finish: no pending tool calls, stream ended -- persist the
      // final assistant message (narration from EVERY round this turn,
      // not just this last one) and close the turn.
      await appendEmit(deps, 'message', { role: 'assistant', text: roundTexts.join('\n\n') });
      await appendEmit(deps, 'turn-end', null);
      return undefined;
    }

    // Tool calls happened this round: extend the in-memory conversation
    // for the next provider call and loop.
    turnMessages.push({
      role: 'assistant',
      content: accumulatedText,
      toolCalls: toolCallParts,
      ...(providerContent && { providerContent }),
    });
    turnMessages.push(...toolResultMessages);
  }
}

export async function runTurn(deps: TurnDeps, userText: string): Promise<void> {
  const tel = deps.telemetry ?? NOOP_TELEMETRY;
  const providerInfo = deps.agent.config.model.info;
  const turnSpan = tel.startTurn({
    agentName: deps.agent.name,
    sessionId: deps.sessionId,
    provider: providerInfo?.system,
    model: providerInfo?.model,
  });

  const usage: Usage = {};
  const counters = { rounds: 0 };

  try {
    const error = await runTurnBody(deps, userText, tel, turnSpan, usage, counters);
    tel.endTurn(turnSpan, { rounds: counters.rounds, usage, error });
  } catch (err) {
    tel.endTurn(turnSpan, {
      rounds: counters.rounds,
      usage,
      error: { type: errorType(err), message: errorMessage(err) },
    });
    throw err;
  }
}

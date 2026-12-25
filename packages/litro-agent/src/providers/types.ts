export interface ToolCallPart {
  id: string;
  name: string;
  input: unknown;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCallPart[];
  toolCallId?: string;
  /** The `providerContent` of the `done` event that ended this assistant
   *  message. Opaque to everything but the provider that produced it, which
   *  sends it back unchanged instead of rebuilding it from `content` and
   *  `toolCalls`. Held in memory for the turn; never stored or traced. */
  providerContent?: unknown[];
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * Why an answer ended without being usable as it stands. Reaches the app as
 * `code` on the session's `error` event.
 *
 * - `refusal`: the model declined. Its output is discarded.
 * - `max_tokens`: cut off at the output limit.
 * - `context_window`: cut off because the conversation fills the model's context.
 * - `incomplete`: the stream ended before the provider said it was finished.
 * - `unexpected_stop`: a stop reason the adapter does not know how to handle.
 */
export type ProviderErrorCode = 'refusal' | 'max_tokens' | 'context_window' | 'incomplete' | 'unexpected_stop';

/** Token counts a provider reported for one call. */
export interface ProviderUsage {
  /** Every input token of the call, cached ones included. */
  inputTokens?: number;
  outputTokens?: number;
  /** The part of `inputTokens` that was read from the provider's prompt cache. */
  cacheReadTokens?: number;
  /** The part of `inputTokens` that was written to the provider's prompt cache. */
  cacheWriteTokens?: number;
}

export type ProviderEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; id: string; name: string; input: unknown }
  | {
      type: 'done';
      usage?: ProviderUsage;
      /** Set by a provider that needs its own message back verbatim on the
       *  next call of the same turn. See `ChatMessage.providerContent`. */
      providerContent?: unknown[];
    }
  | {
      type: 'provider-error';
      message: string;
      status?: number;
      code?: ProviderErrorCode;
      /** The provider's own category for a refusal, when it gives one. */
      category?: string;
      /** A refused or cut-off call is still billed. */
      usage?: ProviderUsage;
    };

export interface ProviderRequest {
  system: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
}

/** Static identity of a provider, used for telemetry attribution
 *  (`gen_ai.provider.name` / `gen_ai.request.model`). Optional so a
 *  hand-rolled `Provider` stays a one-method object. */
export interface ProviderInfo {
  /** Semconv `gen_ai.provider.name` value, e.g. 'openai', 'anthropic'. */
  system: string;
  /** Semconv `gen_ai.request.model` value. */
  model: string;
}

export interface Provider {
  /** Optional static identity; the turn loop reads it for span attributes
   *  and omits those attributes entirely when it is absent. */
  info?: ProviderInfo;
  stream(req: ProviderRequest): AsyncIterable<ProviderEvent>;
}

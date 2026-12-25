---
"@beatzball/litro-agent": minor
---

The Anthropic provider now reads why an answer stopped.

- A tool no longer runs from an answer that was refused or cut off. Tool calls start when the answer ends with a request to run them, not while it is still streaming.
- A refusal, a cut-off answer, a dropped connection or an unknown stop reason ends the turn with an `error` event that carries a `code`: `refusal`, `max_tokens`, `context_window`, `incomplete` or `unexpected_stop`. Before, most of these ended the turn as if it had succeeded.
- A refused turn is left out of later requests, and so is an assistant message with no text. Text that was cut off stays in the conversation.
- Claude's thinking blocks go back unchanged with the tool results of the same turn. They are never stored, streamed or traced.
- `maxTokens` defaults to 16000 instead of 4096, because current Claude models count thinking toward it.

`ProviderErrorCode` and `ProviderUsage` are new exported types. The new fields on `ProviderEvent` and `ChatMessage` are optional, so a custom provider needs no change.

---
"@beatzball/litro-agent": minor
---

The OpenAI-compatible provider now reads why an answer stopped, as the Anthropic provider does.

- A tool no longer runs from an answer that was cut off (`length`) or stopped by a content filter (`content_filter`).
- These answers, a dropped connection and an unknown finish reason end the turn with an `error` event that carries a `code`. Before, most of them ended the turn as if it had succeeded.
- A `[DONE]` with no finish reason, and a tool call that ends with `stop`, still count as complete, because some servers send them.

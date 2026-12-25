---
"@beatzball/litro-agent": minor
---

The Anthropic provider now uses prompt caching, so the instructions, tools and earlier messages that every call resends are billed at the cached rate when Claude has seen them recently. Set `cache: false` to turn it off, for example for an endpoint that rejects `cache_control`.

Token usage now has `cacheReadTokens` and `cacheWriteTokens`, and spans have `gen_ai.usage.cache_read.input_tokens` and `gen_ai.usage.cache_creation.input_tokens`. `inputTokens` counts the whole prompt, cached tokens included.

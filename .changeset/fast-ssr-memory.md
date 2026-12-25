---
"@beatzball/litro": patch
---

FAST pages no longer leak memory on the server. `@microsoft/fast-element` 2.x kept every server-rendered element in memory, so a long-running server grew by about 20 KB per request on a list page. The adapter now skips the subscriptions that held them. No app code has to change.

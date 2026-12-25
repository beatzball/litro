---
"@beatzball/litro-agent": patch
---

A turn in a long session starts faster. The runtime now reads only the messages of the session log, not every text delta and rendered card. In a 500-turn session the read is about 14 times faster with the SQLite store, where it blocks the server, and about 4 times faster with the file store.

`SessionStore.read` takes an optional third argument, `{ kinds }`. A custom store that ignores it keeps working, and stored sessions need no change.

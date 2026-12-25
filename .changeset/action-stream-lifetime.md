---
"@beatzball/litro": patch
---

A streaming Server Action now stops when its client leaves, and its `finally` blocks run. Before, the generator kept running on the server until it ended by itself. It also waits for a slow client now, where one stalled client could make the server hold the whole stream in memory.

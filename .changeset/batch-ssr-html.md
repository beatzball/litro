---
"@beatzball/litro": patch
---

Lit and FAST pages are sent in chunks of about 16 KB, in place of one socket write per template part. The HTML is the same, byte for byte, and streaming still works: everything rendered so far goes out before a render waits on a Promise. In a production test, a 30-story list page served several times more requests per second.

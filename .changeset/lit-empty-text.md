---
"@beatzball/litro": patch
---

A Lit text binding that is `''`, `null` or `undefined` on the server now shows a later value. Before, the value went into an HTML comment and stayed invisible, for example an error message that starts empty. Apps need no change, and `${this.message || nothing}` is no longer necessary.

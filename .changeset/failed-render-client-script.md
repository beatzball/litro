---
"@beatzball/litro": patch
---

A page whose server render fails halfway still loads its client script, so the browser can render it. Before, the response stopped at the error and the page stayed broken. Also, a FAST page that extends `LitroPage` now renders on the server when it has no `pageData` or its fetcher fails. Before, that always failed the render.

---
"@beatzball/litro": patch
---

Production pages now preload the scripts they need, with `<link rel="modulepreload">` right before the `app.js` script tag. The browser asks for all of them at once instead of finding them one after another. Existing apps get this with the update and a rebuild.

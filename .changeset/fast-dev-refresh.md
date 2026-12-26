---
"@beatzball/litro": patch
---

A page in `litro dev` now reloads after an edit, with every adapter. The page did not load Vite's dev client unless one of its modules brought it in, so FAST pages stayed old until a manual reload. The page also finds the dev server again after an edit has restarted it. A production page gets none of this.

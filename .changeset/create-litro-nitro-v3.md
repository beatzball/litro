---
"@beatzball/create-litro": minor
---

New apps use Nitro v3, Rolldown and Vite 8.4.6, and need Node.js 22.22.0 or newer.

- The fullstack app with the Elena adapter starts again. It built, but its server stopped at once, because Server Actions were not set up in it.
- `.wrangler/`, which a Cloudflare build writes, is in `.gitignore`.
- The Dockerfile of `--for-repo` uses Node 24.

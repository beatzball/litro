---
"@beatzball/litro": minor
---

Litro runs on Nitro v3 and h3 v2. **Every app has to change its `package.json`, `nitro.config.ts` and `server/` files.** Follow the upgrade guide: https://litro.dev/docs/upgrading-to-nitro-v3. The `litro` command stops with a list of files when an app still uses `nitropack`.

- Node.js 22.22.0 is the new minimum.
- `ssrPreset('vercel-edge')` is gone, because Nitro removed that target. Use `ssrPreset('vercel')`.
- The server itself is faster. A small page without data gets about a third more requests per second; a page that renders a lot or waits for an API is about the same. A build takes about a third of the time, and an install has less than half the packages.
- Server Actions work on Cloudflare Workers and Pages. Before, the server stopped while it loaded.
- OG images work in a server build. Before, every image was blank.
- FAST and Elena load their DOM shim before all other server code, also when the bundler moves imports.
- Vite 8.4.6 or newer is installed.
- A Server Action that server code calls gets the real `ctx.event`, also in `litro dev` and when an API route, a middleware or another action calls it. Its cookies and headers reach the browser.

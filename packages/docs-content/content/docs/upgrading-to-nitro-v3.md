---
title: Upgrading to Nitro v3
description: Step by step from Litro 0.19 to 0.20, which runs on Nitro v3. What to change in package.json, nitro.config.ts and server/, and what behaves differently.
date: 2026-12-25
---

# Upgrading to Nitro v3

Litro 0.20 runs on Nitro v3 and h3 v2. Your pages and components stay as they are. Your `package.json`, `nitro.config.ts` and the files in `server/` need edits.

If you run `litro dev`, `litro build` or `litro generate` on an app that still uses Nitro v2, the command stops and lists the files to change.

You need **Node.js 22.22.0 or newer**. Node 20 no longer works.

## 1. `package.json`

Remove `nitropack` and `h3`. Add `nitro` and `rolldown`. Update the Litro packages together:

```json
{
  "dependencies": {
    "@beatzball/litro": "^0.20.0",
    "@beatzball/litro-router": "^0.4.0",
    "nitro": "^3.0.26122300",
    "rolldown": "^1.6.0"
  }
}
```

If you use agents, update `@beatzball/litro-agent` at the same time. An older version does not run on Nitro v3.

## 2. Import paths

Change these in every file:

| Old | New |
|---|---|
| `import { defineNitroConfig } from 'nitropack/config'` | `import { defineConfig } from 'nitro'` |
| `import type { Nitro } from 'nitropack'` | `import type { Nitro } from 'nitro/types'` |
| `import { defineEventHandler } from 'h3'` | `import { defineEventHandler } from 'nitro/h3'` |

Import h3 functions from `nitro/h3`, not from `h3`. The two can be different versions, and an event from one does not work in the other.

Nitro no longer imports h3 functions for you. A file that calls `defineEventHandler` or `getQuery` without an import now fails, so add the import.

## 3. `nitro.config.ts`

| Old | New |
|---|---|
| `defineNitroConfig({ ... })` | `defineConfig({ ... })` |
| `srcDir: 'server'` | `serverDir: 'server'` |
| `publicAssets: [{ dir: '../dist/client', ... }]` | `publicAssets: [{ dir: 'dist/client', ... }]` |
| `publicAssets: [{ dir: '../public', ... }]` | `publicAssets: [{ dir: 'public', ... }]` |
| `externals: { inline: [...] }` | `noExternals: [...]` |
| `esbuild: { options: { tsconfigRaw: ... } }` | Delete it. `ssrPreset()` and `ssgPreset()` set up decorators. |
| nothing | `builder: 'rolldown'` |
| `handlers: [{ middleware: true, ... }]` | `handlers: [{ route: '/**', middleware: true, ... }]` |
| `method: 'post'` | `method: 'POST'` |

The last two only matter when you type-check the file.

The `publicAssets` folders now start at the folder of `nitro.config.ts`. They used to start at `server/`. With the old `../` the build finds no client files, and every script answers 404.

## 4. `server/middleware/vite-dev.ts`

Change the import of `defineEventHandler` and `fromNodeMiddleware` to `nitro/h3`. Then replace the line that stops the file in production:

```ts
// Old
if (!process.dev || !process.env.NITRO_DEV_WORKER_ID) return;

// New
if (!import.meta.dev) return;
```

The quickest way is to replace the whole file with the current version, which is on the [Upgrading](/docs/upgrading) page under "Live dev entry". That one also passes a type check.

Do the same wherever you read `process.dev`. With the old line, `litro dev` serves no client code.

## 5. Your own handlers

### Return the response

A handler has to return what it sends. `event.handled` is gone. This also applies to a [Server Action](/docs/server-actions) that answers a form:

```ts
// Old
async handler(input, { event }) {
  await sendRedirect(event, '/done', 303);
}

// New
import { redirect } from 'nitro/h3';

async handler(input) {
  return redirect('/done', 303);
}
```

### A string is plain text

Nitro v2 sent a returned string as HTML. Nitro v3 sends it as `text/plain`, so a browser shows the tags. Set the header:

```ts
setResponseHeader(event, 'content-type', 'text/html; charset=utf-8');
return '<p>Hello</p>';
```

The page route in `server/routes/[...].ts` returns a string for its 404 page. If yours does not set this header, add it there.

### Read the request from `event.req`

`event.req` is a standard web `Request`. `event.node` exists on a Node server only.

| Old | New |
|---|---|
| `event.node.req.headers.host` | `event.req.headers.get('host')` |
| `event.node.req.method` | `event.req.method` |
| `toWebRequest(event)` | `event.req` |

The h3 helpers, such as `getRequestHeader()`, `getQuery()` and `readBody()`, still work.

### Behind a proxy, ask for the public address

`getRequestURL(event)` used to read the `x-forwarded-proto` header by itself. It does not any more. Behind a proxy that handles HTTPS, it now answers `http://`. If you use it to decide on a secure cookie, or to compare an `Origin` header, ask for it:

```ts
const url = getRequestURL(event, { xForwardedProto: true });
```

Do this only when a proxy that you trust sets the header.

### Smaller changes

- Header values must be strings: `setResponseHeader(event, 'access-control-max-age', '600')`.
- When a handler returns a `Response` with a status of 400 or higher, h3 does not add the headers you set on the event. Put them on the `Response`.
- The JSON body of an error has a different shape. Check code that reads it.
- The content type of JSON is now `application/json;charset=UTF-8`.

## 6. Hosting

| Old | New |
|---|---|
| `ssrPreset('vercel-edge')` | Removed by Nitro. Use `ssrPreset('vercel')`. |
| `NITRO_PRESET=netlify-legacy` | Removed by Nitro. Use `netlify`. |
| `NITRO_PRESET=azure` | `azure-swa` |
| Netlify output in `.netlify/functions-internal/` | `.netlify/v1/functions/` |
| Vercel output in `functions/__fallback.func` | `functions/__server.func` |

A Cloudflare build writes a `.wrangler/` folder in your app. Add `.wrangler/` to `.gitignore`.

Server Actions now work on Cloudflare Workers and Pages. Before, the server stopped while it loaded.

Nitro keeps its work files in `node_modules/.nitro/`, not in `.nitro/`. You can delete the old `.nitro/` folder. A script that reads files from it needs the new path.

## 7. Check it

```bash
pnpm install
pnpm litro build
pnpm litro preview
```

Open a page, follow a link, and send a form if you have one. Then run `litro dev` and edit a page.

## Common messages

| Message | Cause |
|---|---|
| `this app still uses Nitro v2 ("nitropack")` | Steps 1 and 2 are not done in the files it lists. |
| `defineEventHandler is not defined` | The import is missing. See step 2. |
| Every `/_litro/` file answers 404 | `publicAssets` still has `../`. See step 3. |
| The browser shows HTML tags as text | A handler returns a string without a content type. See step 5. |
| `Nitro entry is missing!` | The hosting preset was removed. See step 6. |

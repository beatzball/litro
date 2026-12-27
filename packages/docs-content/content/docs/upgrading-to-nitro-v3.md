---
title: Upgrading to Nitro v3
description: Step by step from Litro 0.19 to 0.20, which runs on Nitro v3. What to change in package.json, nitro.config.ts and server/, and what behaves differently.
date: 2026-12-25
---

# Upgrading to Nitro v3

Litro 0.20 runs on Nitro v3 and h3 v2. Your pages and components stay as they are. Your `package.json`, `nitro.config.ts` and the files in `server/` need edits.

If you run `litro dev`, `litro build` or `litro generate` on an app that still uses Nitro v2, the command stops and lists the files to change.

You need **Node.js 22.22.0 or newer**. Node 20 no longer works.

### If you come from 0.18 or older

Read the notes for 0.19.0 on the [Upgrading](/docs/upgrading) page first. The [first load](/docs/core-concepts/client-router#the-first-load) now keeps the page that the server sent. A component that waits for the router to put in a fresh copy never starts, and the build does not show it. `static keepServerPage = false` on the page class brings the old way back.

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

`litro dev`, `litro build` and `litro generate` print a warning that names the files that still import from `h3`.

### Nothing is imported for you

Nitro v2 let a server file use h3 functions and Nitro's own helpers without an import. Nitro v3 does not. **The build still passes.** A plugin without its import stops the server when it starts, and a handler without one fails on the first request. So look for these names in `server/` and add the import:

| Name | Import |
|---|---|
| `defineEventHandler`, `getQuery`, `readBody` and other h3 functions | `from 'nitro/h3'` |
| `defineNitroPlugin` | `import { definePlugin } from 'nitro'`, and call `definePlugin` |
| `useRuntimeConfig` | `import { useRuntimeConfig } from 'nitro/runtime-config'` |
| `useStorage` | `import { useStorage } from 'nitro/storage'` |
| `$fetch` | Gone. Use `fetch`. |

```ts
// server/plugins/hello.ts
import { definePlugin } from 'nitro';

export default definePlugin((nitroApp) => {
  console.log('The server starts.');
});
```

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

Nitro v3 also serves the app's `public/` folder at `/` by itself, unless a `publicAssets` entry names that folder. If your app serves those files only from another URL, name the folder in `publicAssets` with that `baseURL`. Without the entry, the files are in the build and public at `/`.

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

The h3 helpers, such as `getRequestHeader()` and `getQuery()`, still work, with one difference: `getRequestHeader()` gives `undefined` for a header that the client sent with an empty value. If your code must tell an empty header from a missing one, use `event.req.headers.get(name)`. It gives `''` or `null`. `readBody()` changed: see the next part.

A test that calls a handler with a `Request` has no `event.node` either.

### Read the body once

A body can be read one time only. A second read throws "Body has already been read". Nitro v2 kept a copy. If two parts of your code need the body, read it once and pass the result on.

`readBody()` now parses the body as JSON or as a form, also when the content type is `text/plain`. Text that is not JSON gives a 400. Read text like this:

```ts
import { defineEventHandler } from 'nitro/h3';

export default defineEventHandler(async (event) => {
  const text = await event.req.text();
  return { text };
});
```

A middleware that reads the body must read a copy. Without `clone()`, your Server Actions and agents get no body and answer 400:

```ts
// server/middleware/log-body.ts
import { defineEventHandler } from 'nitro/h3';

export default defineEventHandler(async (event) => {
  if (event.req.method !== 'POST') return;
  const text = await event.req.clone().text();
  console.log('body has', text.length, 'characters');
});
```

### Throw errors that h3 knows

An error of your own with a `status` or `statusCode` is now a 500. Nitro v2 used that number. Only `createError()` and `HTTPError` keep their status, so convert yours:

```ts
import { createError, defineEventHandler } from 'nitro/h3';

class NotAllowed extends Error {
  status = 403;
}

export default defineEventHandler(() => {
  try {
    throw new NotAllowed('You cannot open this.');
  } catch (error) {
    if (error instanceof NotAllowed) {
      throw createError({ status: error.status, message: error.message });
    }
    throw error;
  }
});
```

The same goes for an error of an API that you call: a 404 from it no longer becomes your 404.

The JSON body of an error is different too. A client that read `statusCode` or `statusMessage` must read `status` and `message`.

An error that you throw in a Server Action is not affected.

In a class that extends `H3Error`, `statusCode` and `statusMessage` are read-only. Pass `status` and `statusText` to the constructor:

```ts
import { H3Error } from 'nitro/h3';

export class LoginNeeded extends H3Error {
  constructor() {
    super({ status: 401, statusText: 'Login needed', message: 'Log in first.' });
  }
}
```

### Headers do not survive an error

Headers and cookies that you set on the event are lost when a handler throws. Nitro v2 sent them. This also applies to headers that a middleware sets, such as CORS headers. Put the ones that an error answer needs in `event.res.errHeaders`:

```ts
import { createError, defineEventHandler } from 'nitro/h3';

export default defineEventHandler((event) => {
  event.res.errHeaders.set('x-content-type-options', 'nosniff');
  event.res.errHeaders.append('set-cookie', 'attempts=1; Path=/; HttpOnly');
  throw createError({ status: 403, message: 'Wrong password' });
});
```

Nitro v2 also added `x-content-type-options`, `x-frame-options`, `referrer-policy`, a `content-security-policy` and `cache-control: no-cache` to every error answer. Nitro v3 adds none of them. If you need them, set them in a middleware with `errHeaders`. Headers from `routeRules` are still sent.

### Behind a proxy, ask for the public address

`getRequestURL(event)` used to read the `x-forwarded-proto` header by itself. It does not any more. Behind a proxy that handles HTTPS, it now answers `http://`. If you use it to decide on a secure cookie, or to compare an `Origin` header, ask for it:

```ts
const url = getRequestURL(event, { xForwardedProto: true });
```

Do this only when a proxy that you trust sets the header.

### Smaller changes

- Header values must be strings: `setResponseHeader(event, 'access-control-max-age', '600')`.
- When a handler returns a `Response` with a status of 400 or higher, h3 does not add the headers you set on the event. Put them on the `Response`.
- `return null` now sends status 200 with an empty body. It used to send 204. For a 204, use `return noContent()` from `nitro/h3`.
- `send(event, body)` is gone. Return the body.
- The content type of JSON is now `application/json;charset=UTF-8`.

### An MCP route under plain `nitro dev`

`litro dev` needs no token for an [MCP route](/docs/mcp-server). If you start the app with `nitro dev` instead, the server now stops until you set `LITRO_MCP_TOKEN`, or `LITRO_MCP_LOCAL=1` on your own machine. See [It will not start without a token](/docs/mcp-server#it-will-not-start-without-a-token).

## 6. Hosting

| Old | New |
|---|---|
| `ssrPreset('vercel-edge')` | Removed by Nitro. Use `ssrPreset('vercel')`. |
| `NITRO_PRESET=netlify-legacy` | Removed by Nitro. Use `netlify`. |
| `NITRO_PRESET=azure` | `azure-swa` |
| Netlify output in `.netlify/functions-internal/` | `.netlify/v1/functions/` |
| Vercel output in `functions/__fallback.func` | `functions/__server.func` |

An app with the Lit adapter does not start on `netlify-edge`. This is not new. Use `netlify`. See [Known Gaps](/docs/known-gaps).

A Cloudflare build writes a `.wrangler/` folder in your app. Add `.wrangler/` to `.gitignore`.

Server Actions now work on Cloudflare Workers and Pages. Before, the server stopped while it loaded.

Nitro keeps its work files in `node_modules/.nitro/`, not in `.nitro/`. You can delete the old `.nitro/` folder. A script that reads files from it needs the new path.

## 7. Check it

```bash
pnpm install
pnpm litro build
pnpm litro preview
```

Do this in a real browser. Unit tests do not run the first load of a page. Open a page, use a button on it, follow a link, and send a form if you have one. Then run `litro dev` and edit a page.

## Common messages

| Message | Cause |
|---|---|
| `this app still uses Nitro v2 ("nitropack")` | Steps 1 and 2 are not done in the files it lists. |
| `defineEventHandler is not defined`, `defineNitroPlugin is not defined`, `$fetch is not defined` | The import is missing. See step 2. |
| `Body has already been read` | Two parts of your code read the body. See step 5. |
| `Invalid JSON body` | `readBody()` got plain text. See step 5. |
| An error has status 500 in place of your own | h3 did not make the error. See step 5. |
| Every `/_litro/` file answers 404 | `publicAssets` still has `../`. See step 3. |
| The browser shows HTML tags as text | A handler returns a string without a content type. See step 5. |
| `Nitro entry is missing!` | The hosting preset was removed. See step 6. |

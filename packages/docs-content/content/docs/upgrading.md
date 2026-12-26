---
title: Upgrading
description: How to upgrade an existing Litro app, and the release-by-release notes for anything that needs a decision — including opting in to the live dev entry (issue 97) introduced alongside @beatzball/litro 0.12.1.
date: 2026-07-19
---

# Upgrading

Litro releases are coordinated: `@beatzball/litro`, `@beatzball/litro-router`, and `@beatzball/create-litro` version together through changesets, and a release never silently changes the behavior of an existing app. Anything that would is gated behind an opt-in, and this page documents each one.

To upgrade, bump the packages and reinstall:

```bash
pnpm update @beatzball/litro @beatzball/litro-router
```

`@beatzball/create-litro` only matters when scaffolding new apps — `npm create @beatzball/litro@latest` always uses the latest.

Full change lists live in each package's CHANGELOG on npm or in the repository.

## litro 0.20.0

### Litro runs on Nitro v3

Every app has to change its `package.json`, its `nitro.config.ts` and its files in `server/`. Node.js 22.22.0 is the new minimum. Follow [Upgrading to Nitro v3](/docs/upgrading-to-nitro-v3).

### OG images work in a server build

A server build used to answer every `/__og/*.png` request with a blank image. It now draws them. You do not have to change anything.

## litro 0.19.0

### The first load keeps the server's page (issue 336)

The router used to render the first page a second time and throw the server's copy away, with anything the reader had typed in it. It now keeps the server's element. This is on for every app, and most need no change. Check two things:

- `onBeforeEnter()` runs **after** the first render on a first load. On Lit the page renders again after it, so a route parameter kept in a plain field still shows. A FAST or Elena page with its own `onBeforeEnter()` is replaced, as before. So is an Elena page that gets its data in the browser.
- `firstUpdated()` and `connectedCallback()` run once for the page, not twice, and `onBeforeEnter()` has not run yet when they do. Code in them that needs a route parameter belongs in `onBeforeEnter()`.

To get the old behavior for one page, set `static keepServerPage = false` on its class. See [The First Load](/docs/core-concepts/client-router#the-first-load).

### A static build writes every page that `generateRoutes()` returns

The build used to log these paths and write only the pages that another page linked to. It now writes all of them, also for a catch-all page such as `[...slug].ts`. It also writes every page file without parameters, linked or not. So your site can gain pages, including a draft that nothing links to.

Compare the files in `dist/static/` before and after the update. To leave a page out, add its path to `prerender.ignore`. See [Static Site Generation](/docs/ssg).

### A failing `generateRoutes()` stops the build

A `generateRoutes()` that throws, or that does not return an array of strings, now stops a static build, and the message names the page file. Before, an error in it was only a warning, and the build finished without those pages. If it reads from a service that can be down, catch the error there and return the paths that you know.

## litro 0.18.2 / litro-agent 0.7.5

A security release. Update both packages together: this version of `litro-agent` needs `litro` 0.18.2. Then build and deploy again, and delete your old deploys and the files they left on a CDN. The changelog says who was exposed, and which secrets to replace.

Most apps need no code change. These changes can show in an app:

- **FAST: a string in a binding is text.** If your app passed HTML as a plain string, the page now shows the tags. Use a nested template, and only for HTML you trust: ``${x => html`${html.partial(x.body)}`}``. See [FAST Element](/docs/adapters/fast).
- **FAST: `<` inside `<style>` and `<script>`.** In a bound value it is written as `\3C ` or `\u003C`. Strings and JSON keep their meaning. Code that uses `<` as an operator does not, so write that code in the template itself.
- **The client build has no page server code.** `litro build` now stops when browser code imports an export of a page file that the page's component does not use. Move that export to a file of its own. It also stops when a component reads `pageData`; read `this.serverData` instead.
- **You run `vite build` yourself:** add `litroEntryPlugin()` to `vite.config.ts`, as described under 0.18.0. Without it the server code still ships.
- **Cloudflare Pages:** set the output directory to `dist/server`. If it is `dist/`, the server code stays public after the update.
- **Netlify and Vercel targets:** the server goes to `.netlify/functions-internal/` and `.vercel/output/`. Add `.netlify/` and `.vercel/` to `.gitignore`.
- **Your config sets `output.dir` and `output.publicDir` to the same folder:** the server moves to `node_modules/.nitro/output/server/`. Start it with `node node_modules/.nitro/output/server/index.mjs` (before litro 0.20, the folder is `.nitro/output/server/`), or give `output.publicDir` a folder of its own.
- **Your config sets `modules`:** keep the ones that `ssrPreset()` and `ssgPreset()` return.

Litro now installs Vite 8.3.7 or newer. If your app has an older Vite in its own `package.json`, it still builds, from Vite 5 on. Update it when you can, because older versions have a security problem in the dev server.

## litro 0.18.0

### The client entry is no longer cached forever (issue 253)

Every recipe used to send `cache-control: public, max-age=31536000, immutable` for all of `/_litro/**`. But `/_litro/app.js` has the same name in every build. After a deploy a browser kept the old entry for a year, the old entry asked for chunks that no longer existed, and client-side navigation silently did nothing.

Make two changes to an existing app.

1. In `nitro.config.ts`, mark only the hashed chunks immutable, and send `no-cache` for the entry:

   ```ts
   routeRules: {
     '/_litro/assets/**': {
       headers: { 'cache-control': 'public, max-age=31536000, immutable' },
     },
     '/_litro/app.js': { headers: { 'cache-control': 'no-cache' } },
   },
   ```

   Also remove `maxAge` from the `publicAssets` entry for `/_litro/`, so it reads `{ dir: 'dist/client', baseURL: '/_litro/' }`. Nitro turns that `maxAge` into a `/_litro/**` immutable rule of its own. On the Node server the more specific `/_litro/app.js` rule wins, but a static host preset writes both rules into its headers file, and the host decides which applies.

   If you serve a static build from your own web server, do the same there. For nginx, use `location /_litro/assets/` for the immutable rule and `location = /_litro/app.js { add_header Cache-Control "no-cache"; }`.

2. In `vite.config.ts`, add `litroEntryPlugin()`:

   ```ts
   import { litroEntryPlugin } from '@beatzball/litro/vite';

   export default defineConfig({
     plugins: [/* your plugins */, litroEntryPlugin()],
     // ...
   });
   ```

With the plugin, the page loads the entry as `/_litro/app.js?v=<content hash>`. The hash comes from the built `dist/client/app.js`, so each deploy names a URL that no browser has cached yet, and a browser that still holds an old entry recovers by itself. The plugin moves the code the entry imports statically into a hashed `boot` chunk, so no other chunk imports `app.js` by name and the runtime loads only once.

Without the plugin nothing breaks: the build prints a warning and the page keeps loading the bare `/_litro/app.js`. Step 1 alone already stops new browsers from keeping a stale entry.

To load the entry from somewhere else, such as a CDN, pass `appScriptUrl` to `createPageHandler()`. A string is used as given. A function receives the build's entry version, so the URL can still change with each deploy: `appScriptUrl: (v) => \`https://cdn.example/app.js?v=${v}\``. `litro dev` ignores the option.

`litroEntryPlugin()` expects one client entry. If your client build has several entries, exactly one must be named `app.ts` (or `app.js`); otherwise the build stops with an error that names the entries.

## litro 0.12.1 / litro-router 0.2.0

### Live dev entry — the stale-bundle fix (opt-in)

Previously, `litro dev` served the client from a pre-built `dist/client/app.js`. That bundle was built once (on first start) and never rebuilt, so edits to `app.ts` or shared components could stop reflecting in the browser until you deleted `dist/client/` and restarted — the classic symptom being stale pages or "hydration value mismatch" errors after changing shared code.

As of `@beatzball/litro` 0.12.1, dev can serve the **live source entry** through Vite instead: the shell references `/app.ts`, every module in the client graph is transformed on demand, and edits reflect on reload with no rebuild step. Production and SSG builds are completely unchanged.

**Upgrading alone changes nothing.** The live entry only activates when your app's Vite dev middleware is built from the framework's `litroViteDevConfig()` helper. Apps scaffolded before 0.12.1 run an older middleware and keep their previous dev behavior after upgrading.

To opt in, replace your `server/middleware/vite-dev.ts` with the current version. This one is for Litro 0.20 and newer:

```ts
/**
 * Vite dev middleware
 *
 * Spins up an in-process Vite dev server (middlewareMode) and hands it every
 * request so Vite can serve the live client entry and JS/TS module graph with
 * the correct MIME type. Vite calls next() for requests it does not own (HTML
 * pages, API routes), which Nitro's router then handles normally.
 *
 * The Vite config comes from litroViteDevConfig() in @beatzball/litro, which
 * forces `base: '/'` in dev so module URLs stay clear of Nitro's `/_litro/`
 * static mount (that mount would otherwise serve a stale pre-built bundle —
 * issue #97). See that helper's docblock for the full rationale.
 *
 * Why server middleware instead of devHandlers:
 *   Nitro's DevServer.createApp() reads nitro.options.devHandlers ONCE in
 *   the DevServer constructor, before build:before ever fires. Pushing to
 *   devHandlers from any config hook is too late. Server middleware files
 *   (server/middleware/) are bundled into the worker and registered in h3App
 *   BEFORE the router, giving Vite first access to every request.
 *
 * Bundle size:
 *   Nitro's Rollup replaces import.meta.dev with false in production builds.
 *   DCE then eliminates the entire handler body — including the dynamic
 *   import('vite') call — so vite is NOT copied to the production output.
 */
import { defineEventHandler, fromNodeMiddleware, type NodeMiddleware } from 'nitro/h3';
import { litroViteDevConfig, warmupLitroViteServer } from '@beatzball/litro/runtime/vite-dev.js';

// Singleton: initialize once on the first dev request, then reuse.
// A Promise is cached so concurrent first requests queue on the same
// initialization rather than racing to create multiple Vite servers.
let viteHandlerPromise: Promise<ReturnType<typeof fromNodeMiddleware>> | null = null;

export default defineEventHandler(async (event) => {
  // import.meta.dev is a Rollup-defined constant: true in dev, false in prod.
  // In production, Rollup constant-folds this to `if (true) return;` and
  // DCE removes everything below — including import('vite') — so vite is
  // never included in the production bundle.
  if (!import.meta.dev) return;

  if (!viteHandlerPromise) {
    // Extract Nitro's underlying HTTP server from the first request's socket.
    // Passing it as hmr.server tells Vite to attach its WebSocket upgrade
    // handler to the *existing* server instead of opening a new standalone
    // WebSocket server that would conflict with Nitro's port.
    const httpServer = (event.node!.req.socket as import('node:net').Socket & {
      server?: import('node:http').Server;
    }).server;

    viteHandlerPromise = import('vite')
      .then(({ createServer }) =>
        // process.cwd() is the project root because Nitro is always started
        // from the app directory.
        createServer(litroViteDevConfig({ root: process.cwd(), hmrServer: httpServer })),
      )
      .then(async (server) => {
        // Pre-warm the client entry so Vite finishes optimizing its dependency
        // graph before the first page is served. Without this, dep discovery
        // happens mid-load and triggers a full-page reload that can duplicate
        // the SSR'd DOM during hydration.
        await warmupLitroViteServer(server);
        return fromNodeMiddleware(server.middlewares as unknown as NodeMiddleware);
      });
  }

  const viteHandler = await viteHandlerPromise;
  return viteHandler(event);
});
```

That file swap is the whole migration. Notes:

- Keep `base: '/_litro/'` in your `vite.config.ts` — it still configures the **production** build. The helper only overrides `base` for the dev middleware server.
- The helper also stops Vite from watching `.nitro/` and `.litro/` (Nitro regenerating its types no longer forces a full browser reload) and pre-optimizes the dependency graph of `app.ts` and every page module at startup.
- Apps scaffolded with `@beatzball/create-litro` 0.7.1 or later include this middleware already.
- If your shared modules read `process.env` at module top level, guard them (`globalThis.process?.env`) — the production build tree-shakes server-only code out of the client bundle, but the live dev graph executes the whole module in the browser.

### `data-litro-settled` — knowing when the page is interactive

`@beatzball/litro-router` 0.2.0 marks the outlet element with a `data-litro-settled` attribute once the page on screen is live. Before that moment, the visible content is the server-rendered shell, whose event handlers are not wired yet.

This is additive — nothing existing changes — but it closes a real gap if you run browser tests or defer interactions until the page is live:

```ts
// Playwright: wait for the page to be interactive before clicking
await page.waitForSelector('litro-outlet[data-litro-settled]');
```

Element-count or visibility checks cannot distinguish the pre-hydration shell from the live page; the attribute can.

## litro 0.12.0

Adds the `@beatzball/litro/stream` subpath — the NDJSON stream wire protocol (`createStreamEncoder`, `createStreamDecoder`, `serializeValue`, `deserializeValue`) shared by Server Actions streaming and the agent layer. Purely additive; no action needed.

`@beatzball/litro-agent` 0.1.0 released alongside it: the filesystem-first agent layer where `agents/<name>/` directories become durable streaming session endpoints and tools return server-rendered components. Entirely opt-in — see [Agents](/docs/agents) for setup.

## litro 0.11.0

Introduced Server Actions (typed RPC, no-JS forms, streaming). Opt-in, with a few one-time wiring edits for existing apps — see [Upgrading from 0.10.x or earlier](/docs/server-actions#upgrading-from-010x-or-earlier) on the Server Actions page.

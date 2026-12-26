# Litro — Architecture

## 1. Monorepo Structure

```
litro/                          <- Git repo root (pnpm workspace root)
  packages/
    framework/                  <- Core package (npm: @beatzball/litro)
      src/
        plugins/                <- Nitro build-time plugins (page scanner, SSG resolver)
        vite/                   <- Vite plugins (litro:content virtual module)
        content/                <- Content layer (ContentIndex, parser, Nitro plugin)
        runtime/                <- Client-side runtime (router bootstrap, hydration)
        cli/                    <- litro dev / build / preview CLI entry
    litro-router/               <- Standalone URLPattern router (npm: @beatzball/litro-router)
    create-litro/               <- `npm create @beatzball/litro` scaffolding CLI
      recipes/
        fullstack/              <- Default fullstack SSR recipe
        11ty-blog/              <- Markdown blog recipe (11ty-compatible)
        starlight/              <- Docs + blog SSG recipe (Astro Starlight-inspired)
        supernova/              <- Landing page in front of the starlight recipe
    docs-content/               <- Shared Markdown content (@beatzball/litro-docs-content)
    docs-ui/                    <- Shared Lit components + utilities (@beatzball/litro-docs-ui)
  playground/                   <- fullstack recipe test app
  playground-11ty/              <- 11ty-blog recipe test app
  playground-starlight/         <- starlight recipe test app
  playground-fast/              <- FAST adapter test app
  playground-elena/             <- Elena adapter test app
  playground-starlight-elena/   <- Elena starlight recipe test app
  playground-starlight-fast/    <- FAST starlight recipe test app
  playground-supernova/         <- supernova recipe test app
  docs/                         <- Official docs site (@beatzball/litro-docs, SSG)
  docs-ssr/                     <- SSR replica of docs site (@beatzball/litro-docs-ssr)
  .github/workflows/
    ci.yml                      <- GitHub Actions: test, build, dependency audit on PRs
    release.yml                 <- GitHub Actions: publish packages to npm via Changesets
```

---

## 2. Dual Vite + Nitro Build Pipeline

```
                +------------------------------------------+
                |             Build Pipeline                |
                |                                          |
                |  Stage 0 -- Page Scan (litro CLI)        |
                |  pages/**  -> routes.generated.ts        |
                |  (at project root, not in dist/)         |
                |                                          |
                |  Stage 1 -- Client (Vite)                |
                |  app.ts -> Rolldown tree-shake           |
                |         -> dist/client/app.js            |
                |         -> dist/client/assets/...        |
                |                                          |
                |  Stage 2 -- Server (Nitro)               |
                |  server/**  -> Rolldown bundle           |
                |  + publicAssets: dist/client/             |
                |         -> dist/server/server/index.mjs  |
                |         -> dist/server/public/_litro/...  |
                +------------------------------------------+
```

### Why `publicAssets` and not `publicDir`

Nitro's `publicDir` is silently ignored by edge adapters (Cloudflare, Vercel Edge). `publicAssets` is the only way to include Vite output in the deployment artifact for all targets. Note: `dir` is resolved relative to `rootDir`, the folder of `nitro.config.ts`.

---

## 3. Single-Port Dev Server Architecture

In development, both Vite and Nitro share a single HTTP port. No separate Vite port, no cross-process proxy.

```
Browser --HTTP--> :3000 (Nitro dev server, auto-increments if taken)
                     |
                     +-- /api/**          --> Nitro API handlers
                     +-- /_litro/**       --> Nitro static asset handler
                     +-- /__vite/**       --> Vite dev middleware (injected)
                     |   +-- *.js, *.ts   --> Vite module transform
                     |   +-- /__vite_hmr  --> Vite HMR WebSocket
                     +-- /**              --> Nitro catch-all -> HTML shell
```

The Vite dev middleware (`server/middleware/vite-dev.ts`) starts Vite in `middlewareMode: true`, wraps it with `fromNodeMiddleware()`, and passes every request through Vite first. Vite handles JS/TS modules and HMR; everything else falls through to Nitro (API routes, HTML catch-all).

---

## 4. Virtual Module Pattern for Page Routing

Litro avoids registering individual Nitro routes per page file. Instead it uses a virtual module (`#litro/page-manifest`) generated at build time, consumed by a single catch-all handler.

```
Build time:  pages/ scanner -> PageEntry[] manifest -> #litro/page-manifest
Runtime:     catch-all handler imports manifest -> matches request path -> SSR -> stream DSD HTML
```

- **No dynamic route registration** -- Nitro's route registry is locked at build time; per-page registration breaks hot-reload.
- **Single handler** -- one catch-all works identically across all Nitro deployment targets.
- **Incremental updates** -- in dev mode, the manifest is regenerated in-memory on file-change.

---

## 5. Critical Import Ordering Constraint for SSR Hydration (Lit and FAST)

The hydration support module must be the first import in `app.ts` and the first `<script type="module">` in the HTML `<head>`. The example below shows the Lit form (`@lit-labs/ssr-client/lit-element-hydrate-support.js`); the FAST adapter uses the analogous `@microsoft/fast-element/install-element-hydration` import with the same first-import requirement. This does not apply to Elena (light DOM, no hydration).

```typescript
// app.ts -- CORRECT
import '@lit-labs/ssr-client/lit-element-hydrate-support.js'; // FIRST
import './pages/index.js';

// app.ts -- BROKEN (hydration fails silently)
import './pages/index.js';
import '@lit-labs/ssr-client/lit-element-hydrate-support.js'; // TOO LATE
```

---

## 6. Externals Inlining for Edge Adapters (Lit and FAST — handled by the framework)

```typescript
noExternals: ['@lit-labs/ssr', '@lit-labs/ssr-client'],
```

Edge runtimes have no `node_modules` at runtime. Nitro v3 puts every package in a production bundle, so this list only matters under `litro dev`. Elena does not use `@lit-labs/ssr` so it is not needed.

**Load order.** The bundler does not keep the order of imports from different packages. A module that must run first, such as the DOM shim of FAST and Elena, is therefore listed by the adapter's `serverPolyfills()`. The page scanner puts it in Nitro's `polyfills` and gives it a file of its own.

---

## 7. HMR Behavior

### Lit component changes

Vite handles HMR for Lit components natively via ESM hot module replacement. Only the changed module and its direct importers are re-evaluated.

### Page file additions/deletions

The pages plugin registers a `'dev:reload'` hook to re-run the page scanner when files change, updating `#litro/page-manifest` in-memory.

### Config changes

Changes to `nitro.config.ts` or `vite.config.ts` require a full restart of `litro dev`.

### Dev Error Overlay

SSR errors are caught by `create-page-handler.ts` and logged to the server console. The client receives a client-only HTML shell instead of a 500, so the page remains interactive. Route-not-found requests get a 404 status and a small page from the catch-all handler (`server/routes/[...].ts`) that shows the requested path. The path comes from the client, so the handler writes it through its own `escapeHtml()` (`&`, `<`, `>`, `"` and `'`); `packages/create-litro/src/catch-all-handler.test.ts` runs every catch-all handler with hostile paths to check it, and `scripts/check-catch-all-escape.mjs` is a CI lint that keeps the page in the one shape it can verify (each interpolation one `escapeHtml()` call, the helper copied exactly).

---

## 8. LitroRouter — Built-in Client Router

Litro ships its own client-side router (`packages/litro-router/src/index.ts`) built on the native URLPattern web API.

```
LitroOutlet.firstUpdated()
  +-- dynamic import('./litro-router.js')     <- never evaluated server-side
        +-- new LitroRouter(this)
              +-- router.setRoutes(routes)    <- h3ToURLPattern, URLPattern per route
                    +-- popstate listener + initial _resolve()
```

### Navigation model

`LitroRouter` does **not** intercept plain `<a>` clicks -- plain anchors perform full page reloads. For SSG sites this ensures fresh pre-rendered HTML with correct `__litro_data__`. For SPA navigation use `<litro-link href="...">` or `LitroRouter.go(path)`.

---

## 9. Content Layer (`litro:content`)

The content layer provides a Markdown blog API via a virtual module (`litro:content`) that works in both Vite (dev/client) and Nitro (server/SSG) contexts.

```
Project root
  litro.recipe.json          <- { "contentDir": "content/blog" }
  content/
    blog/
      .11tydata.json         <- directory defaults (tags, etc.)
      hello-world.md         <- post: slug = "hello-world"
      getting-started/
        index.md             <- post: slug = "getting-started"
    _data/
      metadata.js            <- global site data (ES module, default export)
```

The Nitro content plugin generates a stub module (`server/stubs/litro-content.js`) that creates a `ContentIndex` and starts `build()` eagerly. The Vite plugin returns a browser stub with no-op functions -- real content reaches the client through `pageData` -> `serverData`.

---

## 10. Recipe System (`create-litro`)

`create-litro` is a scaffolding CLI where each recipe is a directory containing a `recipe.config.ts` and a `template/` directory.

```
packages/create-litro/recipes/
  fullstack/    <- Default SSR recipe
  11ty-blog/    <- Markdown blog (SSG, content layer)
  starlight/    <- Docs + blog SSG (Astro Starlight-inspired)
  supernova/    <- Landing page + docs + blog (extends starlight)
```

Each recipe has `recipe.config.ts` (exports `LitroRecipe`) and `template/` (files copied verbatim). `scaffold()` replaces `{{placeholder}}` tokens in text files:

| Placeholder | Source |
|---|---|
| `{{projectName}}` | `options.projectName` |
| `{{mode}}` | `options.mode` (`'ssr'` or `'ssg'`) |
| `{{recipeVersion}}` | `options.recipeVersion` (defaults to `'0.0.0'`) |

---

## 11. Framework Adapter System

Litro supports three web component frameworks through a pluggable `FrameworkAdapter` interface. The adapter is selected per-project, not per-page.

```
packages/framework/src/adapter/
  types.ts            <- FrameworkAdapter interface
  resolve.ts          <- resolveAdapter(): lazy-loads adapter by name
  index.ts            <- public re-exports
  lit/index.ts        <- Lit adapter (default)
  fast/
    index.ts          <- FAST Element adapter
    ensure-dom.ts     <- DOM shim for Node.js SSR
    ssr-init.ts       <- FAST SSR template renderer setup
    ssr-subscriptions.ts <- keeps rendered elements from staying in memory
    runtime/          <- LitroOutlet, LitroLink, LitroPage (FAST)
  elena/
    index.ts          <- Elena adapter
    ssr-shim.ts       <- HTMLElement + customElements shim for Node.js
    runtime/          <- LitroOutlet, LitroLink, LitroPage (Elena)
```

### Adapter resolution

`resolveAdapter(name?)` lazy-loads the requested adapter via dynamic import. Resolution order: explicit argument > `LITRO_ADAPTER` env var > `'lit'` default. Unused adapters and their framework dependencies are never pulled into the module graph.

### SSR pipeline

Each adapter's `renderPage(tag, serverData)` returns an `AsyncIterable<string>` of HTML chunks:

- **Lit**: `@lit-labs/ssr` renders Declarative Shadow DOM with `.serverData` property binding
- **FAST**: `@microsoft/fast-ssr` renders DSD with a `:serverData` property binding
- **Elena**: Direct rendering — instantiate component, call `render()`, stringify, recursively expand nested CEs

### Manifest preamble / postamble

The `#litro/page-manifest` virtual module needs framework-specific setup code:

- **Lit**: No preamble needed (SSR packages are inlined)
- **FAST**: Preamble installs DOM shim and creates `templateRenderer` before any component imports. `adapter/fast/ssr-escape.ts` makes that renderer print bound strings as text, which the library does not do (SSR-010)
- **Elena**: Preamble installs HTMLElement shim and `customElements` registry

The preamble appears at the top of the manifest module, before page module imports. ESM evaluates imports in declaration order, so the preamble code runs first.

### Runtime components (3 per adapter, 9 total)

Each adapter provides native implementations of `LitroOutlet`, `LitroLink`, and `LitroPage` using its framework's component model. These are imported from adapter-specific paths:

| Adapter | Import path |
|---|---|
| Lit | `@beatzball/litro/runtime` |
| FAST | `@beatzball/litro/adapter/fast/runtime` |
| Elena | `@beatzball/litro/adapter/elena/runtime` |

### What is NOT adapter-specific

LitroRouter, page scanner, data layer (`definePageData`), content system (`litro:content`), CLI, `#litro/page-manifest` generation, SSG prerendering, deployment — all framework-agnostic.

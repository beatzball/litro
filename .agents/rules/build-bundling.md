# Build and bundling rules

Most of these fail only in a production build or in an installed app. The
workspace dev loop and the unit tests pass.

### BUILD-001 — Packages that register custom elements declare `sideEffects`

A workspace package whose files call `customElements.define()` (directly or
through `@customElement`) lists those files in `"sideEffects"` in its
`package.json`.

**Why:** an import with no named bindings looks unused to the bundler that
builds the Nitro server. It drops the import, the element never registers on the
server, and SSR prints a bare tag with no shadow DOM. No error is raised.

**Check:** `packages/docs-ui/package.json` and `packages/framework/package.json`
both declare it. A bare, unrendered tag in server HTML is the symptom.

### BUILD-002 — Generated side-effect imports use `import * as` and a `globalThis` reference

In generated module code, such as an adapter's `manifestPreamble()`, write a
side-effect import as a namespace import and assign it to `globalThis`.

**Why:** the bundler removes a bare `import 'pkg/shim.js'` of an external package
that does not declare `sideEffects`. The shim never runs. A namespace binding
that is referenced cannot be proven unused.

```ts
// Do
`import * as _domShim from '@microsoft/fast-ssr/install-dom-shim.js';`,
`globalThis.__litro_dom_shim__ = _domShim;`,
// Don't
`import '@microsoft/fast-ssr/install-dom-shim.js';`,
```

**Check:** `manifestPreamble()` in `packages/framework/src/adapter/fast/index.ts`
and in `packages/framework/src/adapter/elena/index.ts`.

### BUILD-003 — Import h3 functions by name, from `nitro/h3`

Every server file imports what it uses: `import { getQuery } from 'nitro/h3'`.
Do not import from `h3`, and do not turn on Nitro's `imports` option.

**Why:** Nitro v3 does not auto-import h3 functions, so a missing import fails
when the route runs, not in the build. A project can also have two copies of
h3, and an event from one does not work with the helpers of the other. (On
Nitro v2 the auto-import added a second `sendStream` next to a local one and
broke the build. That is gone.)

**Check:** `git grep -n "from 'h3'"` finds only the benchmark servers that do
not use Nitro.

### BUILD-004 — Never publish a `source` export condition

The published packages' `exports` maps have only `types`, `import` and
`require`. For live source in the workspace, use the alias from
`scripts/litro-source-alias.mjs`.

**Why:** in an installed app the package lives inside `node_modules`, and Vite 8
does not transform TypeScript there. A `source` condition that points at `.ts`
files ships raw decorators to the browser. The bundle throws a `SyntaxError`,
nothing hydrates, and the page stays blank. The build exits 0 and the SSR HTML
looks right. Shipping a tsconfig in the tarball does not help. Every e2e project
uses the workspace symlink, which is the one path where it works.

**Check:** `git grep -n '"source"' -- 'packages/*/package.json'` finds only the
private `packages/docs-ui`. `scripts/verify-scaffolded-apps.mjs` runs
`node --check` on each built bundle from packed tarballs.

### BUILD-005 — A clean rebuild must also delete `tsconfig.tsbuildinfo`

To force a real rebuild of a composite package, delete its
`tsconfig.tsbuildinfo` as well as `dist/`.

**Why:** `packages/framework`, `packages/litro-router`, `packages/litro-agent`
and `packages/create-litro` use `composite: true`. tsc writes
`tsconfig.tsbuildinfo` next to the tsconfig, not inside `dist/`. After
`rm -rf dist`, tsc reads the old build info, decides nothing changed, and emits
nothing. The build exits 0 with an empty `dist/`. A fresh CI checkout does not
have the file, so CI and local results differ.

```sh
rm -rf packages/<pkg>/dist packages/<pkg>/tsconfig.tsbuildinfo
pnpm --filter <pkg> build
```

**Check:** if a rebuild seems to do nothing, count the files in `dist/`.

### BUILD-006 — Modules shared by server and browser guard `process`

A module that browser code imports reads environment variables through
`globalThis.process?.env`, never bare `process.env` at the top level.

**Why:** the production client build removes a page's server-only exports and
what only they use (BUILD-012), so the bad read can disappear there. `litro dev`
serves live source, which runs it in the browser. `ReferenceError: process is not defined` then stops the whole client
module graph.

**Check:** `packages/docs-ui/src/route-meta.ts` and `packages/docs-ui/src/seo.ts`
show the guard. Test such a change in `litro dev`, not only in a build.

### BUILD-007 — A module that must run first is a `serverPolyfills()` entry

An adapter names the modules that must run before all other server code in
`serverPolyfills()`. Do not rely on the place of an import in
`manifestPreamble()`, and do not remove the `loadFirst()` call from
`pagesPlugin`.

**Why:** Rolldown puts the imports of external packages at the top of the
bundle, in the order in which the app's modules run. Pages run before the
manifest that imports them, so `@elenajs/core` and the page base class loaded
before the DOM shim, and `litro dev` stopped with "HTMLElement is not defined".
In a production build Nitro also puts each npm package in one file, and that
file imports its own dependencies first, so the FAST shim ran after
`@microsoft/fast-element`. `loadFirst()` puts the module in Nitro's `polyfills`
and in a file of its own.

A page's bare `import './components/litro-card.js'` needs no help: Nitro v3
keeps the app's own modules. A dependency still needs its `"sideEffects"` field
(BUILD-001), and a bare import of a VIRTUAL module is dropped, so import a name
from it.

**Check:** `packages/framework/src/plugins/__tests__/pages-dev-reload.test.ts`,
then start `litro dev` in `playground-elena` and `playground-fast`. A server
that names `document` or `HTMLElement` when it starts points here.

### BUILD-008 — The framework's own elements are registered from `manifestPreamble()`

Every adapter's `manifestPreamble()` imports its `LitroLink` module, as a
namespace binding assigned to `globalThis` (BUILD-002). Do not move that
import into an app, a page or the runtime barrel.

**Why:** `<litro-link>` builds its `<a href>` in `render()`. An element that is
not in the server's custom element registry renders as a bare
`<litro-link href="/docs">` with no shadow root, so the href sits on a custom
element the browser will not follow and the link is unclickable text without
JavaScript. The runtime barrel cannot fix it: it re-exports `LitroLink` as a
NAME, and the bundler drops a re-export nothing uses.

`docs-ssr` was held up for a while by one bare side-effect import in
`pages/index.ts`. The server is a single bundle, so that one line registered
the element for every other page too — and deleting it took all 96 links on the
site down at once, silently. The manifest is the one module guaranteed to reach
the server bundle, so registration belongs there.

**Check:** `node scripts/check-ssr-links.mjs` boots the built `docs-ssr` server
and fails on any `<litro-link>` served without a shadow root. It runs in the
Build docs-ssr job. Serve the app from ITS OWN directory — the home page reads
a path relative to the process cwd, and from the repo root that fetcher throws,
the handler falls back to the client-only shell, and the page has no
`<litro-link>` in it to check.

### BUILD-009 — A Lit client entry is a two-statement bootstrap

Every Lit `app.ts` contains exactly two statements and no app code:

```ts
import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
void import('./app-main.js');
```

Everything the app imports goes in `app-main.ts`. Adding any other `import` to
`app.ts` reintroduces the fault below.

**Why:** the hydrate-support module patches nothing. It only assigns
`globalThis.litElementHydrateSupport`. The patch is applied by `lit-element`
itself, on one line of its own module body:

```js
globalThis.litElementHydrateSupport?.({ LitElement });
```

That line runs ONCE, when `lit-element` is evaluated, and the `?.` makes a
missing hook a permanent silent no-op. If anything evaluates `lit-element`
first, no element is ever patched, every server-rendered page is discarded and
re-rendered on the client, and nothing throws or logs.

Importing ssr-client first in source order does not settle it. All of a
module's static imports evaluate before its own body, so the question is not
what `app.ts` says but what chunk the bundler put `lit-element` in. From Vite
8.1.6 (Rolldown 1.1.5) onward it lands in a chunk the entry imports statically
whenever the entry and a page component both reach the same app-level barrel —
a `src/lib/index.ts` that also re-exports a module importing `lit`, which is an
ordinary Lit app. Rolldown's chunk optimizer over-approximates the import graph
from raw import records, so the barrel gives the entry a predicted edge to a
page-local module, folding `lit-element` into the entry reads as a cycle, and
the fold is refused.

A dynamic import is the one thing that cannot be hoisted ahead of the entry's
body, which is why the second statement is `void import(...)` and not an
`import` line. Two consequences of the split that are easy to get wrong:

- `app-main.ts` can now evaluate AFTER `DOMContentLoaded` has fired, and a
  listener added after its event never runs. Check `document.readyState` before
  adding one, as every recipe's `app-main.ts` does.
- `packages/framework/src/runtime/client.ts` cannot be split — it has named
  exports, which require `lit-element` synchronously. It is a library module,
  not an entry; do not use it as one.

**Check:** `node scripts/verify-scaffolded-apps.mjs` reports `HYDRATE-ORDER`.
It flattens the emitted entry's static import graph into evaluation order and
fails if `lit-element`'s call site is reachable before ssr-client's assignment.
The recipes alone cannot trigger it, so the `fullstack:lit:barrel` variant adds
the barrel shape — see `BARREL_FIXTURE` in that script. At runtime
`LitroOutlet.firstUpdated()` also checks `LitElement.observedAttributes` for
`defer-hydration` and names the fault in one `console.error`, so an app that
upgrades the framework finds out without rebuilding anything.

### BUILD-010 — No chunk imports the client entry by name

Every recipe template, playground and docs site lists `litroEntryPlugin()`
from `@beatzball/litro/vite` in its `vite.config.ts`. Do not remove it, and do
not add a code-splitting group that pulls a module the entry imports statically
back out of its `boot` chunk.

The four apps under `benchmarks/apps/` do NOT list it, on purpose: their
committed results were measured with the default chunk layout, and the plugin
adds a `boot` request to every page. Their builds print the "import app.js by
name" warning and load the bare `/_litro/app.js`, which is served `no-cache`.
That is the expected state there, not a fault, but it means the benchmarks
measure the fallback, not what ships: every page load revalidates a `no-cache`
entry that holds the runtime. Add the plugin to a benchmark app only together
with new benchmark results.

No `/_litro/` `publicAssets` entry carries a `maxAge`. Nitro turns a `maxAge`
into a synthesized `'/_litro/**'` immutable route rule
(in its `core`). The Node server applies the more specific
`/_litro/app.js` rule first, but a static host preset writes every rule into
its `_headers` file and the host picks, so app.js could be cached forever
again. The explicit `routeRules` say everything that needs saying.

**Why:** `/_litro/app.js` keeps one name in every build, so it is served
`no-cache` and the page loads it as `/_litro/app.js?v=<content hash>` (issue
253). Before that it was `immutable`, and after a deploy browsers kept the old
entry, which asked for chunks that no longer existed: client navigation
silently did nothing. A module loaded under a second URL is a second copy. By
default the bundler puts the entry's static imports (lit-html and the hydration
support, or the whole FAST or Elena runtime) inside `app.js`, and other chunks
import `../app.js` by its bare name — a second runtime next to the versioned
one. The plugin moves those modules into a hashed `boot` chunk. It does not
touch `lit-element`, which a Lit entry reaches only through its dynamic import
(BUILD-009). That is true of the bootstrap entry's static graph only, so the
plugin collects that graph alone, and refuses a multi-entry build in which no
single entry is named `app.*`: another entry's `lit-element` in the boot chunk
would read the hydration hook before it is set.

The same trap covers the preload links that the shell writes before the entry
script (`packages/framework/src/runtime/preloads.ts`). A link under any URL but
the one the module graph uses downloads the file twice. So the URLs are built
from the entry URL in use, and the entry itself, which has the `?v=`, gets no
link: its script tag is on the next line. A link fetches a module and does not
evaluate it, so BUILD-009 is not affected. Keep the links at the end of the
body. In `<head>` they delayed the first paint of an app with
`inlineScripts: false` from 360 to 604 ms on a slow connection, because its
polyfill file then shares the connection with them.

**Check:** `node scripts/verify-scaffolded-apps.mjs` reports `ENTRY-SHARED` when
a chunk imports `app.js`, and `ENTRY-UNVERSIONED` when a prerendered page does
not load `app.js?v=`. The build also warns, and falls back to the bare URL,
from `packages/framework/src/plugins/app-version.ts`.
`e2e/playground/client-entry-cache.spec.ts` checks the served headers in
`pnpm test:e2e:preview`, and `e2e/playground/preload.spec.ts` checks that each
script is requested once. `packages/create-litro/src/entry-cache.test.ts` fails
when a recipe template brings back the `/_litro/**` rule or the `maxAge`.

### BUILD-011 — Every framework script in the shell comes from `SHELL_SCRIPTS`

A classic script that `buildShell()` writes goes in `SHELL_SCRIPTS`
(`packages/framework/src/runtime/shell-scripts.ts`) and reaches the page
through `scriptTag()`. Never write `<script>...</script>` source into
`shell.ts`, and never return one from an adapter's `getHeadScripts()`. Never
write an inline event handler (`onclick="..."`), a `javascript:` URL or a
`style="..."` attribute into the shell. When you edit a script's source,
rename its `fileName` to the new hash.

**Why:** `createPageHandler({ inlineScripts: false })` lets an app run under
`script-src 'self'` with no `'unsafe-inline'` (issue 290). It works only for
scripts in the registry: `litroShellScriptsPlugin()` emits each one as
`dist/client/assets/<fileName>`, and the shell writes `<script src>` for it.
An inline script, handler or `javascript:` URL added beside them is blocked by
the app's policy, and no hash can allow a handler. A `style` attribute is
governed by `style-src-attr`, which no element hash can allow, so it forces
`'unsafe-hashes'` or `'unsafe-inline'` on every app (the outlet's
`outline:none` was one until it moved into the shell's `<style>`). All of
these build green. The files are served `immutable` (BUILD-010), so a script
whose source changed under its old name would stay cached in browsers for a
year; the plugin fails the build instead.

**Check:** `packages/framework/src/runtime/__tests__/shell-scripts.test.ts`
renders `buildShell()` with `inlineScripts: false` across every combination of
its script options, and once with each adapter's `getHeadScripts()` as the
head, and fails on an inline `<script>`, an `on*=` attribute, a `javascript:`
URL or a `style` attribute. It also reads the `shell.ts` source for the same
things. It does NOT see HTML the app passes in (`head`, `bodyScript`,
`seoHead`), HTML a page component renders, or a framework module that writes
into the page outside `buildShell()` and `getHeadScripts()`. The Vite plugin
fails the build when a `fileName` does not match its source.
`e2e/playground/strict-csp.spec.ts` serves the playground under a strict
policy in `pnpm test:e2e:preview`; CI does not run that suite.

### BUILD-012 — The client build removes a page's server code

`litroServerExportsPlugin()` keeps the default export of a page, and removes
every other export that the component does not use: `pageData`,
`generateRoutes`, `routeMeta` and any helper. It also removes every top-level
constant set to a `definePageData()` call from every app module, also when the
app gives `definePageData` a name of its own (`vite/fetcher-aliases.ts`). That search does not know every form, so the build
also warns where another name is left in the browser code. Do not remove the warning, and
do not extend the search for a rare form: the warning covers it. The helpers and
imports that only the removed code used go too. `litro build` passes the plugin to Vite itself, in
`packages/framework/src/cli/client-build.ts`. Do not start `vite build` there as
a command again, and do not move the step to a `transform` hook.

**Why:** the router loads a page with a dynamic `import()`, and a bundler keeps
every export of such a module. Tree shaking does not remove them. Until this
step existed, the source of every fetcher was in a public file. An app's
`vite.config.ts` does not change when the package is updated, so a plugin that
has to be listed there does not reach existing apps. A `transform` hook would
leave the fetcher in the source map, because a map holds what `load` returned.

What the step cannot do, so keep it in mind when you write a page:

- A module that browser code also imports is browser code. Only its
  `definePageData()` constants are removed. Put a connection or a key in a
  module that only server code imports.
- A bare import (`import './x.js'`) always stays, because it may register an
  element.
- When only server code imports a module that registers an element, that module
  stays, and the build prints a warning. Any other code that ran on load is left
  out, and the build prints a warning that names it. In an app module, a helper
  counts as a registration only when it is called by its own name:
  `register('x-card', Card)`, not `container.register('user-service', UserService)`.
- A `definePageData()` call inside a class, an object or a function cannot be
  removed. The build stops.

An app can have an older Vite than this repository. `buildClient()` supports
Vite 5 and later, and stops the build on anything older. Do not use a Vite API
there without a check for Vite 5.
- `litro dev` does not remove anything. Vite's dev server gives out any file
  under the project root.

**Check:** `packages/framework/src/cli/client-build.test.ts` builds one app per
adapter with no Litro plugin in its config, and looks for marker strings in
every emitted file, source maps included.
`packages/framework/src/cli/client-build-command.test.ts` fails when the CLI
starts the `vite` command instead. `node scripts/verify-scaffolded-apps.mjs`
reports `SERVER-CODE-IN-CLIENT` for every recipe, and its `11ty-blog:lit:vite5`
variant builds with Vite 5 and without `litroEntryPlugin()` in the config.

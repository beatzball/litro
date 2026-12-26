# litro-router

## 0.4.1

### Patch Changes

- 40cf581: Set the document title on a client-side navigation, also on back and forward. Before, the tab, the history entries and the screen-reader announcement kept the title of the first page. The title is the `seoTitle` string in the page element's `serverData`, or the new `title` of the route, or the new `defaultTitle` option. With none of these the title does not change, and a title that the page sets itself stays.

## 0.4.0

### Minor Changes

- c27b7d5: Add the `keepServerPage` option. On the first load the router then keeps the server-rendered page element in the outlet, instead of replacing it with a new copy. Typed text, focus and open panels stay, and the page is not laid out twice. The router does not move the focus or announce the page on such a load. It falls back to the old replacement when the outlet holds another page, or when an element cannot take over its markup. The option is off by default; the `<litro-outlet>` elements of `@beatzball/litro` turn it on. A page class can set `static keepServerPage` to decide for itself.

## 0.3.2

### Patch Changes

- 3fef4a0: Publish only `dist` and the changelog, without compiled tests. The tarball no longer carries sources, tests, vitest config or `tsconfig.tsbuildinfo`: 22 files and 244 kB unpacked become 12 files and 80 kB.

## 0.3.1

### Patch Changes

- 818ba3f: Leave the scroll position alone unless the reader followed a link.

  `LitroRouter` ended every resolve with `window.scrollTo(0, 0)`, including the
  first resolve after a document load. The browser restores the scroll position
  of a reloaded page before any script runs, so that call threw the restored
  position away and the reader came back at the top of the page. Measured on the
  docs site: scrolled to 901, reloaded, arrived at 0.

  The router now tells three moves apart, and only one of them scrolls:

  | move                                 | what happens                                                                           |
  | ------------------------------------ | -------------------------------------------------------------------------------------- |
  | a document load                      | nothing — the browser has already restored the position, or put a new entry at the top |
  | a link click, via `LitroRouter.go()` | scroll to the top of the new page, or to the hash target                               |
  | back or forward                      | the saved position for that page                                                       |

  A hash still wins on a fresh load, because a heading rendered inside a shadow
  root is one native fragment scrolling cannot reach. On a reload it does not:
  the restored position is where the reader was, and the hash is only where they
  first entered the page.

  Back and forward inside one document needed more than leaving the browser to
  it. The browser restores the offset while the page being left is still on
  screen, so a move back to a longer page was clamped to the shorter page's
  height — a return to 866 instead of 1100 on the server-rendered docs site. The
  router now remembers the offset of every page the reader has visited and
  re-applies it once the new page has rendered.

## 0.3.0

### Minor Changes

- 1f347da: Match a route with or without a trailing slash.

  `LitroRouter` built a `URLPattern` anchored to the exact pathname, so
  `/docs/getting-started/` matched no route at all:

  ```js
  const p = new URLPattern({ pathname: "/docs/:slug" });
  p.test({ pathname: "/docs/getting-started" }); // true
  p.test({ pathname: "/docs/getting-started/" }); // false
  ```

  Nothing threw. The router simply fell out of its loop without mounting
  anything, which is how a real docs site rendered every page blank at a
  trailing-slash URL: 200, every asset loaded, the whole document in the DOM,
  and a `:not(:defined) { visibility: hidden }` rule hiding it because the page
  component was never defined.

  The router now canonicalizes `location.pathname` before matching, and reports
  the canonical value to `onBeforeEnter`, so a page reads one stable pathname
  either way. The address bar is left alone: a static host already serves both
  forms, so rewriting the URL would make the same app behave differently under
  SSG and SSR.

  New export `normalizePathname`, also available on its own at
  `@beatzball/litro-router/path` — a dependency-free module a server bundle can
  import without pulling in this client-only entry:

  ```ts
  import { normalizePathname } from "@beatzball/litro-router/path";

  normalizePathname("/docs/a/"); // '/docs/a'
  normalizePathname("/"); // '/'
  ```

## 0.2.1

### Patch Changes

- 83c8d5a: Remove the `source` export condition so consumers always resolve the compiled
  output. Publishing `source` pointed installed apps at TypeScript that Vite does
  not transpile inside `node_modules`, which produced an unparseable client
  bundle on Vite 8. No API change.

## 0.2.0

### Minor Changes

- 16d2705: The router now sets a `data-litro-settled` attribute on the outlet element once the atomic page swap completes. Until that point, the visible content on an initial load is the SSR'd shell whose event handlers are not wired — interactions can land on a dead element. The attribute is the router's observable "current page element is live" signal; consumers (including e2e tests) can poll for it (`litro-outlet[data-litro-settled]`) before interacting with the page.

## 0.1.9

### Patch Changes

- fe81671: npm metadata: rewrite the package description and keywords to reflect that the router is framework-agnostic — it works with Lit, FAST, Elena, or plain custom elements, not just Lit.

## 0.1.8

### Patch Changes

- 56d6c72: Add built-in URLPattern fallback for browsers that lack the native API (Safari < 18.2 / iOS < 18.2), fixing white-screen rendering on those devices.

## 0.1.7

### Patch Changes

- 035912e: feat: screen reader announcements after SPA navigation via persistent `aria-live="polite"` region
- 035912e: fix: compare pathname + search in popstate guard to handle query-only navigations

## 0.1.6

### Patch Changes

- f8b1e6d: Phase 2: docs-ssr fullstack SSR site, LitroLink styles, router scroll-to-top, content plugin production fix

  - Scaffold `docs-ssr/` workspace — fullstack SSR replica of the docs site using shared `docs-content` and `docs-ui` packages
  - LitroLink: add `static override styles` with text-only inheritance (fixes double anchor point on CTA buttons)
  - LitroRouter: scroll to top after SPA page swap (unless hash fragment present)
  - Content plugin: embed absolute path fallback for production builds where `import.meta.url` resolves incorrectly after Rollup bundling
  - CLI: pass `PORT` env var alongside `--port` flag for reliable dev server port binding
  - Shared components: `?hidden` attribute pattern replaces structural ternaries for SSR hydration safety; `spaNav` prop enables SPA navigation in SSR contexts
  - Blog pages: strip duplicate h1 from markdown body (title already rendered from frontmatter)
  - Content negotiation: `Accept: application/json` returns pageData as JSON for client-side SPA data fetching
  - SSR preset: `ssrPreset()` required in nitro.config.ts for correct production output directory

## 0.1.5

### Patch Changes

- 619ec3c: feat(seo): inject seoHead and seoTitle from pageData into HTML shell

  Pages can now return `seoHead` (a string of meta/JSON-LD tags) and `seoTitle` from `definePageData()`. The framework extracts these at request time and injects them into the actual `<head>` element of the HTML response — not buried in the `__litro_data__` JSON blob.

  Also bumps the `h3` dependency to `>=1.15.6` to patch CVE GHSA-22cc-p3c6-wpvm.

  Also improves npm discoverability: updated descriptions and keywords for all three packages, and rewrote the framework README with a Hello World example, comparison table, and SEO section.

## 0.1.4

### Patch Changes

- 2456382: Add official documentation site and starlight recipe improvements

  **`@beatzball/litro`**

  - Add `LITRO_BASE_PATH` env var support in `create-page-handler.ts` — prefixes the `/_litro/app.js` script URL for sub-path deployments (e.g. GitHub Pages project sites at `owner.github.io/repo/`)
  - Fix Lit hydration mismatch on SSR'd pages: `LitroPage.connectedCallback()` now peeks at the `__litro_data__` script tag to set `serverData` before Lit's first render, without consuming the tag
  - Fix layout shift on navigation: `LitroOutlet.firstUpdated()` no longer eagerly clears SSR children — the router's atomic swap handles it

  **`@beatzball/litro-router`**

  - Atomic DOM swap in `_resolve()`: new element is appended hidden alongside old SSR content, waits for `updateComplete` + `requestAnimationFrame`, then old content is removed and new element revealed — eliminates blank flash and layout shift during navigation
  - `_lastPathname` guard prevents re-render on hash-only `popstate` events (TOC / fragment link clicks)

  **`@beatzball/create-litro`**

  - Starlight recipe: rename `sl-card`, `sl-card-grid`, `sl-badge`, `sl-tabs`, `sl-tab-item`, `sl-aside` → `litro-card`, `litro-card-grid`, `litro-badge`, `litro-tabs`, `litro-tab-item`, `litro-aside` to avoid collision with Shoelace's registered custom element names
  - Starlight recipe: integrate Shoelace (`@shoelace-style/shoelace`) — tree-shaken component imports in `app.ts`, icon assets at `/shoelace/assets/`, theme CSS at `/shoelace/themes/`; `sl-button` and `sl-icon-button` now available in all scaffolded starlight sites
  - Starlight recipe: `litro-card` improvements — equal-height cards via flex column, icon + title rendered inline side-by-side, new `iconSrc` prop for image-based icons
  - Starlight recipe: sticky header via `:host { position: sticky }` (works correctly across shadow DOM boundary); sticky TOC matching sidebar behaviour
  - Starlight recipe: theme script falls back to `prefers-color-scheme` when no localStorage preference is set
  - Add `docs/` workspace (`@beatzball/litro-docs`) — official Litro documentation site built on the starlight recipe, deployed to GitHub Pages via `.github/workflows/docs.yml`

## 0.1.3

### Patch Changes

- 78fdaf6: Fix hash-only navigation re-renders, shadow DOM scroll-to-hash, SSG preview, and routeMeta.head injection.

  **`@beatzball/litro-router`**

  - Hash-only `popstate` events (fragment/TOC links) no longer re-render the current page. `LitroRouter` now tracks `_lastPathname` and skips `_resolve()` when only the hash changes.
  - After mounting a component, if `location.hash` is set, the router waits for `updateComplete` then scrolls to the target element via `_scrollToHash()`. Heading elements inside shadow roots are located using `_findDeep()` recursive shadow DOM traversal — native `document.getElementById()` cannot cross shadow boundaries.

  **`@beatzball/litro`**

  - `createPageHandler` now forwards `routeMeta.head` to `buildShell()`. Previously, stylesheet links and inline scripts declared in `routeMeta.head` were silently dropped from the HTML `<head>`.
  - `litro preview` now serves SSG builds from `dist/static/` with a built-in Node.js static file server (clean-URL resolution, correct MIME types). Previously only SSR builds were handled and `litro preview` after an SSG build exited with "No production build found".
  - Fixed Node.js v22 DEP0190 deprecation: `spawn`/`spawnSync` calls with an args array and `shell: true` now join into a single command string.

## 0.1.2

### Patch Changes

- 76d3bc7: fix: client-side navigation links do not work on first load

  `<litro-link>` clicks were silently no-ops in scaffolded apps because of
  three compounding bugs.

  ***

  **Bug 1 — Empty route table on init** (`LitroOutlet`, `app.ts`)

  `app.ts` set `outlet.routes` inside a `DOMContentLoaded` callback (a
  macrotask). By that point Lit's first-update microtask had already fired,
  so `firstUpdated()` ran with `routes = []` and the router was initialised
  with no routes.

  _Fix — `LitroOutlet`_: Replace `@property({ type: Array }) routes` with a
  plain getter/setter. The setter calls `router.setRoutes()` directly when
  the router is already initialised, without going through Lit's render cycle
  (which would crash with "ChildPart has no parentNode" because
  `firstUpdated()` removes Lit's internal marker nodes to give the router
  ownership of the outlet's subtree).

  _Fix — `app.ts`_ (fullstack recipe template + playground): Set
  `outlet.routes` synchronously after imports rather than inside a
  `DOMContentLoaded` callback. Module scripts are deferred by the browser;
  by the time they execute the DOM is fully parsed and `<litro-outlet>` is
  present.

  ***

  **Bug 2 — Click handler never attached on SSR'd pages** (`LitroLink`)

  `@lit-labs/ssr` adds `defer-hydration` to custom elements inside shadow
  DOM. `@lit-labs/ssr-client` patches `LitElement.prototype.connectedCallback`
  to block Lit's update cycle when this attribute is present. A `@click`
  binding on the shadow `<a>` is a Lit binding — it is never attached until
  `defer-hydration` is removed, which only happens when the parent component
  hydrates. For page components that are never hydrated client-side (because
  the router replaces the SSR content before they load), `<litro-link>`
  elements inside them never receive a click handler.

  This is why the playground appeared to work: its home page has no
  `<litro-link>` elements. The fullstack generator template does, so clicks
  on the SSR'd page were silently ignored.

  _Fix_: Move the click handler from a `@click` binding on the shadow `<a>`
  to the HOST element via `addEventListener('click', ...)` registered in
  `connectedCallback()` (before `super.connectedCallback()`). The host
  listener runs in `LitroLink`'s own `connectedCallback` override, which
  executes before the `@lit-labs/ssr-client` patch checks for
  `defer-hydration`. This ensures the handler is active immediately after the
  element connects to the DOM, even for SSR'd elements on first load.

  The shadow `<a>` is kept without a `@click` binding — it exists for
  progressive enhancement (no-JS navigation) and accessibility (cursor,
  focus, keyboard navigation).

  ***

  **Bug 3 — `_resolve()` race condition** (`LitroRouter`)

  `setRoutes()` calls `_resolve()` immediately for the current URL. If the
  user clicks a link before that initial `_resolve()` completes (e.g. while
  the page action's dynamic import is in flight), a second `_resolve()` call
  starts concurrently. If the first call (for `/`) completes after the second
  (for `/blog`), it overwrites the blog page with the home page.

  _Fix_: Add a `_resolveToken` monotonic counter. Each `_resolve()` call
  captures its own token at the start and checks it after every `await`. If
  the token has advanced, a newer navigation superseded this one and the call
  returns without touching the DOM.

  ***

  **Bug 4 — `@property()` decorators silently dropped by esbuild TC39 transform** (`LitroLink`)

  esbuild 0.21+ uses the TC39 Stage 3 decorator transform. In that mode,
  Lit's `@property()` decorator only handles `accessor` fields; applied to a
  plain field (`href = ''`) it is silently not applied. As a result `href`,
  `target`, and `rel` were absent from `observedAttributes`, so
  `attributeChangedCallback` was never called during element upgrade, leaving
  `this.href = ''` forever regardless of what the HTML attribute said.

  _Fix_: Replace the three `@property()` field decorators with a
  `static override properties = { href, target, rel }` declaration. Lit reads
  this static field at class-finalization time via `finalize()`, which runs
  before the element is defined in `customElements`, ensuring the properties
  are correctly registered in `observedAttributes`.

  ***

  Adds a new `LitroOutlet.test.ts` test file (6 tests) covering the
  synchronous and late-assignment code paths, the setter guard, SSR child
  clearing, and the `LitroRouter` constructor call.

  Updates `LitroLink.test.ts` (12 tests) to dispatch real `MouseEvent`s on
  the host element (exercising the `addEventListener` path) rather than
  calling the private handler directly by name.

  ***

  **Template fix — `@state() declare serverData` incompatible with jiti/SSG**

  The fullstack recipe template used `@state() declare serverData: T | null` to
  narrow the `serverData: unknown` type inherited from `LitroPage`. The `declare`
  modifier emits no runtime code, but jiti's oxc-transform (used in SSG mode to
  load page files) throws "Fields with the 'declare' modifier cannot be
  initialized here" under TC39 Stage 3 decorator mode.

  _Fix_: Remove `@state() declare serverData` from both page templates. Use a
  local type cast in `render()` instead: `const data = this.serverData as T | null`.
  The property is already reactive (declared as `@state() serverData = null` in
  `LitroPage`). Updated `LitroPage.ts` JSDoc and `DECISIONS.md` to document this
  pattern and warn against `declare` fields in subclasses.

## 0.1.1

### Patch Changes

- 6a8da0e: Update all README references to use `@beatzball` scoped package names following the rename in v0.1.0. Fixes install commands, `pnpm --filter` flags, `npm create` commands, and import paths.

## 0.1.0

### Minor Changes

- 618a9b8: Rename all packages to `@beatzball` scope. The unscoped `litro` package was blocked by npm's name-similarity protection (too close to `lit`, `listr`, etc.). All three packages are now published under the `@beatzball` org scope:

  - `litro` → `@beatzball/litro`
  - `litro-router` → `@beatzball/litro-router`
  - `create-litro` → `@beatzball/create-litro`

  The previously published unscoped `litro-router@0.0.2` and `create-litro@0.0.2` are deprecated on npm with a redirect notice.

## 0.0.2

### Patch Changes

- 4552934: Add `license`, `repository`, and `publishConfig` fields to all published packages; configure Changesets for automated version management, per-package changelogs, and npm publishing via GitHub Actions.

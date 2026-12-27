# Nitro server rules

Nitro reads some configuration before any `build:before` hook runs. Server
Actions and page data both cross a trust or parsing boundary.

### NITRO-001 — Framework RPC routes are static `handlers` entries

The Server Actions route (`/__litro/action/:id`) and the agent route
(`/__litro/agent/:agent/:session`) are declared in the app's `nitro.config.ts`
`handlers` array. Do not push them into `nitro.options.handlers` from a hook.

**Why:** the dev server reads handler config before `build:before` fires. A
route added in that hook never reaches `litro dev`.

**Check:** `playground/nitro.config.ts` declares both routes and explains why. A
404 on the endpoint in dev only means the route was added dynamically.

### NITRO-002 — `server/plugins/litro-actions.ts` is committed

Apps that use Server Actions track `server/plugins/litro-actions.ts` in git.
Its content is the same as the source the actions plugin generates.

**Why:** Nitro scans `server/plugins/` when `createNitro` runs, before
`build:before`. If the file is generated in that hook, a fresh checkout boots
without it, and `actionUrl()` on server exports is never stamped.

**Check:** `git ls-files | grep server/plugins/litro-actions.ts` lists
`playground`, `playground-elena` and the fullstack recipe template. The comment
at the top of `packages/framework/src/plugins/actions.ts` describes it.

### NITRO-003 — Generated files inside the source dir use content-compared writes

Code that writes a generated file inside Nitro's watched source directory writes
only when the content changed.

**Why:** every write triggers a Nitro dev reload, and the reload regenerates the
file. An unconditional write reloads `litro dev` forever.

**Check:** `writeIfChanged` in `packages/framework/src/plugins/pages.ts` and
`writeStub` in `packages/framework/src/plugins/actions.ts`. A dev server that
reloads with no edits means an unconditional write.

### NITRO-004 — Server Actions use seroval JSON mode only

Serialize action values with `toJSON`/`fromJSON` (and the `toCrossJSON` pair for
streams). Never use seroval's `serialize`/`deserialize`.

**Why:** the server deserializes input sent by any client. The
`serialize`/`deserialize` pair builds and evaluates JavaScript, so hostile input
would become code execution.

**Check:** the import in `packages/framework/src/actions/serialize.ts`. Any other
seroval function in `packages/framework/src/actions/` is the bug.

### NITRO-005 — The action id hash is a frozen wire contract

Do not change how `hashActionId` builds an id: the first 12 hex characters of
`sha256(relPath + '#' + exportName)`, where `relPath` is root-relative, uses
POSIX separators and has no extension.

**Why:** client stubs and server handlers are built separately and must compute
the same id. A change breaks every deployed client that still holds the old ids.

**Check:** the inline snapshot `63b4b61acbab` in
`packages/framework/src/actions/__tests__/hash.test.ts` fails if it changes.

### NITRO-006 — Page data must never close its own `<script>` tag

Server-only fields that hold HTML (`seoHead`, `seoTitle`, `bodyScript`) are
removed before page data is serialized into `__litro_data__`. The shell also
writes the `<` of every `<!--`, `<script` and `</script` in the JSON as `\u003c`.
Do the same in any other code that writes JSON into a script element.

**Why:** the data sits inside `<script type="application/json">`. A `</script>`
inside it, for example from a JSON-LD block, ends the element early. The rest of
the JSON shows as page text and `getServerData()` returns null. A `<script`
after a `<!--` does the opposite: the real `</script>` no longer closes the
element, and the page is blank.

**Check:** the destructuring in `packages/framework/src/runtime/create-page-handler.ts`
and the `replace` in `packages/framework/src/runtime/shell.ts`. Do not remove
either. Do not add per-field stripping for other fields; the escape covers them.
`packages/framework/src/runtime/__tests__/page-data-script.test.ts` runs the
result through an HTML parser.

### NITRO-007 — The dev Vite watcher ignores `.nitro` and `.litro`

`litroViteDevConfig()` keeps `server.watch.ignored` set to
`['**/.nitro/**', '**/.litro/**']`.

**Why:** Nitro rewrites its types folder on every dev reload. In Nitro v3 that is
`node_modules/.nitro/`, which Vite does not watch anyway; an app that sets
`buildDir` can still put it in `.nitro/`, and `.litro/` holds session files. Vite
treats a change to a tracked tsconfig as a reason to clear its cache and force a
full browser reload. Pages then reload in the middle of tests.

**Check:** `packages/framework/src/runtime/vite-dev.ts`. Random full reloads in
`litro dev` point here first.

### NITRO-008 — The dev process guard ignores both `ECONNRESET` and `EPIPE`

The `uncaughtException` guard that `litro dev` installs returns early for both
error codes.

**Why:** a browser that aborts a stream mid-response raises `EPIPE`. That is
routine with live-source dev. Without the guard the dev server exits, and every
later e2e test fails with `ERR_EMPTY_RESPONSE` and then `ECONNREFUSED`.

**Check:** `packages/framework/src/cli/index.ts`. A run of connection-refused
failures after one test means the server died, not that the specs are wrong.

### NITRO-009 — The page scan refuses two files that derive the same component tag

`buildRoutes` in `packages/framework/src/plugins/pages.ts` is the only place
that turns scanned page files into routes, and it calls
`assertUniqueComponentTags` before either generator emits a `componentTag`. The
error names the tag and every page file that claims it, root-relative and
sorted.

**Why:** component tags are filename-derived and the page manifest imports every
page statically, so two pages with one tag both call `customElements.define()`
at module evaluation. The server exits with "the name has already been used with
this registry" before any request is served, and `/` goes down with `/home`. In
a static build the prerenderer gets the same error on every route, renders
nothing, and still exits 0. The known pair is `pages/index.ts` (special-cased to
`page-home`) next to `pages/home.ts`. The real cure, renaming the root index tag
to `page-index`, is a breaking change deferred to the next major, because
`page-home` is hand-written in every recipe, app, e2e spec and the docs; an
upgraded app would show a blank page with a 200. Until then, this check is the
whole fix, and issue 233 stays open.

**Check:** `packages/framework/src/plugins/__tests__/duplicate-component-tag.test.ts`.
Do not add a second check in `generateManifestModule` or `generateClientRoutes`,
and do not change `fileToComponentTag` to avoid the collision.

### NITRO-010 — The dev Vite watcher uses neither fsevents nor polling on macOS

`litroViteDevConfig()` sets `useFsEvents: false` and `usePolling: false` in
`server.watch` on macOS. Keep both, and set neither on other systems.

**Why:** Vite runs inside Nitro's dev worker thread, and Nitro terminates that
worker on every rebuild. Terminating a thread with an open fsevents watcher
aborts the process with SIGABRT, so `litro dev` died on the first edit after a
page load. With `useFsEvents: false` alone, the watcher falls back to polling on
macOS, which cost 20% of a CPU core on the docs site while idle. On other
systems an inline `usePolling` would override the app's own `vite.config.ts`.

**Check:** `packages/framework/src/runtime/__tests__/vite-dev.test.ts`. CI runs
it on Linux, which has no fsevents, so run that file on a Mac before you change
the watcher options or bump Vite.
### NITRO-011 — The server bundle never lands in the public folder

Output folders are decided in `packages/framework/src/config/output-dirs.ts`,
after Nitro has resolved the target. Do not add a fixed `output` for a target
anywhere else, and do not remove the `keepServerPrivate()` call from
`pagesPlugin`.

**Why:** a preset function runs before Nitro knows the target, so its
`output.dir: 'dist/server'` overrode the host's own folders. Netlify publishes
`dist`, so the server bundle and its source maps were public there. Nitro also
empties `output.dir` and `output.publicDir` before it copies the assets, which
deleted `dist/client` on Netlify, and deleted the last build on every
`litro dev` start. All of these builds exit 0.

Compare with the folder the host publishes, not with `output.publicDir`: with a
`baseURL` of `/shop/`, that is `dist/shop`, and Netlify publishes `dist`.

`stageAssets()` moves the client build to `node_modules/.litro/assets/` when
Nitro is about to delete it. Read its folder from `nitro.options.publicAssets`,
never as a fixed `dist/client`.

**Check:** `packages/framework/src/config/__tests__/output-dirs.test.ts` runs
Nitro's own config loading and `prepare()` for every target the docs name.
### NITRO-012 — A plugin cannot add prerender routes in `build:before`

Do not push into `nitro.options.prerender.routes` from a `build:before` hook.
Page paths reach the prerenderer through `takePrerenderRoutes()`
(`packages/framework/src/runtime/prerender-routes.ts`), which the page handler
sends in the `x-nitro-prerender` header of the first page.

**Why:** `nitro build` copies `prerender.routes` first, then creates a second
Nitro instance to render with, and runs `build:before` on that one. The pages
render in a worker thread, so a global does not reach the build either: the
result crosses in `litro-prerender.json` in the build folder. A route
added there is never read. `generateRoutes()` worked that way for months: the
build logged the right paths, and wrote only the ones a link pointed to. An
explicit `prerender.routes` list also replaces Nitro's default start at `/`, so
`staticSiteModule` always adds `/`.

**Check:** `packages/framework/src/plugins/__tests__/ssg-prerender.test.ts` runs
a real prerender and looks for the files.

### NITRO-013 — The old dev worker drains, so an edit does not stop the server

`pagesPlugin` sets `devServer.drain` under `litro dev`, unless the app chose a
value. Do not remove it.

**Why:** without it, Nitro v3 closes the old worker before it starts the new
one. Every open page holds a WebSocket to Vite's dev client, and the close waits
about 2.5 seconds for it. All requests wait too, so each edit took 2.8 seconds
to show. With `drain` it takes about 0.3 seconds.

**Check:** `packages/framework/src/plugins/__tests__/pages-dev-reload.test.ts`
covers the setting. For the time itself, open a page under `litro dev`, edit its
file, and watch the page.

### NITRO-014 — A server build listens for `error` on stdout and stderr

`pagesPlugin` adds `runtime/ignore-closed-output.ts` to every build whose Nitro
entry runs as its own server process. Do not remove it, and do not add it for
other entries or for `litro dev`.

**Why:** Nitro logs an `uncaughtException` with `console.error`. When the pipe
behind stderr is closed, that write fails and is the next `uncaughtException`.
The server then loops at 100% CPU. The message that srvx prints on SIGTERM starts
the loop, so only SIGKILL ended the process. The preset name does not tell which
entry a build uses: `heroku` and others are `node-server` under another name.

**Check:** `packages/framework/src/runtime/__tests__/ignore-closed-output.test.ts`
closes the pipes of a real server. srvx handles no signals when `CI` or `TEST` is
set, so such a test must clear both, or it passes without the fix.

# @beatzball/litro-agent

## 0.9.0

### Minor Changes

- df3e907: The agent layer runs on Nitro v3 and h3 v2. It needs `@beatzball/litro` 0.20 and the `nitro` package in place of `nitropack`; see https://litro.dev/docs/upgrading-to-nitro-v3. Node.js 22.22.0 is the new minimum.

  - Only `litro dev` counts as a development server now. If you start an MCP route with `nitro dev` itself, set `LITRO_MCP_LOCAL=1` or a token.
  - An error that the MCP SDK answers by itself, such as a body that is not JSON, still carries the CORS headers, so a browser can read it.

### Patch Changes

- Updated dependencies [df3e907]
  - @beatzball/litro@0.20.0

## 0.8.0

### Minor Changes

- 58e9a63: The Anthropic provider now uses prompt caching, so the instructions, tools and earlier messages that every call resends are billed at the cached rate when Claude has seen them recently. Set `cache: false` to turn it off, for example for an endpoint that rejects `cache_control`.

  Token usage now has `cacheReadTokens` and `cacheWriteTokens`, and spans have `gen_ai.usage.cache_read.input_tokens` and `gen_ai.usage.cache_creation.input_tokens`. `inputTokens` counts the whole prompt, cached tokens included.

- e681dc3: The Anthropic provider now reads why an answer stopped.

  - A tool no longer runs from an answer that was refused or cut off. Tool calls start when the answer ends with a request to run them, not while it is still streaming.
  - A refusal, a cut-off answer, a dropped connection or an unknown stop reason ends the turn with an `error` event that carries a `code`: `refusal`, `max_tokens`, `context_window`, `incomplete` or `unexpected_stop`. Before, most of these ended the turn as if it had succeeded.
  - A refused turn is left out of later requests, and so is an assistant message with no text. Text that was cut off stays in the conversation.
  - Claude's thinking blocks go back unchanged with the tool results of the same turn. They are never stored, streamed or traced.
  - `maxTokens` defaults to 16000 instead of 4096, because current Claude models count thinking toward it.

  `ProviderErrorCode` and `ProviderUsage` are new exported types. The new fields on `ProviderEvent` and `ChatMessage` are optional, so a custom provider needs no change.

- f3adb18: The OpenAI-compatible provider now reads why an answer stopped, as the Anthropic provider does.

  - A tool no longer runs from an answer that was cut off (`length`) or stopped by a content filter (`content_filter`).
  - These answers, a dropped connection and an unknown finish reason end the turn with an `error` event that carries a `code`. Before, most of them ended the turn as if it had succeeded.
  - A `[DONE]` with no finish reason, and a tool call that ends with `stop`, still count as complete, because some servers send them.

### Patch Changes

- 85785b3: The README sample uses a current Claude model, `claude-sonnet-5-6`. Comments no longer say that the default session store syncs every event to the disk; it does not, and its behavior has not changed.
- 5d775e2: A turn in a long session starts faster. The runtime now reads only the messages of the session log, not every text delta and rendered card. In a 500-turn session the read is about 14 times faster with the SQLite store, where it blocks the server, and about 4 times faster with the file store.

  `SessionStore.read` takes an optional third argument, `{ kinds }`. A custom store that ignores it keeps working, and stored sessions need no change.

- Updated dependencies [6115f19]
- Updated dependencies [9db0ba5]
- Updated dependencies [4c6fe2a]
- Updated dependencies [1058272]
- Updated dependencies [c27b7d5]
- Updated dependencies [a864eac]
- Updated dependencies [a87cbe1]
- Updated dependencies [8afc2c1]
- Updated dependencies [7eb8134]
- Updated dependencies [d5f4100]
  - @beatzball/litro@0.19.0

## 0.7.5

### Patch Changes

- 7e04968: Security fix for agent UI with the FAST adapter: `ui()` now makes sure that a component's values are escaped in the server-rendered HTML, also when the app made the FAST renderer itself. Before, text from a user or a model in a component's attribute could become markup. This needs the `@beatzball/litro` release that has the matching FAST fix. With an older one, `ui()` throws an error that asks you to update. The Lit renderer was not affected.
- 3681ca1: Move to parse5 8.1.1, which fixes a crash on malformed input (GHSA-wp8c-jm64-5g84).
- Updated dependencies [3681ca1]
- Updated dependencies [fb77a22]
- Updated dependencies [d5691e0]
- Updated dependencies [ee47266]
- Updated dependencies [f14abbe]
  - @beatzball/litro@0.18.2

## 0.7.4

### Patch Changes

- 0e4b7b7: Pass the guarded HTTP request to MCP tool contexts and support an optional per-agent session store. Stdio tools continue to receive no request. Agents can now use validated HTTP identity in tools and isolate their durable history from other agents.
- Updated dependencies [86b0407]
  - @beatzball/litro@0.18.1

## 0.7.3

### Patch Changes

- Updated dependencies [bade93f]
- Updated dependencies [4056e98]
  - @beatzball/litro@0.18.0

## 0.7.2

### Patch Changes

- 3fef4a0: Publish only `dist` and the changelog, without compiled tests. The tarball no longer carries sources, tests, vitest config or `tsconfig.tsbuildinfo`: 352 files and 1.75 MB unpacked become 140 files and 0.51 MB.
- Updated dependencies [3fef4a0]
- Updated dependencies [cf4f575]
  - @beatzball/litro@0.17.5

## 0.7.1

### Patch Changes

- 95b6336: Raise the `@modelcontextprotocol/sdk` optional peer dependency range from
  `^1.30.0` to `^1.31.0`, so an app that opts into the MCP server starts from a
  release patched against GHSA-6qxp-vccf-f47h (High, CVSS 7.5), where an OAuth
  client could send credentials to an authorization server chosen by the MCP
  server.
- Updated dependencies [95b6336]
  - @beatzball/litro@0.17.3

## 0.7.0

### Minor Changes

- 49c281a: Serve an agent's tools and `ui://` apps over MCP Streamable HTTP, as a Nitro route.

  The same server phase 1 put behind stdio now also answers over HTTP at
  `/__litro/mcp/:agent`. One URL per agent, and one new subpath,
  `@beatzball/litro-agent/mcp-handler`, that the agents plugin's generated
  `server/stubs/mcp-handler.ts` feeds the build-time manifest into. A project turns
  it on with two static handler entries in `nitro.config.ts` — POST for the
  JSON-RPC channel, OPTIONS for the CORS preflight.

  The gates, in order: `Origin` must be allowlisted when it is present (absent is
  allowed, because a host that is not a browser sends none), then a static
  `Authorization: Bearer` token compared in constant time, then the agent's own
  `access(event)` guard. No wildcard CORS is ever sent. A build that is neither
  marked local nor given a token **refuses to start**, and says which environment
  variable to set; `litro dev` needs neither.

  `LITRO_MCP_TOKEN`, `LITRO_MCP_LOCAL`, `LITRO_MCP_ORIGINS` and
  `LITRO_MCP_APPS_DIR` configure it. The route is stateless — no session id is
  issued or validated — so it works wherever Nitro deploys to more than one
  instance, and a client that disconnects mid-call closes its transport instead of
  leaking one.

### Patch Changes

- Updated dependencies [4cdba19]
  - @beatzball/litro@0.17.1

## 0.6.0

### Minor Changes

- bfe941d: Add an MCP server behind a new `./mcp-server` subpath: one agent's tools, and
  the `ui://` documents `litro mcp-app build` packed, in front of an MCP host over
  stdio.

  - `tools/list` from the agent's tools, with `inputSchema` from the tool's
    Standard Schema and `_meta.ui.resourceUri` for a tool that names an app.
  - `tools/call` validates through the tool's schema, executes, drains a generator
    to its final value, and answers with text in `content` and data in
    `structuredContent`. A `UIResult`'s `html` is never sent; the `ui://` document
    is the view.
  - `resources/list` and `resources/read` from `manifest.json`, bytes untouched. A
    uri from a request is looked up in that manifest or refused, and never becomes
    a file path.
  - Result hygiene: a non-object result is wrapped under one key (the SDK rejects a
    non-record `structuredContent`), a result over 1 MiB is truncated with a marker
    and the real size logged, a call has a 30s timeout, and a tool that throws
    answers `isError: true` rather than a protocol error. An unknown tool and
    invalid arguments are protocol errors, as the specification groups them.
  - New optional `app` field on `defineTool`, naming a `manifest.json` entry or a
    literal `ui://` address, with optional `visibility`. An app the manifest does
    not list is a startup failure. The chat loop ignores the field.
  - `@modelcontextprotocol/sdk` is an **optional peer dependency**. A project that
    does not serve MCP is unaffected; one that does gets an actionable message
    naming the package when it is missing.

  The pure half of a tool call — look up, validate, execute, drain, split a
  `UIResult` — moves to one function that the chat loop and the server both call.
  Every store append, its order, and every span stay in the loop.

  `serveMcpStdio` reports when its host disconnects, so the caller can shut down
  rather than leaving a process behind.

  Streamable HTTP, auth, progress notifications and `outputSchema` are later
  phases.

### Patch Changes

- Updated dependencies [bfe941d]
- Updated dependencies [1f347da]
  - @beatzball/litro@0.17.0

## 0.5.0

### Minor Changes

- 4d55cba: `defineMcpApp` accepts `domain` and writes it to `_meta.ui.domain` in the resource descriptor. It asks the host for a dedicated sandbox origin — for an OAuth callback, a CORS policy, or an API key allowlist. The MCP Apps spec leaves the format to each host, so the value is carried through unchanged; a value that is not a non-empty string fails at `defineMcpApp` with a clear message.
- 9330114: Agent tools now reach the provider with a real JSON Schema for their input. When a tool's Standard Schema vendor implements the Standard JSON Schema converter (`~standard.jsonSchema.input`), the loop sends that schema, so the model sees field names, types and required fields. A vendor without a converter, a converter that throws, or a result that is not an object schema still sends `{ type: 'object' }`, as before.

### Patch Changes

- 656a061: MCP App bridge: `window.litroMcp.callTool()` and `readResource()` now reject after 30 seconds when the host does not answer, instead of staying pending forever. The error is a `TimeoutError` whose message names the method, and a late answer is ignored. Pass `{ timeoutMs }` as the last argument to change it per call; `0` waits forever. `callTool(name, args)` works as before. The `ui/initialize` handshake has no timeout.

## 0.4.0

### Minor Changes

- bf8b54e: `runtime` and `apply` are parsed at build time, and a replaced fill step says so

  Both are browser source as a STRING, so nothing type-checks them, nothing
  lints them, and a typo is invisible until the document is inside a host —
  where a `SyntaxError` kills the whole script tag and the view never fills, with
  no error anyone sees and a build that reported success.

  `buildMcpAppDocument` now compiles both with `node:vm` and refuses source that
  does not parse. It is a PARSE, NOT AN EXECUTION: no author code runs at build
  time. `apply` is wrapped in parentheses first, since it is inlined as the
  right-hand side of an assignment and has to be an expression.

  It cannot tell you the code is correct, and it cannot tell you the code is
  safe. `runtime` and `apply` are trusted author code by design.

  Separately, a `runtime` that assigns `litroMcpApply` now prints a warning. That
  assignment REPLACES the bridge's default fill step — the one that refuses
  `innerHTML`, `srcdoc` and `on*` in a tool result — and it does so without the
  app ever declaring an `apply`. A custom `apply` makes the same choice but
  declares itself by existing; this route did not. A warning rather than an
  error, because replacing the fill step is a legitimate thing to want.

  The check is a text match, and it says so: it finds the name in assignment
  position however it is reached — `window.`, `globalThis.`, `self.`, a local
  alias, bracket notation, `??=` — and strips comments first. A string that
  mentions the name still warns, and `Object.assign(window, { litroMcpApply })`
  does not. Both gaps are documented rather than implied away.

- 5c09b18: MCP Apps: `uri` is now optional in `defineMcpApp()`

  `buildMcpAppDocument(app, { uri })` takes a fallback address, which is what
  lets `litro mcp-app build` derive one — package name as the authority, file
  path as the path. An app that declares
  its own `uri` keeps it — the config wins over the fallback — so no existing app
  needs an edit.

  Code that **reads** the config may. `MCP_APP_CONFIG` is exported, and
  `app[MCP_APP_CONFIG].uri` is now typed `string | undefined` — so assigning it
  to a `string` no longer type-checks — and it is `undefined` at runtime for an
  app whose address is derived. Read `descriptor.uri` from the result of
  `buildMcpAppDocument()` instead, or `uri` from the built `.json` descriptor or
  `manifest.json`; those always hold the resolved address.

  URI validation moved from `defineMcpApp()` to `buildMcpAppDocument()`. An
  absent `uri` is only an error once it is known that no fallback is coming, and
  `defineMcpApp()` cannot know that. A malformed one is still rejected, and now
  a path-derived address is held to the same standard as a hand-written one.

  Calling `buildMcpAppDocument()` standalone is unchanged: with no file there is
  nothing to derive from, so it throws unless the config carries a `uri` or one
  is passed in.

### Patch Changes

- Updated dependencies [5c09b18]
  - @beatzball/litro@0.16.0

## 0.3.0

### Minor Changes

- df9971f: Add `@beatzball/litro-agent/mcp-app` — packages a Litro component as an MCP Apps `ui://` resource.

  `defineMcpApp()` declares the app; `buildMcpAppDocument()` server-renders the shell and returns one self-contained HTML5 document plus the `resources/*` descriptor (`text/html;profile=mcp-app`, nested `_meta.ui`).

  A `ui://` resource is a static, cached, data-free template — hosts prefetch it and reuse it across tool calls — so the shell is rendered with no data, and the inlined bridge fills it from `structuredContent` when `ui/notifications/tool-result` arrives after the `ui/initialize` handshake. The bridge also answers `ping` and `ui/resource-teardown`, reports its size so a flexible-height host can fit it, and exposes `window.litroMcp.callTool()`.

  The default fill step refuses scripting sinks (`on*`, `innerHTML`, `outerHTML`, `srcdoc`, `src`, `href`, `style`, …) and reports what it refused. `structuredContent` is server JSON and the host's default CSP permits inline event handlers, so a plain `Object.assign` onto the element would let a tool result execute code holding `window.litroMcp.callTool`.

  The descriptor carries `name` as well as `uri` — the base MCP `Resource` type requires both, and a server forwarding the descriptor into `resources/list` would otherwise emit an invalid entry.

  Packing fails if the document would load anything from outside itself, because the host's default CSP is `default-src 'none'` and such a fetch fails silently inside the iframe.

  Works with the Lit and FAST renderers — the packager routes through `ui()`, so it follows `LITRO_ADAPTER`. Elena is not supported, because `ui()` does not support it yet.

### Patch Changes

- a9345f4: `fileSessionStore` no longer breaks permanently when its session directory disappears, and can be pointed elsewhere with `LITRO_AGENT_SESSIONS_DIR`.

  The store creates `.litro/sessions` once and caches that result for the life of the process. If the directory was then removed — a cleanup script, a log rotation, a tmpfs reaper — every later `append` failed with `ENOENT` forever and the agent endpoint returned a 500 error event on every turn until the server restarted. It now recreates the directory and retries the append once.

  `LITRO_AGENT_SESSIONS_DIR` overrides the default directory (an explicit `fileSessionStore({ dir })` still wins). It exists for the case where two servers run against the same project directory and must not share session state.

- Updated dependencies [df9971f]
  - @beatzball/litro@0.15.0

## 0.2.2

### Patch Changes

- Updated dependencies [15c112d]
  - @beatzball/litro@0.14.0

## 0.2.1

### Patch Changes

- 83c8d5a: Remove the `source` export condition so consumers always resolve the compiled
  output. Publishing `source` pointed installed apps at TypeScript that Vite does
  not transpile inside `node_modules`, which produced an unparseable client
  bundle on Vite 8. No API change.
- Updated dependencies [83c8d5a]
  - @beatzball/litro@0.13.1

## 0.2.0

### Minor Changes

- 040f4b6: ## OpenTelemetry GenAI spans

  Add OpenTelemetry GenAI spans (v0.1 milestone, item 1).

  Agent turns now emit spans following the OpenTelemetry GenAI semantic
  conventions: `invoke_agent <agent>` per turn, `chat <model>` per provider
  round, and `execute_tool <tool>` per tool call. Tool spans are parented to
  the turn rather than to the chat round that dispatched them, so a tool run
  reads as a sibling of the model call, not a child of it.

  Telemetry is opt-in and off by default. Configure it in `agents/_config.ts`:

  ```ts
  import * as otel from "@opentelemetry/api";
  import { defineAgentConfig } from "@beatzball/litro-agent";
  import { otelTracer } from "@beatzball/litro-agent/telemetry";

  export default defineAgentConfig({
    telemetry: { tracer: otelTracer(otel) },
  });
  ```

  The package takes no dependency on `@opentelemetry/api` — the namespace is
  passed in, so the runtime always uses the same api singleton the app
  registered its SDK against. Any object matching the exported `AgentTracer`
  interface works just as well. With no tracer configured every span hook
  short-circuits to a shared no-op before building any attributes.

  Prompt, completion and tool payloads are NOT recorded unless
  `captureContent: true` is set, matching the semantic conventions' opt-in
  stance on content capture. A `UIResult`'s `html` is never recorded even
  then — the rule that keeps rendered markup out of the model channel now
  also keeps it out of traces. Span errors carry a semconv `error.type` and
  a message, never a stack.

  Also additive, in support of the above:

  - `Provider` gains an optional `info: { system, model }` used for
    `gen_ai.provider.name` / `gen_ai.request.model`; the built-in
    openai-compatible, anthropic and scripted providers populate it, and the
    attributes are omitted entirely for a provider that does not.
  - `openaiCompatible()` accepts a `system` option so an adapter pointed at a
    non-OpenAI compatible endpoint (Ollama, vLLM, ...) is not mislabelled in
    traces.
  - The turn loop now reads the `done` provider event's `usage` field, which
    was previously accepted by the type and discarded. Token counts appear
    per round on `chat` spans and summed on the `invoke_agent` span.

  No behaviour changes: the session log, the NDJSON wire stream, and the
  event sequence are byte-identical whether telemetry is on or off.

  ## `node:sqlite` session store

  Add a `node:sqlite` session store with a cross-instance turn lease (v0.1
  milestone, item 2).

  `@beatzball/litro-agent/sessions/sqlite` is an alternative to the default
  JSONL store, for apps running more than one instance:

  ```ts
  // agents/_config.ts
  import { defineAgentConfig } from "@beatzball/litro-agent";
  import { sqliteSessionStore } from "@beatzball/litro-agent/sessions/sqlite";

  export default defineAgentConfig({
    sessions: sqliteSessionStore({ path: ".litro/sessions.db" }),
  });
  ```

  What it adds over the JSONL store:

  - **Crash-safe sequence numbers.** `seq` is computed as `MAX(seq)+1` inside
    the same `BEGIN IMMEDIATE` transaction as the insert, so there is no
    in-memory counter to lose on restart and two writers can never mint the
    same seq. WAL mode lets replays and live tails read while a turn appends;
    `synchronous = FULL` keeps the durability promise that makes
    append-before-wire meaningful.
  - **A real turn lease.** `SessionStore` gains two OPTIONAL methods,
    `acquireLease` and `isLeased`. A store that implements them upgrades the
    runtime's per-process turn lock to a cross-instance one — without it, two
    app instances each pass their own local check and run concurrent turns on
    one session. The holder renews on a heartbeat; losing the lease stops the
    heartbeat but never aborts an in-flight turn, per the durability
    contract. A lease only lapses if an instance stalls or dies for a full
    TTL, at which point another instance may recover the session.
  - **A store-poll live tail.** A `GET` that reconnects while the turn is
    running on a DIFFERENT instance cannot reach that instance's in-process
    broadcast, so it polls the store instead — checking the lease before each
    drain, so a turn that ends between two polls is never truncated. Without
    this, multi-instance would be a half-claim: the lock would be honest but
    reconnects would silently return a partial log.

  Requires **Node 22.5+** (`node:sqlite`), which is why it lives behind its
  own subpath and is never in the default import graph — the package's
  `engines` range still admits Node 20, where the default JSONL store
  continues to work unchanged. Node prints its own `ExperimentalWarning` for
  `node:sqlite`.

  Known limitations, deliberate for this milestone: `DatabaseSync` is
  synchronous, so an append briefly blocks the event loop (correctness first,
  matching the JSONL store's fsync-per-append); and the default
  `fileSessionStore` implements no lease, so it stays single-instance exactly
  as before — nothing about existing deployments changes.

## 0.1.1

### Patch Changes

- e576f80: Bump `nitropack` from `^2.13.1` to `^2.13.4`, resolving Medium-severity advisories GHSA-5w89-w975-hf9q and GHSA-9phm-9p8f-hw5m.
- fbcbe21: Session store hygiene: `fileSessionStore` no longer pays a `mkdir` syscall on every single `append()` call (cached once per store instance, with retry-on-failure preserved), and its internal per-session promise-chain registry now drops an entry once it settles and nothing has chained onto it since, instead of retaining one for every distinct session id for the lifetime of the process.
- Updated dependencies [141513a]
- Updated dependencies [e576f80]
- Updated dependencies [16d2705]
  - @beatzball/litro@0.13.0

## 0.1.0

### Minor Changes

- 97e80be: Initial release: filesystem-first agent layer for Litro apps. `agents/<name>/` directories become durable session endpoints (`POST|GET /__litro/agent/:agent/:session`) streaming NDJSON session events. Tools (`defineTool`, Standard Schema input) can return `UIResult`s — server-rendered design-system components (Lit DSD or FAST) whose `data` is what the model observes while the HTML streams to the surface. Includes openai-compatible, anthropic, and scripted providers; JSONL session store with reconnect/replay (`resume(fromSeq)`); browser client with `hydrateUIResult`; Nitro build plugin following the Server Actions wiring pattern.

### Patch Changes

- Updated dependencies [97e80be]
  - @beatzball/litro@0.12.0

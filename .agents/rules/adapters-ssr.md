# Adapters and SSR rules

Lit, FAST and Elena each render on the server in a different way. A line that
works in one adapter's template can render wrong in another, and most of these
failures build green.

### SSR-001 — Elena props must be lowercase

Every name in an Elena component's `static props` array is lowercase. Attribute
names in templates are lowercase too.

**Why:** HTML parsers lowercase attribute names. Elena's `observedAttributes`
returns the prop names exactly as written, so a prop named `currentSlug` never
matches the parsed `currentslug` attribute. `attributeChangedCallback` never
fires and the prop stays at its default. Nothing reports an error.

**Check:** `git grep -n "static props"` and look for a capital letter inside a
quoted name. `serverData` in the framework's Elena `LitroPage` is the one
exception: the adapter sets it directly, not through an attribute.

### SSR-002 — Elena SSR runs only `willUpdate()` and `render()`

On the server, an Elena wrapper passes data to its child custom elements as
attributes written in the `render()` template. Setting child props in
`updated()` works only in the browser.

**Why:** `renderComponent` in `packages/framework/src/adapter/elena/index.ts`
calls `willUpdate()` and `render()`. It never calls `connectedCallback()` or
`updated()`. Nested elements are expanded from the HTML string, so they see
only the attributes in that string. A child that is fed in `updated()` renders
empty on the server.

**Check:** view the page with JavaScript off. A child that shows default or
empty values is missing its template attributes.

### SSR-003 — Elena content captured in `connectedCallback` needs a `render()` fallback

If a component saves `this.innerHTML` in `connectedCallback()`, `render()` falls
back to `this.innerHTML` when the saved value is empty.

**Why:** the SSR adapter sets `instance.innerHTML` from the children but never
calls `connectedCallback()` (see SSR-002). The saved copy is empty on the
server, so the content disappears from the server HTML.

```ts
// Do
const contentHtml = this._contentHtml || this.innerHTML || '';
// Don't
const contentHtml = this._contentHtml;
```

**Check:** `packages/create-litro/recipes/starlight/template-elena/src/components/starlight-page.ts`
is the reference. Server HTML without the slotted content means the fallback
is missing.

### SSR-004 — Elena's `html` escapes values; use `unsafeHTML()` for markup

Interpolate an HTML string into an Elena template with `unsafeHTML()`.

**Why:** `@elenajs/core` escapes `&`, `<`, `>`, `"` and `'` in every
interpolated value unless the value is marked raw. Plain `${this.innerHTML}`
prints the markup as visible text.

**Check:** `packages/create-litro/recipes/starlight/template-elena/src/components/litro-aside.ts`
uses `unsafeHTML(this.innerHTML)`. Visible `&lt;` tags on the page mean a
missing `unsafeHTML()`.

### SSR-005 — FAST SSR does not map attributes to properties

When one FAST component places another in a template, bind the property with
`:prop`. Do not rely on a plain attribute. For example, on the recipe's
`litro-footer` element:

**Why:** `@microsoft/fast-ssr` does not copy HTML attributes onto properties.
The element appears in the server HTML with the attribute on it, but its
rendered text is empty. It compiles, builds and passes `node --check`. Lit and
Elena both handle the plain attribute, so a line copied between adapter
templates breaks only FAST. Declaring `attributes: [...]` in `.define()` does
not fix SSR.

```ts
// Do: bind the property
:recipe="${() => 'starlight'}"
// Don't: set a plain attribute
recipe="starlight"
```

**Check:** assert on rendered output, not on a clean build.
`scripts/verify-scaffolded-apps.mjs` checks that the recipe credit reaches the
HTML for every adapter. The reference usage is
`packages/create-litro/recipes/starlight/template-fast/pages/index.ts`.

### SSR-006 — Do not bundle `@microsoft/fast-*` packages for `litro dev`

The FAST adapter's `nitroConfig()` returns no `noExternals` entry for FAST
packages.

**Why:** a production build puts every package in the bundle, so there is one
copy of `fast-element`. Under `litro dev` packages stay outside it. If one FAST
package is then bundled, there are two copies, and `fastSSR()` patches only one
of them. The other copy runs the browser template compiler on the server and
crashes on missing DOM APIs.

**Check:** `nitroConfig()` in `packages/framework/src/adapter/fast/index.ts`. A
server crash that names `document` or a DOM API after a config change means a
second copy, or a shim that ran too late (BUILD-007).

### SSR-007 — The FAST DOM shim must be synchronous

`packages/framework/src/adapter/fast/ensure-dom.ts` has no imports, no dynamic
`import()` and no top-level `await`.

**Why:** ESM runs sibling imports in order only while they are all synchronous.
A top-level `await` lets the next sibling start. `@microsoft/fast-element`
reads `document` while it loads, so it runs before the shim finishes and
crashes.

**Check:** read the file header. Any `import` or `await` in that file is the bug.

### SSR-008 — The box-sizing reset lives on `LitroPage`, and a subclass composes it

There is one definition of the shadow-root box model:
`packages/framework/src/runtime/page-reset-css.ts`. Do not write
`box-sizing: border-box` into a component. Compose `pageReset` instead.

- **Lit** — `LitroPage` carries `static styles = pageReset`. Lit reads
  `static styles` off the prototype chain, so **a page that declares no styles
  of its own needs no change at all.** A page that declares
  `static override styles` REPLACES the parent's and must compose:

  ```ts
  static override styles = [pageReset, css`...`];
  ```

- **FAST** — styles belong to the definition, not the class, so nothing is
  inherited. `LitroPage.define()` is overridden to inject `pageReset` ahead of
  whatever the page passes, which means a FAST page needs no change either.
- **Elena** — nothing, on purpose. It server-renders light DOM, so the document
  stylesheet already reaches its content. A clean Elena scaffold measured
  exactly 320/360/390 before any of this was written.
- **A component that extends `LitElement` directly** — `packages/docs-ui` and
  the recipes' own components — cannot inherit from `LitroPage`. It imports
  `pageReset` from `@beatzball/litro/runtime` and composes it the same way.

**Why:** a document stylesheet does not cross a shadow boundary. Every recipe
ships the reset in its global stylesheet and none of it reached the page. So
`<main>`, sized `width: 100%` with `padding: 4rem 1.5rem 3rem`, computed as
`content-box`: 438px on a 390px screen, on every scaffolded site. Above ~900px
`max-width: 56rem` caps the element first, which is why no desktop showed it.
Writing the reset into each component instead put 173 copies of one rule in the
tree and still left every already-generated app broken; on the base class, an
existing app is fixed by upgrading the framework.

**Check:** `e2e/_shared/mobile-overflow.ts` loads each page at 320, 360 and
390px and fails on any element laid out past the right edge with nothing to
scroll it. Grepping for the CSS text cannot see this bug — the broken build
shipped the reset too, it simply could not reach the element. A page that
declares `static override styles` without composing goes red there.

### SSR-009 — Request data never travels through module or global state

An adapter hands page data to the page element as a property: `.serverData` for
Lit, `:serverData` for FAST, the instance's props for Elena. Do not put it on
`globalThis` or in a module variable for the component to pick up, not even for
the length of one render.

**Why:** a render is not one step. It yields HTML and waits for the socket, and
other requests run in those gaps. The FAST adapter once set a global before the
render and read it in `connectedCallback`. When several requests waited on one
shared promise, half of the pages showed another request's data.

**Check:** `packages/framework/src/adapter/__tests__/fast-page-data.test.ts`
sends parallel requests through one shared promise. A test that sends one
request at a time cannot see this bug.

### SSR-010 — A string in a FAST binding is text, and only our wrapper makes it so

Render FAST on the server only with a renderer that went through
`escapeBoundValues()` (`packages/framework/src/adapter/fast/ssr-escape.ts`). The
manifest preamble, `ssr-init.ts`, the adapter and agent UI
(`packages/litro-agent/src/ui/fast.ts`) call it. For HTML on purpose,
use a nested `html` template or `html.partial()` inside one, never a plain
string.

**Why:** `@microsoft/fast-ssr` escapes a string in an attribute, but prints a
string between tags as it is. A visitor's `<img onerror=...>` became part of
the page. The browser writes the same value with `textContent`, so nothing
looks wrong until someone reads the server HTML.

**Check:** `packages/framework/src/adapter/__tests__/bound-values.test.ts`. Run
it when you bump `@microsoft/fast-ssr`: the wrapper throws on a version it does
not know.

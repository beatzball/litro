# Content and docs site rules

The docs sites render Markdown inside shadow DOM, serialize content through
JSON, and exist in an SSG and an SSR version.

### CONTENT-001 — Content slugs are unique across the whole content directory

A content file's slug is its bare filename (the parent folder name for
`index.md`). Keep basenames unique across every collection in one content
directory, blog and docs together.

**Why:** posts are keyed by slug. Before the check existed, one of two colliding
files silently vanished from every listing while the site built clean.

**Check:** `build()` in `packages/framework/src/content/index.ts` now throws and
names both files.

### CONTENT-002 — Format content dates with `toLocalDate()`

Any code that displays `Post.date` passes it through `toLocalDate()` before
`toLocaleDateString()` or local-time accessors, or formats it with
`timeZone: 'UTC'`.

**Why:** YAML dates arrive as `Date` objects at UTC midnight, and after the JSON
round-trip into `__litro_data__` they are ISO strings. Both show the previous
day in timezones behind UTC. The server HTML and the hydrated client can
disagree.

**Check:** `packages/docs-ui/src/date-utils.ts`. The recipes format with
`timeZone: 'UTC'`; `packages/create-litro/src/recipe-dates.test.ts` covers
them. Test with a browser timezone behind UTC.

### CONTENT-003 — Raw HTML in Markdown needs `rehype-raw` and a language class

Keep `rehypeRaw` in the content pipeline. A `<pre><code>` block written as raw
HTML carries `class="language-<lang>"`.

**Why:** a CommonMark HTML block ends at the first blank line, so remark splits
multi-line raw HTML into broken pieces. `rehype-raw` parses it back into a tree.
`applyHighlighting()` only matches `<code class="language-*">`, so a block
without the class gets a dark background and no token colors.

**Check:** `packages/framework/src/content/parser.ts` and the regex in
`packages/docs-ui/src/highlight.ts`.

### CONTENT-004 — A page that renders Markdown brings its own highlight styles

A page component that renders Markdown with `unsafeHTML` calls
`applyHighlighting()` on the body in its page data, and includes the highlight
token rules in its `static override styles`.

**Why:** Lit SSR renders into shadow DOM. Global stylesheets cannot reach inside
it, so code blocks stay uncoloured.

**Check:** `docs/pages/blog/[slug].ts` and `docs-ssr/pages/blog/[slug].ts` are
the reference.

### CONTENT-005 — Never hide server-rendered content until JavaScript loads

No global stylesheet hides every undefined element (`:not(:defined)`). Hide only
a named tag whose content the server does not render, and put that rule beside
the page that needs it:

```css
@media (scripting: enabled) {
  page-docs-slug:not(:defined) {
    visibility: hidden;
  }
}
```

**Why:** `litro-outlet` and the page element are undefined until all JavaScript
has run, so a rule on `:not(:defined)` left the whole server-rendered page blank
until then, and blank for good when a script failed to load. A document rule
does not reach into shadow roots, so it never covered the elements it was
written for.

The FAST adapter does not render `:innerHTML` on the server, so the starlight
FAST docs and blog post pages have no article text until the client defines
them. Those two pages keep a rule for their own tag.

**Check:** `packages/create-litro/src/first-paint.test.ts`, and the
`first-paint.spec.ts` files under `e2e/`, which load pages with scripts blocked.

### CONTENT-006 — The docs' `sl-*` components do not render on the server

In `packages/docs-ui`, navigation links and calls to action are plain `<a>`
elements. `sl-*` elements that only add behavior are hidden with
`@media (scripting: none)`.

**Why:** the `sl-*` component library needs browser APIs and is never registered
on the server. SSR prints a bare tag. Without JavaScript an `sl-button[href]`
has no anchor inside it, so the link does nothing.

**Check:** the `@media (scripting: none)` blocks in
`packages/docs-ui/src/components/starlight-header.ts` and
`packages/docs-ui/src/components/starlight-page.ts`. Test new controls with
JavaScript off.

### CONTENT-007 — Some `docs/` and `docs-ssr/` differences are intentional

The two sites render the same content and should differ only in render mode.
These differences are on purpose, so do not "sync" them away:

1. `.spaNav="${true}"` on `<starlight-header>` in `docs-ssr/` only.
2. `<litro-link>` instead of plain `<a>` in `docs-ssr/` only.
3. `previewPosts(event)` / `isPreview(event)` and `<preview-banner>` in
   `docs-ssr/` only, instead of plain `getPosts()`.
4. `docs-ssr/pages/search.ts`, which has no `docs/` counterpart.

**Why:** these are SSR-only features: client navigation, draft preview and a
search backend. The static site has none of them.

**Check:** diff the two `pages/` trees. Anything outside this list is drift.

### CONTENT-008 — A docs page that imports server-only code needs a browser stub

When a docs page imports a utility that uses `node:fs` or the Markdown
toolchain, the site's `vite.config.ts` resolves that import to a stub for the
browser build.

**Why:** `litro build` drops an import that only `definePageData` or
`generateRoutes` uses (BUILD-012), but `litro dev` serves the page file as it
is, and the browser then loads every import in it. Node-only code fails there.

A stub replaces a module; it never re-types that module's data. The package
stub re-exports `ALL_PACKAGE_SLUGS` from
`packages/docs-ui/src/package-list.ts`, which is dependency-free and safe in a
browser bundle. Keep the pure data in its own module and let both sides import
it.

**Why:** the stub used to write the slugs out by hand. The day `litro-agent`
was added the stub went a package short and nothing failed, because the only
reader runs at build time against the real module. A copy nobody reads is a
copy nobody corrects.

**Check:** the `litro:packages-stub` plugin in `docs/vite.config.ts` and
`docs-ssr/vite.config.ts`, and `docs/src/__tests__/packages-stub.test.ts`.

### CONTENT-009 — The sitemap derives every URL; it lists none

No file writes out a page URL for the sitemap. `packages/docs-ui/src/sitemap.ts`
builds the whole document from the sources that create the pages: the page
scanner's routes for static pages, the content posts for docs, compare and blog
entries, those posts' tags for the tag pages, and `ALL_PACKAGE_SLUGS` for the
package pages. A dynamic family is emitted only when the route that serves it
exists.

Both apps' `server/routes/sitemap.xml.ts` are thin wrappers and must stay
byte-identical. The only hand-maintained entry is `EXCLUDED_ROUTES`, a policy
list of pages that exist but must not be advertised — a page not named there is
included automatically.

**Why:** the sitemap kept a hand-written array of static routes. `/benchmarks`
and all 27 `/blog/tags/*` pages were live and missing from it, in both apps.
Appending them would only have reset the clock.

**Check:** `docs/src/__tests__/sitemap-completeness.test.ts` rebuilds the
expected URL set from the real page files and content files, so a new page, doc
or tag fails the test until the sitemap carries it.

### CONTENT-010 — Design rationale goes beside a template, never inside it

An `html` tagged template carries no HTML comment. The prose that explains why the
markup is shaped the way it is goes in a TypeScript comment above the statement
that opens the template — a `TEMPLATE NOTES` block above `return html`.

**Why:** every byte of an HTML comment is served to every reader of every page
that renders it. The docs landing page carried 22 authored comments, 11,601
bytes, 6.2% of its served HTML; the longest single one was 1,521 bytes. The same
comments were in the supernova recipe, so a scaffolded site shipped our design
notes as its own bloat.

Stripping them from the emitted HTML instead is the wrong fix. Lit's
`<!--lit-part-->`, `<!--/lit-part-->` and `<!--lit-node n-->` are hydration
markers, not comments — the client runtime reads them to find where each binding
lives in the server-rendered DOM. A transform over emitted HTML has to tell
those apart from prose byte for byte, forever, and a mistake breaks hydration
silently, in a way no unit test catches. A comment that is never written cannot
be stripped wrongly.

Keep the reasoning. Moving it is the fix; deleting it is not.

**Check:** `node scripts/check-html-comments.mjs` walks every tagged template in
tracked sources — nesting included — and fails on any HTML comment inside one.
It runs in the Doc References job and self-tests first. The HTML shell in
`packages/framework/src/runtime/shell.ts` is a plain template literal, outside
that scanner's reach, so `shell.test.ts` asserts that neither `head` nor `foot`
contains `<!--`.

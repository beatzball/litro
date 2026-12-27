---
title: Data Fetching
description: Use definePageData for server-side data fetching and getServerData to read it on the client.
date: 2026-01-01
---

# Data Fetching

## `definePageData`

Export a `pageData` constant using `definePageData` to fetch data server-side before the page renders:

```ts
import { definePageData } from '@beatzball/litro';

export const pageData = definePageData(async (event) => {
  const slug = event.context.params?.slug ?? '';
  const post = await fetchPostBySlug(slug);
  return { post };
});
```

The `event` parameter is an H3 `H3Event`. You can read URL params, headers, cookies, and request bodies.

## How Data Flows

1. The page handler calls `pageData.fetcher(event)` before rendering.
2. The result is JSON-serialized and injected into the HTML as `<script type="application/json" id="__litro_data__">`.
3. During SSR, the data is passed as a `.serverData` property on the component so `render()` sees the real data immediately.
4. On the client, the page reads the JSON from the DOM on first load and sets `this.serverData` before it renders.

If the fetcher failed on the server, the page has no JSON. It then calls `fetchData()` on first load. A page without `pageData` asks for nothing, unless it has a `fetchData()` of its own.

## Reading Server Data

Access server data via `this.serverData` in your component:

```ts
@customElement('page-blog-slug')
export class BlogSlugPage extends LitroPage {
  override render() {
    const data = this.serverData as { post: Post } | null;
    if (!data) return html`<p>Loading...</p>`;
    return html`<h1>${data.post.title}</h1>`;
  }
}
```

## What Stays on the Server

`litro build` removes server code from the browser bundle. In a page file it keeps the default export, and removes `pageData`, `generateRoutes`, `routeMeta` and every other export that the component does not use. The helpers and imports that only they use are removed too. Source maps do not contain the removed code.

- **The returned data is public.** Everything the fetcher returns is in the page's HTML. Return only the fields the page needs.
- **A shared module is browser code.** When a component imports a module, the browser can get all of that module. Keep database connections and keys in modules that only server code imports.
- **A component cannot read `pageData`.** The build stops with an error that names the line. Read the result from `this.serverData`. A component can read `routeMeta`, and then `routeMeta` stays in the bundle.
- **Browser code cannot import a removed export.** The build stops with an error that names both files. Move the export to a module of its own.
- **A bare import stays.** `import './setup.js'` runs in the browser too, because such an import can register an element.
- **Some code cannot be removed.** A `definePageData()` call inside a class, an object or a function stops the build. Set it to a top-level constant.

The build prints a warning when it leaves out code that runs on load, for example `analytics.start()`, because only server code uses it. If the browser needs that code, put it in a module and import it in the page with `import './analytics.js'`. The build also warns when it keeps a module only because it registers an element. Anyone can read a module that stays, so never put a secret in one.

`litro dev` serves your source files as they are, fetchers included. Do not expose the dev server to a network you do not trust. `--host`, and a port that a container publishes, do that.

These rules apply to apps that build with `litro build`, with Vite 5 or later. If you run `vite build` yourself, list `litroEntryPlugin()` from `@beatzball/litro/vite` in `vite.config.ts`.

## Reserved Fields

Three optional string fields in the `definePageData` result are extracted server-side into the HTML shell and stripped from the serialized client JSON:

- **`seoTitle`** — the document `<title>`. A client-side navigation sets it too.
- **`seoHead`** — raw HTML injected into `<head>` (meta tags, Open Graph, JSON-LD).
- **`bodyScript`** — raw HTML emitted at end-of-body, immediately before the app-bundle `<script>`. A synchronous classic script here runs after the page's (declarative shadow DOM) content has been parsed but before the module bundle executes — a pre-hydration slot for filling values the server can't know (for example, times in the user's local timezone) on first paint.

```ts
export const pageData = definePageData(async () => ({
  seoTitle: 'Now - My App',
  bodyScript: `<script>(function(){
    var el = document.querySelector('page-now');
    if (!el || !el.shadowRoot) return;
    var slot = el.shadowRoot.querySelector('.local-time');
    if (slot) slot.textContent = new Date().toLocaleTimeString();
  })();</script>`,
}));
```

`bodyScript` runs only on full document loads — on client-side (SPA) navigations it does not re-run, so the component's own rendering must still produce the final values (the pre-paint script only makes the first paint correct sooner). All three fields are author-controlled raw HTML: Litro applies no escaping, so never build them from untrusted input.

## Error Handling

Throw an H3 error to return a 404 or other error status:

```ts
import { createError } from 'nitro/h3';

export const pageData = definePageData(async (event) => {
  const slug = event.context.params?.slug ?? '';
  const post = await fetchPost(slug);
  if (!post) throw createError({ statusCode: 404, message: 'Post not found' });
  return post;
});
```

---
title: Static Site Generation
description: Use ssgPreset() in nitro.config.ts to prerender all routes to static HTML files.
date: 2026-01-01
---

# Static Site Generation

Litro supports SSG (static site generation) via Nitro's static preset. All routes are prerendered to `.html` files that can be served from any CDN.

## Enable SSG

Add `ssgPreset()` to your `nitro.config.ts`:

```ts
import { ssgPreset } from '@beatzball/litro/config';

export default defineNitroConfig({
  ...ssgPreset(),
  // ...
});
```

If you set `modules` in the same file, keep the ones from the preset: `modules: [...(ssgPreset().modules ?? []), myModule]`. `generateRoutes()` needs them.

## Build

```bash
litro build
```

Output goes to `dist/static/`. Each route produces a `.html` file.

Every page file without parameters is in the output, whether or not another page links to it. To leave a page out, add its path to `prerender.ignore`:

```ts
const ssg = ssgPreset();

export default defineNitroConfig({
  ...ssg,
  prerender: { ...ssg.prerender, ignore: ['/drafts'] },
});
```

## `generateRoutes()`

For dynamic routes (e.g. `pages/docs/[slug].ts`), export `generateRoutes()` to say which paths to prerender. It works the same in a catch-all page (`[...slug].ts`):

```ts
export async function generateRoutes(): Promise<string[]> {
  const posts = await getPosts();
  return posts
    .filter(p => p.url.startsWith('/content/docs/'))
    .map(p => '/docs' + p.url.slice('/content/docs'.length));
}
```

It runs once per build, on the server, in the same bundle that renders the pages. If it throws, the build stops and names the page file. A dynamic page without `generateRoutes()` gets a warning, and only the paths that another page links to are in the output.

## Navigation in SSG

Use plain `<a>` tags for navigation in SSG sites. Each navigation fetches the prerendered HTML for that page. Do **not** use `<litro-link>` in SSG-only sites — the SPA router would navigate without fetching the prerendered page data.

## `.nojekyll`

If deploying to GitHub Pages, add a `.nojekyll` file to `public/`:

```
public/.nojekyll
```

This prevents GitHub Pages from ignoring files with leading underscores.

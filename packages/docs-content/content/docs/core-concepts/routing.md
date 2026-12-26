---
title: Routing
description: Litro uses file-system routing — page filenames map directly to URL paths.
date: 2026-01-01
---

# Routing

## File-System Routing

Litro uses the `pages/` directory for routing. Filenames map to URL paths:

| File | Route |
|---|---|
| `pages/index.ts` | `/` |
| `pages/about.ts` | `/about` |
| `pages/blog/index.ts` | `/blog` |
| `pages/blog/[slug].ts` | `/blog/:slug` |
| `pages/@[handle].ts` | `/@:handle` |
| `pages/[...all].ts` | `/*` (catch-all) |

A dynamic segment may carry a prefix before the bracket, as in `@[handle]` for
Mastodon-style `/@alice` URLs. A prefixed route wins over a bare `[slug]`
sibling. The prefix may use letters, digits and `_ ~ @ ! & ' , ; = -`.
A suffix after the bracket (`[id].html.ts`, `[id]x.ts`) is not supported and
the scanner rejects the file with an error. A catch-all or optional segment
cannot carry a prefix either.

A file in `pages/` that is not a page, such as a story or a fixture, must not
use brackets in its name. Move it out of `pages/`, or start its name with `-`
so the scanner skips it.

## Page Components

Each page file exports a **default** Lit component class decorated with `@customElement`:

```ts
import { html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { LitroPage } from '@beatzball/litro/runtime';

@customElement('page-about')
export class AboutPage extends LitroPage {
  override render() {
    return html`<h1>About</h1>`;
  }
}

export default AboutPage;
```

## Route Parameters

Dynamic segments are available in `definePageData` via `event.context.params`:

```ts
export const pageData = definePageData(async (event) => {
  const slug = event.context.params?.slug ?? '';
  // ...
});
```

On the client side, `onBeforeEnter(location)` receives the parsed route parameters:

```ts
override onBeforeEnter(location: LitroLocation) {
  this._slug = location.params.slug ?? '';
}
```

## Route Metadata

Export a `routeMeta` object to control the page's `<title>` and inject extra `<head>` HTML:

```ts
export const routeMeta = {
  title: 'About — My Site',
  head: '<meta name="description" content="About page" />',
};
```

A client-side navigation sets the same title. `routeMeta` is not in the browser bundle, so Litro reads the title from the source of the page and writes it into `routes.generated.ts`. Write it as text: a string, a template, or constants from the same file. The server build prints a warning when it cannot read the title, for example when it comes from another module.

For a title that depends on the data, return [`seoTitle`](/docs/core-concepts/data-fetching#reserved-fields) from the page data. It wins over `routeMeta.title`. If a page has its own `fetchData()`, return `seoTitle` from there too. A page without a title gets the title `Litro`, or the one that `server/routes/[...].ts` passes to `createPageHandler()`. A title that the page sets with `document.title` while it loads stays.

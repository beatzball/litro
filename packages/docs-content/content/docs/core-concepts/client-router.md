---
title: Client-Side Router
description: LitroRouter is Litro's built-in client router using the native URLPattern API. No external dependency.
date: 2026-01-01
---

# Client-Side Router

Litro ships a built-in client-side router (`LitroRouter`) built on the native [URLPattern API](https://developer.mozilla.org/en-US/docs/Web/API/URLPattern). No external router dependency.

## Navigation

Use `<litro-link>` for SPA navigation. Plain `<a>` tags cause full page reloads:

```html
<!-- SPA navigation — no full reload -->
<litro-link href="/docs/getting-started">Getting Started</litro-link>

<!-- Full page reload (browser default) -->
<a href="/docs/getting-started">Getting Started</a>
```

## Programmatic Navigation

```ts
import { LitroRouter } from '@beatzball/litro-router';

LitroRouter.go('/docs/getting-started');
```

## Route Parameters

The router passes parsed parameters to `onBeforeEnter`:

```ts
@customElement('page-blog-slug')
export class BlogSlugPage extends LitroPage {
  _slug = '';

  override onBeforeEnter(location: LitroLocation) {
    this._slug = location.params.slug ?? '';
  }

  override render() {
    return html`<p>Slug: ${this._slug}</p>`;
  }
}
```

## The First Load

On the first load the page is already in the document: the server rendered it. The router keeps that element and makes it live. Text typed early, focus and open menus stay as they are. The router does not move the focus or announce the page, because the browser has just done both.

`onBeforeEnter()` still runs, so the page can read its route parameters. It runs **after** the first render, not before it. On a later navigation the router creates a new element, calls `onBeforeEnter()`, and then swaps the element in.

The router renders the page again, and swaps it in, when:

- an element in the page renders something else in the browser than on the server. A console warning names the element.
- the page is a FAST or Elena page with its own `onBeforeEnter()`. The router cannot make such a page render again safely, so a plain field set there would not show.
- the page is an Elena page that gets its data in the browser: it has its own `fetchData()` and no `pageData`, or its fetcher failed on the server. Elena does not render again when `serverData` changes.
- the page class says so:

```ts
export class ChartPage extends LitroPage {
  // Always replace the server's element with a new one.
  static keepServerPage = false;
}
```

A page that shows its own changes can use `static keepServerPage = true`. In FAST, the page may then set only `@observable` fields in `onBeforeEnter()`. In Elena, it may set only names from `static props` that are all lowercase: a prop such as `userName` or `serverData` does not make an Elena element render again.

## Hash Navigation

The router handles `popstate` events from fragment links (#hash). It automatically scrolls to the target heading after mount, traversing shadow DOM roots to find the element.

## SSG and the Router

The `crawlLinks` option does **not** find `LitroRouter` routes automatically. Add all static page routes to `prerender.routes` explicitly. Litro's SSG plugin handles this via `generateRoutes()` exports on page files.

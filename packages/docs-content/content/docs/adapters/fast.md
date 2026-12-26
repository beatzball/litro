---
title: "FAST Element Adapter"
description: "Build Litro pages with Microsoft FAST Element 2 — Shadow DOM, observable-based reactivity, and @microsoft/fast-ssr for Declarative Shadow DOM SSR."
date: 2026-04-10
---

# FAST Element Adapter

The FAST adapter lets you write pages using [Microsoft FAST Element 2](https://www.fast.design/), with full SSR support via `@microsoft/fast-ssr`.

## Setup

```bash
pnpm create @beatzball/litro my-app --adapter fast
```

The client entry (`app.ts`) must import hydration support **first**:

```ts
// app.ts
import '@microsoft/fast-element/install-element-hydration.js'; // MUST be first
import '@beatzball/litro/adapter/fast/runtime';
import { routes } from './routes.generated.js';

const outlet = document.querySelector('litro-outlet');
if (outlet) outlet.routes = routes;
```

## Writing Pages

Pages extend `LitroPage` from the FAST adapter path. Use FAST's `html` template, `css`, and `observable` for reactive properties.

```ts
// pages/index.ts
import { FASTElement, observable, html, css } from '@microsoft/fast-element';
import { LitroPage } from '@beatzball/litro/adapter/fast/page';
import { definePageData } from '@beatzball/litro/runtime/page-data.js';

export const pageData = definePageData(async (event) => {
  return { message: 'Hello from the server (FAST)!' };
});

export class HomePage extends LitroPage {
  @observable override serverData: { message: string } | null = null;

  override async fetchData() {
    const res = await fetch('/api/hello');
    return res.json();
  }
}

HomePage.define({
  name: 'page-home',
  template: html<HomePage>`
    <h1>Welcome to Litro (FAST)</h1>
    <p>${x => x.serverData?.message ?? 'Loading...'}</p>
  `,
  styles: css`
    :host { display: block; padding: 2rem; }
    h1 { color: #1a1a2e; }
  `,
});

export default HomePage;
```

## Key Differences from Lit

- **Component definition** — FAST uses `ComponentClass.define({ name, template, styles })` instead of the `@customElement` decorator
- **Templates** — FAST's `html` tag uses arrow function bindings (`${x => x.prop}`) instead of Lit's expression interpolation
- **Reactivity** — `@observable` instead of `@property()` / `@state()`
- **No decorators required for SSR** — FAST's `Observable.defineProperty()` works without decorators, which avoids jiti/esbuild compatibility issues

## SSR

FAST SSR uses `@microsoft/fast-ssr` to render components as Declarative Shadow DOM, similar to Lit. The adapter's manifest preamble installs a DOM shim and initializes the SSR template renderer before any page modules load.

The HTML output includes a DSD polyfill inline script, same as the Lit adapter.

### Server Data Injection

The adapter binds page data to the page element as a property, `:serverData`, before the element connects. On the server, `this.serverData` is already set when `connectedCallback` runs.

## Styles

Same as Lit — Shadow DOM scoping via `adoptedStyleSheets`. Global CSS cannot pierce the shadow boundary.

## Nitro Configuration

The FAST adapter:
- Keeps `@microsoft/fast-*` packages **external** (not inlined) to avoid dual-copy SSR issues
- Loads the DOM shim of `@microsoft/fast-ssr` before any other server code

## SSR Output Fidelity

FAST SSR renders component templates as Declarative Shadow DOM, but not all template features produce server-side output:

- **Arrow function bindings** (`${x => x.title}`) — rendered correctly. A string is always text, on the server and in the browser: see [Text and HTML](#text-and-html).
- **`repeat()` directives** — rendered correctly
- **`:innerHTML` property bindings** — **not rendered server-side**. The element is emitted as an empty tag. Content appears after client-side hydration.
- **Conditional templates** (`${x => x.data ? html\`...\` : html\`...\`}`) — rendered based on state at first evaluation. If `serverData` isn't populated before the template evaluates, the loading/fallback branch renders.

This means FAST SSG output is smaller than Lit for pages with `:innerHTML` bindings (e.g. comment trees, Markdown content), because that content is missing from the static HTML. The content still loads correctly after hydration, but is not available to users or search engines with JavaScript disabled.

**Workaround:** For content that must appear in the static HTML, put it in a nested template with `html.partial()`:

```ts
// Instead of:
html`<div :innerHTML="${x => x.body}"></div>`

// Say that this string is HTML:
html`<div>${x => html`${html.partial(x.body)}`}</div>`
```

Do this only with HTML you trust, such as your own rendered Markdown. `html.partial()` does not clean it.

### Text and HTML

A string in a binding is text. If `x.name` is `<b>Ann</b>`, this template shows those exact characters:

```ts
html`<p>${x => x.name}</p>`
```

HTML needs a nested `html` template, `html.partial()` or `:innerHTML`.

Inside `<style>` and `<script>`, a `<` in a bound value is written as a CSS or JavaScript escape, so the value cannot close the element. That does not make it safe as code. Put data in a `<script type="application/json">` with `JSON.stringify()`, and never bind a visitor's text into a script that runs.

### crawlLinks and SSG Prerendering

When using Nitro's `crawlLinks: true` for SSG, FAST pages may discover fewer links than Lit or Elena pages because `:innerHTML` content (which may contain `<a>` tags) is absent from the prerendered HTML. If your pages contain links inside `:innerHTML` bindings, use explicit `prerender.routes` in your Nitro config instead of relying on crawlLinks.

## Limitations

These are authoring rules for writing a FAST component. For what choosing FAST
costs you, see [Known Gaps](/docs/known-gaps#choosing-an-adapter).

- **No `@observable` with jiti** — Nitro's jiti loader cannot process `@observable` decorators. Use `Observable.defineProperty()` for properties that need to work during SSR. Client-side `@observable` works fine.
- **FAST packages must stay external** — inlining them into the server bundle creates duplicate copies of `@microsoft/fast-element`, breaking SSR's element registry.
- **ESM top-level await** — does not block sibling modules. The adapter uses synchronous code for DOM shims instead.
- **`:innerHTML` not rendered in SSR** — see [SSR Output Fidelity](#ssr-output-fidelity) above.

## Further Reading

- [FAST Element documentation](https://www.fast.design/)
- [Adapter overview](/docs/adapters/overview)

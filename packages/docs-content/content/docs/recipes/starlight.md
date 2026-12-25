---
title: Starlight Recipe
description: The starlight recipe creates a documentation site with sidebar navigation, TOC, and blog.
date: 2026-01-01
---

# Starlight Recipe

The `starlight` recipe creates a documentation site inspired by Astro Starlight. It includes a sidebar, table of contents, prev/next navigation, and a blog.

## Scaffold

```bash
pnpm create @beatzball/litro my-docs
# choose: starlight
```

## Structure

```
my-docs/
  content/
    docs/
      getting-started.md
      configuration.md
    blog/
      welcome.md
  pages/
    index.ts              ← splash/home
    docs/index.ts         ← docs landing page
    docs/[slug].ts        ← doc article
    blog/index.ts         ← blog listing
    blog/[slug].ts        ← blog post
    blog/tags/[tag].ts    ← tag listing
  src/
    components/           ← layout + UI components
  server/
    starlight.config.js   ← nav, sidebar, edit URL
  public/
    styles/starlight.css
  app.ts
  nitro.config.ts         ← uses ssgPreset()
  vite.config.ts
```

## Sidebar Configuration

Edit `server/starlight.config.js` to configure sidebar groups:

```js
export const siteConfig = {
  title: 'My Docs',
  sidebar: [
    {
      label: 'Getting Started',
      items: [
        { label: 'Introduction', slug: 'introduction' },
        { label: 'Installation', slug: 'installation' },
      ],
    },
  ],
  editUrlBase: 'https://github.com/you/repo/edit/main/docs',
};
```

## Syntax Highlighting

Code blocks in Markdown are automatically syntax-highlighted at SSG build time using `highlight.js`. Fenced code blocks with a language tag are highlighted with the fire palette theme:

````md
```ts
import { LitroPage } from '@beatzball/litro/runtime';
```
````

The fire theme uses a dark background with orange keywords, sky-blue strings, and amber numbers — matching the overall Litro color palette. No client-side JavaScript is required; highlighting is baked into the prerendered HTML.

## Shoelace Integration

The recipe installs [Shoelace](https://shoelace.style), serves its icons and loads its light theme. It registers no Shoelace component, because the template uses none, so an `<sl-*>` tag does nothing until you add its import.

To add a component, import it in the client entry (`app-main.ts`, or `app.ts` with the FAST adapter):

```ts
import '@shoelace-style/shoelace/dist/components/button/button.js';
```

Then use it in your Markdown as raw HTML, or in a page component:

```html
<sl-button variant="primary">Get Started</sl-button>
```

Shoelace components render in the browser only, not on the server. Without JavaScript the tag shows its text content and nothing else, so use a plain `<a>` for a link.

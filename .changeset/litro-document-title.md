---
"@beatzball/litro": patch
---

The tab title now follows a client-side navigation, for Lit, FAST and Elena. The title of `routeMeta` is written into `routes.generated.ts`, and a `seoTitle` in the page data wins over it. The build warns when it cannot read a title from the source of the page. A full page load now also uses the page's own `routeMeta.title` when the app's catch-all handler does not pass `routeMeta` on, so a reload shows the same title.

---
"@beatzball/litro": minor
---

Keep the server-rendered page on the first load, for Lit, FAST and Elena. Before, the page was rendered a second time in the browser and the first copy was thrown away, with anything the reader had typed in it.

What to check in your app:

- `onBeforeEnter()` now runs after the first render on a first load, not before it. On Lit the page renders again after the hook. A FAST or Elena page with its own `onBeforeEnter()` is still replaced, unless it sets `static keepServerPage = true`. An Elena page that gets its data in the browser is still replaced too, because Elena does not render again when `serverData` changes.
- A page without `pageData` no longer asks the server for data on the first load. A page whose fetcher failed on the server still does.
- Set `static keepServerPage = false` on a page class to get the old behavior.

---
"@beatzball/litro-router": patch
---

Set the document title on a client-side navigation, also on back and forward. Before, the tab, the history entries and the screen-reader announcement kept the title of the first page. The title is the `seoTitle` string in the page element's `serverData`, or the new `title` of the route, or the new `defaultTitle` option. With none of these the title does not change, and a title that the page sets itself stays.

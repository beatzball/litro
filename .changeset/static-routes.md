---
"@beatzball/litro": patch
---

`generateRoutes()` now adds its pages to a static build. Before, the build logged the paths but wrote only the pages that another page linked to. Pages without parameters are now always written too, linked or not.

A static site can gain pages with this release, including an unlinked draft. To leave a page out, add its path to `prerender.ignore`. A `generateRoutes()` that throws, or that does not return an array of strings, now stops the build and names the page file.

---
"@beatzball/litro": patch
---

Security: the client build now also removes a fetcher made with `definePageData` under a name of the app's own, for example after `export { definePageData as loader } from '@beatzball/litro'`. When a module that browser code imports held such a fetcher, its source could be in the public source map, and what it imports could be in the public JavaScript, with no warning. An app that never renames `definePageData` was not affected.

  If your app does this, rebuild, deploy, delete the old files from your host and CDN, and replace any secret that was in that code.

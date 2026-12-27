---
"@beatzball/litro": patch
---

Security: the client build now also removes a fetcher made with `definePageData` under a name of the app's own, for example after `export { definePageData as loader } from '@beatzball/litro'` or `const load = litro.definePageData`. When a module that browser code imports held such a fetcher, its source could be in the public source map, and what it imports could be in the public JavaScript, with no warning. An app that calls `definePageData` by its own name everywhere was not affected.

  If your app does this, rebuild, deploy, delete the old files from your host and CDN, and replace any secret that was in that code.

  A build can now stop with "calls definePageData() in a place that Litro cannot remove" for such a call inside an object, a class or a function, as it did for `definePageData` itself. Set the fetcher to a top-level constant.

  Litro follows the simple ways to rename the function, not every one, for example not a name set inside a function, or one from an npm package. So the build now also prints a warning, "definePageData gets another name here", for each app file where another name stays in the browser build. Call `definePageData` by its own name, and the warning goes away.

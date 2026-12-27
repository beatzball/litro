---
"@beatzball/litro": patch
---

Security: the client build no longer takes a server module for a custom element. When a page used a module only in its `pageData` fetcher, and that module had a call such as `container.register('user-service', UserService)`, `bus.on('post-saved', Handler)` or `Post.define({ table })`, the whole module went into the public files, with a warning that did not say so. Now it is left out.

  If you saw the build warning "registers an element or adds a style sheet" for a server module, rebuild, deploy, delete the old files from your host and CDN, and replace any secret that the module held.

  The warning now says that anyone can read a module that stays. If an app registers an element with a method of an object of its own, for example `ui.register('x-card', Card)`, and only server code imports that module, the build now leaves the element out and names the call. Import the module directly in the page: `import './x-card.js'`.

  Some server modules still look like an element, for example one that calls a plain function `register('user-service', UserService)` with a class that extends another class. Such a module still stays, with the warning. Read each of these warnings.

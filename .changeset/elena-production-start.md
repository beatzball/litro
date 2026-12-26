---
"@beatzball/create-litro": patch
---

Fix the production start of a new Elena app from the fullstack recipe. The app got the server plugin and the demo action for Server Actions, but not the settings they need, so the server stopped with `Package import specifier "#litro/action-manifest" is not defined`. The template now has the same Server Actions settings as the Lit one. In an app that you have already created, delete `server/plugins/litro-actions.ts` if you do not use Server Actions.

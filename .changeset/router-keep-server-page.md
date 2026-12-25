---
"@beatzball/litro-router": minor
---

Add the `keepServerPage` option. On the first load the router then keeps the server-rendered page element in the outlet, instead of replacing it with a new copy. Typed text, focus and open panels stay, and the page is not laid out twice. The router does not move the focus or announce the page on such a load. It falls back to the old replacement when the outlet holds another page, or when an element cannot take over its markup. The option is off by default; the `<litro-outlet>` elements of `@beatzball/litro` turn it on. A page class can set `static keepServerPage` to decide for itself.

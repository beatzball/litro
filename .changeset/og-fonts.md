---
"@beatzball/litro": patch
---

Draw OG images faster: the handler no longer loads every font on the machine for each image. The images are the same. Only a card with an SVG image that has a `<text>` element still needs the installed fonts, and still loads them.

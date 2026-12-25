---
"@beatzball/litro": patch
---

Page data that contains the text `<!--<script>` no longer makes the page blank. The HTML shell escaped only `</script` in the JSON it writes into the page. Now it also escapes `<!--` and `<script`, and `getServerData()` returns the same text as before the escape. The old escape also changed `</SCRIPT` in page data to lower case; that is fixed too.

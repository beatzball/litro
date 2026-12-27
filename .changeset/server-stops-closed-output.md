---
"@beatzball/litro": patch
---

A built server now stops on SIGTERM when its stdout and stderr are closed. In 0.20.0 a Node server then used 100% CPU, and only SIGKILL ended it. This happened when the program that started the server was gone. The fix is also in Bun and Deno server builds, where we did not test it. An app needs a rebuild to get the fix, and no other change.

---
"@beatzball/litro": patch
---

A Node server now stops on SIGTERM when its stdout and stderr are closed. In 0.20.0 it used 100% CPU and only SIGKILL ended it. This happened when the program that started the server was gone. An app needs a rebuild to get the fix, and no other change.

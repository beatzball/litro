---
"@beatzball/litro": patch
---

Fix `litro dev` on macOS: it crashed on the first edit after a page load. The Vite dev server now watches files without `fsevents`, which aborts the process when Nitro restarts its dev worker. Apps that use `litroViteDevConfig()` get the fix with the upgrade. Set `CHOKIDAR_USEPOLLING=1` if your files are on a drive that does not report changes.

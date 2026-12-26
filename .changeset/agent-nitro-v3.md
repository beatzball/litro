---
"@beatzball/litro-agent": minor
---

The agent layer runs on Nitro v3 and h3 v2. It needs `@beatzball/litro` 0.20 and the `nitro` package in place of `nitropack`; see https://litro.dev/docs/upgrading-to-nitro-v3. Node.js 22.22.0 is the new minimum.

- Only `litro dev` counts as a development server now. If you start an MCP route with `nitro dev` itself, set `LITRO_MCP_LOCAL=1` or a token.
- An error that the MCP SDK answers by itself, such as a body that is not JSON, still carries the CORS headers, so a browser can read it.

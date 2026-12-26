/**
 * Named Nitro config presets for SSG and SSR deployment modes.
 *
 * Usage in nitro.config.ts:
 *
 *   import { ssgPreset, ssrPreset } from '../packages/framework/src/config/presets.js';
 *   // or from '@beatzball/litro/config' once the package is built
 *
 *   const mode = process.env.LITRO_MODE ?? 'server'; // 'static' | 'server'
 *
 *   export default defineConfig({
 *     ...(mode === 'static' ? ssgPreset() : ssrPreset()),
 *     // ... rest of config
 *   });
 *
 * SSG preset notes:
 *   - `preset: 'static'` — Nitro produces a directory of HTML + JSON files
 *     that can be served from any static host (Netlify, GitHub Pages, S3, etc.)
 *   - `crawlLinks: true` — Nitro's prerender crawler follows <a href> links
 *     found in already-prerendered HTML. This catches links hardcoded in
 *     templates but does NOT discover LitroRouter routes (client-side JS).
 *     Pages with parameters name their paths in a generateRoutes() export.
 *   - `failOnError: false` — a missing generateRoutes export or a failing page
 *     is a console.warn, not a build failure. Allows partial prerender in CI.
 *     A generateRoutes() that throws does stop the build.
 *   - `modules` — needed for generateRoutes(). An app that sets its own
 *     `modules` must keep the ones this preset returns.
 *   - `autoSubfolderIndex: true` — /about → /about/index.html. Enables clean
 *     URLs on hosts that serve directory indexes (Netlify, GitHub Pages, etc.).
 *
 * SSR preset notes:
 *   - `preset` defaults to 'node-server' but can be overridden for edge
 *     targets: ssrPreset('cloudflare-pages'), ssrPreset('vercel'), etc.
 *   - All Nitro deployment adapters are supported — no custom adapters needed.
 *   - The build goes to `dist/server`, except on Vercel and Netlify, which read
 *     it from folders of their own. See `output-dirs.ts`. An app that sets its
 *     own `modules` must keep the ones a preset returns.
 */

import type { NitroConfig } from 'nitro/types';
import { staticSiteModule } from '../plugins/ssg.js';
import { outputDirsModule } from './output-dirs.js';
import { legacyDecorators } from './decorators.js';

/**
 * `satori`, which draws the OG images, uses `harfbuzzjs`. That package reads its
 * `hb.wasm` from the folder of its own file, so it cannot be bundled. Nitro
 * copies the package next to the server instead. The `*` asks for every file:
 * the search for used files does not see the `.wasm` file. An app without an OG route
 * never imports it, and then nothing is copied.
 */
const ogTraceDeps = ['harfbuzzjs*'];

/**
 * Returns Nitro config for static site generation (SSG) mode.
 *
 * Spread into defineConfig() when LITRO_MODE=static:
 *   export default defineConfig({ ...ssgPreset(), ...rest })
 */
export function ssgPreset(): Partial<NitroConfig> {
  const output = { dir: 'dist/static', publicDir: 'dist/static' };
  return {
    preset: 'static',
    output,
    ...legacyDecorators,
    traceDeps: ogTraceDeps,
    modules: [outputDirsModule(output, 'static'), staticSiteModule],
    prerender: {
      // crawlLinks discovers <a href> links in prerendered HTML output.
      // Does NOT discover LitroRouter client-side routes — those require
      // explicit generateRoutes() exports on each dynamic page file.
      crawlLinks: true,

      // A missing generateRoutes or a prerender fetch error logs a warning
      // but does not abort the build. Allows partial SSG in CI pipelines.
      failOnError: false,

      // /about → /about/index.html — enables clean URLs on static hosts
      // that serve directory index files (Netlify, GitHub Pages, S3 + CloudFront).
      autoSubfolderIndex: true,
    },

    // Enables Nitro's AsyncLocalStorage-based event context so in-process
    // defineAction calls can resolve the current H3Event.
    experimental: {
      asyncContext: true,
    },
  };
}

/**
 * Returns Nitro config for server-side rendering (SSR) mode.
 *
 * @param preset  Nitro deployment preset. Defaults to 'node-server'.
 *                Other valid values: 'cloudflare-pages', 'vercel',
 *                'netlify', 'deno-server', 'aws-lambda', etc.
 *                Full list: https://nitro.unjs.io/deploy
 *
 * Spread into defineConfig() when LITRO_MODE=server (default):
 *   export default defineConfig({ ...ssrPreset(), ...rest })
 */
export function ssrPreset(preset = 'node-server'): Partial<NitroConfig> {
  const output = { dir: 'dist/server' };
  return {
    preset,
    output,
    ...legacyDecorators,
    traceDeps: ogTraceDeps,
    modules: [outputDirsModule(output, 'server')],

    // Enables Nitro's AsyncLocalStorage-based event context so in-process
    // defineAction calls can resolve the current H3Event.
    experimental: {
      asyncContext: true,
    },
  };
}

import { defineConfig } from 'nitro';
import type { Nitro } from 'nitro/types';
import { resolve } from 'node:path';
import { ssrPreset, ssgPreset } from '@beatzball/litro/config';
import pagesPlugin from '@beatzball/litro/plugins';
import ssgPlugin from '@beatzball/litro/plugins/ssg';
import actionsPlugin from '@beatzball/litro/plugins/actions';

// LITRO_MODE controls the deployment target at build time:
//   LITRO_MODE=server  litro build     (default — Node.js server)
//   LITRO_MODE=static  litro generate  (SSG — static HTML for CDN)
const mode = process.env.LITRO_MODE ?? 'server';

// Tell the adapter resolver to use Elena.
process.env.LITRO_ADAPTER = 'elena';

export default defineConfig({
  ...(mode === 'static' ? ssgPreset() : ssrPreset()),

  serverDir: 'server',

  publicAssets: [
    { dir: 'dist/client', baseURL: '/_litro/' },
    { dir: 'public',      baseURL: '/',        maxAge: 0 },
  ],

  ignore: ['**/middleware/vite-dev.ts'],
  handlers: [
    {
      route: '/**',
      middleware: true,
      handler: resolve('./server/middleware/vite-dev.ts'),
      env: 'dev',
    },
    {
      route: '/__litro/action/:id',
      method: 'POST',
      handler: resolve('./server/stubs/action-handler.ts'),
    },
  ],

  hooks: {
    'build:before': async (nitro: Nitro) => {
      // HTMLElement + customElements shim must exist before page modules
      // are imported by the page scanner (jiti evaluates them at build time).
      await import('@beatzball/litro/adapter/elena/ssr-shim');
      await pagesPlugin(nitro);
      await ssgPlugin(nitro);
      await actionsPlugin(nitro);
    },
  },

  builder: 'rolldown',

  compatibilityDate: '2025-01-01',

  routeRules: {
    '/__litro/action/**': {
      headers: { 'cache-control': 'no-store' },
    },
    // Only the hashed chunks are immutable. app.js keeps one name in every
    // build, so a browser must ask again each time; the page loads it as
    // app.js?v=<content hash>, which changes with each deploy.
    '/_litro/assets/**': {
      headers: { 'cache-control': 'public, max-age=31536000, immutable' },
    },
    '/_litro/app.js': {
      headers: { 'cache-control': 'no-cache' },
    },
    '/__litro/action/**': {
      headers: { 'cache-control': 'no-store' },
    },
  },
});

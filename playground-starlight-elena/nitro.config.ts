// Set adapter BEFORE any imports that might read it
process.env.LITRO_ADAPTER = 'elena';

import { defineConfig } from 'nitro';
import type { Nitro } from 'nitro/types';
import { resolve } from 'node:path';
import { ssgPreset } from '@beatzball/litro/config';
import pagesPlugin from '@beatzball/litro/plugins';
import ssgPlugin from '@beatzball/litro/plugins/ssg';
import contentPlugin from '@beatzball/litro/content/plugin';

export default defineConfig({
  ...ssgPreset(),

  serverDir: 'server',

  publicAssets: [
    { dir: 'dist/client', baseURL: '/_litro/' },
    { dir: 'public',      baseURL: '/',        maxAge: 0 },
    { dir: 'content',     baseURL: '/content/', maxAge: 86400 },
  ],

  // Elena does not use legacy decorators — no special esbuild config needed.
  // No externals.inline — Elena has no bundling edge cases.

  ignore: ['**/middleware/vite-dev.ts'],
  handlers: [
    {
      route: '/**',
      middleware: true,
      handler: resolve('./server/middleware/vite-dev.ts'),
      env: 'dev',
    },
  ],

  hooks: {
    'build:before': async (nitro: Nitro) => {
      // Elena page modules extend Elena(HTMLElement). When the SSG plugin
      // uses jiti to import page modules (to call generateRoutes()), the
      // HTMLElement shim must already be in place.
      await import('@beatzball/litro/adapter/elena/ssr-shim');

      await contentPlugin(nitro);
      await pagesPlugin(nitro);
      await ssgPlugin(nitro);
    },
  },

  builder: 'rolldown',

  compatibilityDate: '2025-01-01',

  routeRules: {
    // Only the hashed chunks are immutable. app.js keeps one name in every
    // build, so a browser must ask again each time; the page loads it as
    // app.js?v=<content hash>, which changes with each deploy.
    '/_litro/assets/**': {
      headers: { 'cache-control': 'public, max-age=31536000, immutable' },
    },
    '/_litro/app.js': {
      headers: { 'cache-control': 'no-cache' },
    },
  },
});

// Set adapter BEFORE any imports that might read it
process.env.LITRO_ADAPTER = 'elena';

import { defineConfig } from 'nitro';
import type { Nitro } from 'nitro/types';
import { resolve } from 'node:path';
import { ssgPreset, ssrPreset } from '@beatzball/litro/config';
import pagesPlugin from '@beatzball/litro/plugins';
import ssgPlugin from '@beatzball/litro/plugins/ssg';
import { topStoryIds, askStoryIds, showStoryIds, userIds } from '../hn-shared/fixture-ids.js';

const mode = process.env.LITRO_MODE ?? 'server';
const allStoryIds = [...new Set([...topStoryIds, ...askStoryIds, ...showStoryIds])];

export default defineConfig({
  ...(mode === 'static' ? ssgPreset() : ssrPreset()),

  serverDir: 'server',

  prerender: {
    crawlLinks: false,
    failOnError: false,
    autoSubfolderIndex: true,
    routes: [
      '/', '/ask', '/show',
      ...allStoryIds.map(id => `/story/${id}`),
      ...userIds.map(id => `/user/${id}`),
    ],
  },

  publicAssets: [
    { dir: 'dist/client', baseURL: '/_litro/' },
    { dir: 'public', baseURL: '/', maxAge: 0 },
  ],

  // Elena does not use legacy decorators — no special esbuild config needed.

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
      // HTMLElement + customElements shim must exist before page modules
      // are imported by the page scanner (jiti evaluates them at build time).
      await import('@beatzball/litro/adapter/elena/ssr-shim');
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

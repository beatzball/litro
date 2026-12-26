import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build, copyPublicAssets, createNitro, prepare, prerender } from 'nitro/builder';
import type { Nitro, NitroConfig } from 'nitro/types';
import { ssgPreset, ssrPreset } from '../../config/presets.js';
import type { LitroRoute } from '../../types/route.js';
import { prerenderPagesStatement, reportPrerenderRoutes } from '../ssg.js';

// Runs the four steps of `nitro build` on a small app. Its handler and its
// manifest use the same functions as the page handler and `pagesPlugin`.

const FRAMEWORK = resolve(__dirname, '../../..');
const APP_CONFIG = '__litro_ssg_test_config__';

let root: string;
beforeEach(() => {
  vi.stubEnv('NITRO_PRESET', undefined);
  // Inside the package, so the bundle finds h3 and nitropack.
  root = mkdtempSync(join(FRAMEWORK, '.tmp-ssg-'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const route = (path: string): LitroRoute => ({
  path,
  filePath: '',
  componentTag: 'page-x',
  isDynamic: path.includes(':'),
  isCatchAll: path.includes('(.*)*'),
});

/** `pages` maps a page file to its route and the source of the module. */
async function buildSite(
  pages: Record<string, [path: string, source: string]>,
  config: NitroConfig = ssgPreset(),
): Promise<void> {
  const files = Object.keys(pages);
  files.forEach((file, i) => writeFileSync(join(root, `page${i}.ts`), pages[file][1]));
  mkdirSync(join(root, 'server/routes'), { recursive: true });
  writeFileSync(
    join(root, 'server/routes/[...].mjs'),
    `import { defineEventHandler, getRequestURL, setResponseHeader } from 'nitro/h3';
     import '#test-manifest';
     import { takePrerenderRoutes } from ${JSON.stringify(join(FRAMEWORK, 'src/runtime/prerender-routes.ts'))};
     export default defineEventHandler(async (event) => {
       const routes = await takePrerenderRoutes();
       setResponseHeader(event, 'x-nitro-prerender', routes.map(encodeURIComponent).join(','));
       setResponseHeader(event, 'content-type', 'text/html');
       return '<p>' + decodeURI(getRequestURL(event).pathname) + '</p>';
     });`,
  );
  writeFileSync(join(root, 'nitro.config.mjs'), `export default globalThis.${APP_CONFIG};\n`);
  (globalThis as Record<string, unknown>)[APP_CONFIG] = {
    srcDir: 'server',
    logLevel: 0,
    compatibilityDate: '2025-01-01',
    ...config,
    hooks: {
      'build:before': (nitro: Nitro) => {
        reportPrerenderRoutes(nitro);
        nitro.options.virtual['#test-manifest'] =
          files.map((_, i) => `import * as _page${i} from ${JSON.stringify(join(root, `page${i}.ts`))};`).join('\n') +
          `\nglobalThis.__litro_test_pages__ = [${files.map((_, i) => `_page${i}`)}];` +
          prerenderPagesStatement(nitro, files.map((file) => ({ file, route: route(pages[file][0]) })));
      },
    },
  };
  const nitro = await createNitro({ rootDir: root, dev: false });
  try {
    await prepare(nitro);
    await copyPublicAssets(nitro);
    await prerender(nitro);
    await build(nitro);
  } finally {
    await nitro.close();
  }
}

const has = (path: string, dir = 'dist/static') => existsSync(join(root, dir, path, 'index.html'));

const HOME: [string, string] = ['/', 'export default 1;'];
const slugs = (body: string): [string, string] =>
  ['/blog/:slug', `export async function generateRoutes() { ${body} }`];

describe('static build', () => {
  it('has the pages of generateRoutes() and unlinked pages, though nothing links to them', async () => {
    await buildSite({
      'pages/index.ts': HOME,
      'pages/unlinked.ts': ['/unlinked', 'export default 1;'],
      'pages/blog/[slug].ts': slugs(`return ['/blog/a', 'blog/b', '/blog/caf\u00e9, two'];`),
      'pages/docs/[...slug].ts': ['/docs/:slug(.*)*', `export const generateRoutes = () => ['/docs/x/y'];`],
    });
    for (const page of ['', 'unlinked', 'blog/a', 'blog/b', 'blog/caf\u00e9, two', 'docs/x/y']) {
      expect(has(page), page || '/').toBe(true);
    }
  });

  it('has the pages of a class with a decorated `declare` field, as the 11ty-blog recipe writes it', async () => {
    // jiti could not load such a file, so the build only warned, and a tag page
    // that no page linked to was missing.
    await buildSite(
      {
        'pages/index.ts': HOME,
        'pages/tags/[tag].ts': [
          '/tags/:tag',
          `const state = () => (_target: object, _key: string) => {};
           export default class TagPage { @state() declare serverData: { tag: string } | null; }
           export async function generateRoutes(): Promise<string[]> { return ['/tags/welcome']; }`,
        ],
      },
      {
        ...ssgPreset(),
        esbuild: {
          options: {
            tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } },
          },
        },
      },
    );
    expect(has('tags/welcome')).toBe(true);
  });

  it('has them when prerender.routes lists something else and links are not crawled', async () => {
    const preset = ssgPreset();
    await buildSite(
      { 'pages/index.ts': HOME, 'pages/blog/[slug].ts': slugs(`return ['/blog/a'];`) },
      { ...preset, prerender: { ...preset.prerender, crawlLinks: false, routes: ['/other'] } },
    );
    expect(has('')).toBe(true);
    expect(has('blog/a')).toBe(true);
  });

  it('leaves out what prerender.ignore names', async () => {
    const preset = ssgPreset();
    await buildSite(
      { 'pages/index.ts': HOME, 'pages/blog/[slug].ts': slugs(`return ['/blog/a', '/blog/draft'];`) },
      { ...preset, prerender: { ...preset.prerender, ignore: ['/blog/draft'] } },
    );
    expect(has('blog/a')).toBe(true);
    expect(has('blog/draft')).toBe(false);
  });

  it.each([
    ['throws', `throw new Error('no database');`, 'generateRoutes() in pages/blog/[slug].ts failed: no database'],
    ['returns no array', `return 'x';`, 'generateRoutes() in pages/blog/[slug].ts must return an array'],
    ['returns no strings', `return [{ slug: 'a' }];`, 'generateRoutes() in pages/blog/[slug].ts must return an array'],
  ])('stops and names the file when generateRoutes() %s', async (_name, body, message) => {
    await expect(
      buildSite({ 'pages/index.ts': HOME, 'pages/blog/[slug].ts': slugs(body) }),
    ).rejects.toThrow(message);
  });

  it('warns, and goes on, when a page with parameters has no generateRoutes()', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await buildSite({ 'pages/index.ts': HOME, 'pages/blog/[slug].ts': ['/blog/:slug', 'export default 1;'] });
    expect(warn.mock.calls.flat().join('\n')).toContain('pages/blog/[slug].ts has no generateRoutes export');
    expect(has('')).toBe(true);
  });
});

describe('server build', () => {
  it('prerenders only the routes the app lists', async () => {
    await buildSite(
      { 'pages/index.ts': HOME, 'pages/about.ts': ['/about', ''], 'pages/blog/[slug].ts': slugs(`return ['/blog/a'];`) },
      { ...ssrPreset(), prerender: { routes: ['/about'], autoSubfolderIndex: true } },
    );
    expect(has('about', 'dist/server/public')).toBe(true);
    expect(has('', 'dist/server/public')).toBe(false);
    expect(has('blog/a', 'dist/server/public')).toBe(false);
  });
});

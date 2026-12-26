import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import type { Nitro } from 'nitro/types';
import pagesPlugin from '../pages.js';
import { staticSiteModule } from '../ssg.js';

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function manifest(preset: string, isStatic: boolean): Promise<string> {
  root = mkdtempSync(join(tmpdir(), 'litro-pages-prerender-'));
  mkdirSync(join(root, 'pages/blog'), { recursive: true });
  for (const file of ['blog/[slug].ts', 'index.ts', 'zoo.ts']) writeFileSync(join(root, 'pages', file), '');
  const nitro = {
    options: {
      plugins: [] as string[],
      rootDir: root,
      buildDir: join(root, '.nitro'),
      output: { dir: join(root, 'dist'), serverDir: join(root, 'dist/server'), publicDir: join(root, 'dist/public') },
      preset,
      dev: false,
      publicAssets: [],
      virtual: {} as Record<string, string>,
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    hooks: { hook: vi.fn() },
  };
  if (isStatic) staticSiteModule(nitro as unknown as Nitro);
  await pagesPlugin(nitro as unknown as Nitro);
  return nitro.options.virtual['#litro/page-manifest'];
}

describe('pagesPlugin: pages for the prerenderer', () => {
  it('pairs each page with its own import', async () => {
    const source = await manifest('nitro-prerender', true);
    // The routes are sorted differently from the files: /blog/:slug is last there.
    expect(source).toMatch(/import \* as _page0 from "[^"]*blog\/\[slug\]\.ts"/);
    expect(source).toContain('{ path: "/blog/:slug", file: "pages/blog/[slug].ts", module: _page0 }');
    expect(source).toContain('{ path: "/", file: "pages/index.ts" }');
    expect(source).toContain('{ path: "/zoo", file: "pages/zoo.ts" }');
  });

  it.each([
    ['the build that ships', 'static', true],
    ['a server app that prerenders some routes', 'nitro-prerender', false],
  ])('adds nothing to %s', async (_name, preset, isStatic) => {
    expect(await manifest(preset, isStatic)).not.toContain('__litro_prerender_pages__');
  });
});

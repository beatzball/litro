import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createNitro, prepare } from 'nitro/builder';
import type { Nitro, NitroConfig } from 'nitro/types';
import { ssgPreset, ssrPreset } from '../presets.js';
import { isInside, keepServerPrivate } from '../output-dirs.js';
import pagesPlugin from '../../plugins/pages.js';

// These tests run Nitro's own config loading and its own `prepare()`, the step
// that empties the output folders. Nothing is bundled.

// Real, except where a test needs a `node_modules` on another disk.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

let root: string;
const open: Nitro[] = [];
const APP_CONFIG = '__litro_test_nitro_config__';

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'litro-output-')));
  for (const name of ['NITRO_PRESET', 'SERVER_PRESET']) vi.stubEnv(name, undefined);
  mkdirSync(join(root, 'dist/client/assets'), { recursive: true });
  mkdirSync(join(root, 'dist/server/server'), { recursive: true });
  mkdirSync(join(root, 'dist/static'), { recursive: true });
  mkdirSync(join(root, 'server'));
  writeFileSync(join(root, 'dist/client/app.js'), '// client');
  writeFileSync(join(root, 'dist/server/server/index.mjs'), '// server');
  writeFileSync(join(root, 'dist/static/index.html'), '<p>static</p>');
  // A config FILE, as in an app: a preset passed to createNitro() directly
  // would win over NITRO_PRESET.
  writeFileSync(join(root, 'nitro.config.mjs'), `export default globalThis.${APP_CONFIG};\n`);
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((nitro) => nitro.close()));
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function load(config: NitroConfig, options: { dev?: boolean } = {}): Promise<Nitro> {
  (globalThis as Record<string, unknown>)[APP_CONFIG] = {
    serverDir: 'server',
    logLevel: 0,
    compatibilityDate: '2025-01-01',
    publicAssets: [{ dir: 'dist/client', baseURL: '/_litro/' }],
    ...config,
  };
  const nitro = await createNitro({ rootDir: root, dev: options.dev ?? false });
  open.push(nitro);
  return nitro;
}

function folders(nitro: Nitro) {
  const { dir, serverDir, publicDir } = nitro.options.output;
  return {
    dir: relative(root, dir),
    server: relative(root, serverDir),
    public: relative(root, publicDir),
  };
}

const clientDir = (nitro: Nitro) =>
  nitro.options.publicAssets.find((asset: { dir: string; baseURL?: string }) => asset.baseURL?.endsWith('/_litro'))!.dir;

const NETLIFY = {
  dir: '.netlify/v1/functions',
  server: '.netlify/v1/functions/server',
  public: 'dist',
};
const VERCEL = {
  dir: '.vercel/output',
  server: '.vercel/output/functions/__server.func',
  public: '.vercel/output/static',
};
const DIST_SERVER = {
  dir: 'dist/server',
  server: 'dist/server/server',
  public: 'dist/server/public',
};

describe('output folders per target', () => {
  it.each([
    ['netlify', NETLIFY],
    ['vercel', VERCEL],
    ['node-server', DIST_SERVER],
    ['node-cluster', DIST_SERVER],
    ['bun', DIST_SERVER],
    ['aws-lambda', DIST_SERVER],
    ['deno-deploy', DIST_SERVER],
    ['cloudflare_module', DIST_SERVER],
    // `_worker.js` at the public root: Cloudflare runs it and never serves it.
    ['cloudflare-pages', { dir: 'dist/server', server: 'dist/server/_worker.js', public: 'dist/server' }],
  ])('NITRO_PRESET=%s', async (preset, expected) => {
    vi.stubEnv('NITRO_PRESET', preset);
    expect(folders(await load(ssrPreset()))).toEqual(expected);
  });

  it('defaults to dist/server', async () => {
    expect(folders(await load(ssrPreset()))).toEqual(DIST_SERVER);
  });

  it('reads the target from SERVER_PRESET', async () => {
    vi.stubEnv('SERVER_PRESET', 'netlify');
    expect(folders(await load(ssrPreset()))).toEqual(NETLIFY);
  });

  it('reads the target from the argument', async () => {
    expect(folders(await load(ssrPreset('vercel')))).toEqual(VERCEL);
  });

  it('reads the target from a `preset` key after the spread', async () => {
    expect(folders(await load({ ...ssrPreset(), preset: 'netlify' }))).toEqual(NETLIFY);
  });

  it('puts a base path into the public folder', async () => {
    const nitro = await load({ ...ssrPreset('netlify'), baseURL: '/shop/' });
    expect(folders(nitro).public).toBe('dist/shop');
  });

  // Nitro v2 picked `netlify-legacy` here. Nitro v3 has one Netlify target.
  it('handles Netlify without a compatibilityDate', async () => {
    const nitro = await load({ ...ssrPreset('netlify'), compatibilityDate: undefined });
    expect(nitro.options.preset).toBe('netlify');
    expect(folders(nitro)).toEqual(NETLIFY);
  });

  it.each(['vercel-edge', 'vercel_edge', 'azure'])('refuses %s, which Nitro v3 removed', async (preset) => {
    vi.stubEnv('NITRO_PRESET', preset);
    await expect(load(ssrPreset())).rejects.toThrow('Nitro entry is missing');
  });

  it('keeps an output the app chose', async () => {
    const output = { dir: 'out', serverDir: 'out/fn', publicDir: 'out/www' };
    const nitro = await load({ ...ssrPreset('netlify'), output });
    expect(folders(nitro)).toEqual({ dir: 'out', server: 'out/fn', public: 'out/www' });
  });

  it.each([undefined, 'netlify', 'vercel'])('keeps dist/static for a static site (%s)', async (preset) => {
    vi.stubEnv('NITRO_PRESET', preset);
    expect(folders(await load(ssgPreset()))).toMatchObject({ dir: 'dist/static', public: 'dist/static' });
  });
});

describe('the server bundle is never in the public folder', () => {
  async function serverDir(config: NitroConfig): Promise<Nitro> {
    const nitro = await load(config);
    keepServerPrivate(nitro);
    return nitro;
  }

  it.each([
    'netlify', 'netlify-edge', 'vercel', 'node', 'node-server', 'node-cluster', 'bun',
    'aws-lambda', 'deno-deploy', 'deno-server', 'azure-swa', 'cloudflare_module',
  ])('for %s, in server and static mode', async (preset) => {
    vi.stubEnv('NITRO_PRESET', preset);
    for (const config of [ssrPreset(), ssgPreset()]) {
      const { output } = (await serverDir(config)).options;
      expect(isInside(output.publicDir, output.serverDir)).toBe(false);
      expect(isInside(output.publicDir, output.dir)).toBe(false);
    }
  });

  it('for an app that replaced the preset modules', async () => {
    const { output } = (await serverDir({ ...ssrPreset('netlify'), modules: [] })).options;
    expect(relative(root, output.publicDir)).toBe('dist');
    expect(relative(root, output.serverDir)).toBe('node_modules/.nitro/output/server');
  });

  it('for an app that chose such an output', async () => {
    const output = { dir: 'dist', publicDir: 'dist' };
    const nitro = await serverDir({ ...ssrPreset(), output });
    expect(folders(nitro)).toEqual({
      dir: 'node_modules/.nitro/output', server: 'node_modules/.nitro/output/server', public: 'dist',
    });
  });

  // Netlify publishes `dist`, also when Nitro's public folder is `dist/shop`.
  it.each(['/shop/', '/a/b/'])('for an app without the preset modules, below %s', async (baseURL) => {
    const nitro = await serverDir({ ...ssrPreset('netlify'), modules: [], baseURL });
    expect(folders(nitro)).toEqual({
      dir: 'node_modules/.nitro/output', server: 'node_modules/.nitro/output/server', public: join('dist', baseURL, '.'),
    });
  });

  it.each(['/shop/', '/public/', '/server/'])('and stays in place when it is private already, below %s', async (baseURL) => {
    const nitro = await serverDir({ ...ssrPreset(), baseURL });
    expect(folders(nitro).server).toBe('dist/server/server');
  });

  it.each(['/', '/shop/'])('leaves the Cloudflare Pages worker where Cloudflare looks for it (%s)', async (baseURL) => {
    const nitro = await serverDir({ ...ssrPreset('cloudflare-pages'), baseURL });
    expect(folders(nitro).server).toBe('dist/server/_worker.js');
  });

  it('because the pages plugin, which every app calls, checks it', async () => {
    mkdirSync(join(root, 'pages'));
    writeFileSync(join(root, 'pages/index.ts'), 'export default class P {}');
    const nitro = await load({ ...ssrPreset('netlify'), modules: [] });
    expect(folders(nitro).server).toBe('dist/server/server');
    await pagesPlugin(nitro);
    expect(folders(nitro).server).toBe('node_modules/.nitro/output/server');
  });
});

describe('the client build survives the emptying of the output folders', () => {
  it.each(['netlify', 'vercel', 'node-server', 'cloudflare-pages'])('%s', async (preset) => {
    vi.stubEnv('NITRO_PRESET', preset);
    const nitro = await load(ssrPreset());
    await prepare(nitro);
    expect(existsSync(join(clientDir(nitro), 'app.js'))).toBe(true);
  });

  it('is left in dist/client when nothing deletes it', async () => {
    const nitro = await load(ssrPreset());
    expect(relative(root, clientDir(nitro))).toBe('dist/client');
  });

  it('is found again by the prerenderer, which loads the config a second time', async () => {
    vi.stubEnv('NITRO_PRESET', 'netlify');
    const nitro = await load(ssrPreset());
    await prepare(nitro);
    const renderer = await createNitro({ ...nitro.options._config, rootDir: root, preset: 'nitro-prerender' });
    open.push(renderer);
    expect(clientDir(renderer)).toBe(clientDir(nitro));
  });

  it('is found by a second nitro build, and replaced by a new client build', async () => {
    vi.stubEnv('NITRO_PRESET', 'netlify');
    await prepare(await load(ssrPreset()));
    const again = await load(ssrPreset());
    await prepare(again);
    expect(existsSync(join(clientDir(again), 'app.js'))).toBe(true);

    mkdirSync(join(root, 'dist/client'), { recursive: true });
    writeFileSync(join(root, 'dist/client/main.js'), '// new build');
    const rebuilt = await load(ssrPreset());
    await prepare(rebuilt);
    expect(existsSync(join(clientDir(rebuilt), 'main.js'))).toBe(true);
    expect(existsSync(join(clientDir(rebuilt), 'app.js'))).toBe(false);
  });
});

describe('moving the client build', () => {
  const app = (nitro: Nitro) => existsSync(join(clientDir(nitro), 'app.js'));

  it('never touches another folder when the client build is above the app', async () => {
    const top = root;
    root = join(top, 'r/apps/web');
    try {
      mkdirSync(join(root, 'server'), { recursive: true });
      mkdirSync(join(root, 'dist/client'), { recursive: true });
      writeFileSync(join(root, 'dist/client/mine.txt'), 'mine');
      writeFileSync(join(root, 'nitro.config.mjs'), `export default globalThis.${APP_CONFIG};\n`);
      const nitro = await load({
        ...ssrPreset(),
        output: { dir: '../../../out', publicDir: '../../../dist' },
        publicAssets: [{ dir: '../../../dist/client', baseURL: '/_litro/' }],
      });
      await prepare(nitro);
      expect(existsSync(join(root, 'dist/client/mine.txt'))).toBe(true);
      expect(isInside(join(root, 'node_modules/.litro/assets'), clientDir(nitro))).toBe(true);
      expect(app(nitro)).toBe(true);
    } finally {
      root = top;
    }
  });

  it('works when node_modules is on another disk', async () => {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
    });
    const nitro = await load(ssrPreset('netlify'));
    expect(existsSync(join(root, 'dist/client'))).toBe(false);
    await prepare(nitro);
    expect(app(nitro)).toBe(true);
  });

  it('copies what a link points to, and keeps the original', async () => {
    mkdirSync(join(root, 'cache'));
    renameSync(join(root, 'dist/client'), join(root, 'cache/client'));
    symlinkSync('../cache/client', join(root, 'dist/client'));
    const nitro = await load(ssrPreset('netlify'));
    await prepare(nitro);
    expect(app(nitro)).toBe(true);
    expect(existsSync(join(root, 'cache/client/app.js'))).toBe(true);
  });
});

describe('dev', () => {
  it.each([
    ['ssrPreset', () => ssrPreset()],
    ['ssgPreset', () => ssgPreset()],
  ])('%s: a dev start keeps the last build', async (_name, preset) => {
    const nitro = await load(preset(), { dev: true });
    await prepare(nitro);
    expect(relative(root, nitro.options.output.dir)).toBe('node_modules/.nitro/dev');
    for (const file of ['dist/server/server/index.mjs', 'dist/static/index.html', 'dist/client/app.js']) {
      expect(existsSync(join(root, file)), file).toBe(true);
    }
  });
});

describe('isInside', () => {
  it.each([
    ['/a', '/a', true],
    ['/a', '/a/b', true],
    ['/a', '/a/..b', true],
    ['/a', '/ab', false],
    ['/a/b', '/a', false],
  ])('%s, %s: %s', (parent, child, expected) => {
    expect(isInside(parent, child)).toBe(expected);
  });
});

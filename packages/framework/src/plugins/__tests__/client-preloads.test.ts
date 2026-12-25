import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build } from 'vite';
import { litroEntryPlugin } from '../../vite/entry.js';
import { clientPreloadsStatement, computeClientPreloads } from '../client-preloads.js';

let roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map(r => rm(r, { recursive: true, force: true })));
  roots = [];
});

async function write(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'litro-preloads-'));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}

const ROUTES = `export const routes = [
  { path: '/', action: async () => { await import('./pages/home.js'); }, component: 'page-home' },
  { path: '/about', action: async () => { await import('./pages/about.js'); }, component: 'page-about' },
];`;
const APP = {
  'routes.js': ROUTES,
  'runtime.js': `export const start = r => { globalThis.started = [r, 'runtime-marker']; };`,
  'shared.js': `export const shared = () => 'shared-marker';`,
  'pages/home.js': `import { shared } from '../shared.js';\nglobalThis.home = () => [shared(), 'home-marker', import('../later.js')];`,
  'pages/about.js': `import { shared } from '../shared.js';\nglobalThis.about = shared() + 'about-marker';`,
  'later.js': `globalThis.later = 'later-marker';`,
  'hook.js': `globalThis.hook = 'hook-marker';`,
};

async function built(files: Record<string, string>, minify = true): Promise<string> {
  const root = await write({ ...APP, ...files });
  await build({
    root,
    configFile: false,
    logLevel: 'silent',
    base: '/_litro/',
    plugins: [litroEntryPlugin()],
    build: {
      outDir: 'dist/client',
      minify: minify ? 'oxc' : false,
      rollupOptions: { input: join(root, 'app.js'), output: { entryFileNames: '[name].js' } },
    },
  });
  return join(root, 'dist/client');
}

/** Which of the fixture's markers the listed files hold. */
async function markers(clientDir: string, files: string[]): Promise<string[]> {
  const code = (await Promise.all(files.map(f => readFile(join(clientDir, f), 'utf-8')))).join('\n');
  return [...new Set(code.match(/\w+-marker/g) ?? [])].sort();
}

describe('computeClientPreloads on a real client build', () => {
  for (const minify of [true, false]) {
    it(`follows a two-statement Lit entry (minify: ${minify})`, async () => {
      const dir = await built(
        {
          'app.js': `import './hook.js';\nvoid import('./app-main.js');`,
          'app-main.js': `import { start } from './runtime.js';\nimport { routes } from './routes.js';\nstart(routes);`,
        },
        minify,
      );
      const lists = (await computeClientPreloads(dir))!;
      expect(lists.entry).not.toContain('app.js');
      expect(await markers(dir, lists.entry)).toEqual(['hook-marker', 'runtime-marker']);
      expect(Object.keys(lists.pages).sort()).toEqual(['page-about', 'page-home']);
      // `later.js` is behind an import() that may never run.
      expect(await markers(dir, lists.pages['page-home']!)).toEqual(['home-marker', 'shared-marker']);
      expect(await markers(dir, lists.pages['page-about']!)).toEqual(['about-marker', 'shared-marker']);
      for (const own of Object.values(lists.pages)) {
        expect(new Set(own).size).toBe(own.length);
        for (const f of own) expect(lists.entry).not.toContain(f);
      }
    });
  }

  it('follows a one-file FAST or Elena entry, and does not list every page', async () => {
    const dir = await built({
      'app.js': `import { start } from './runtime.js';\nimport { routes } from './routes.js';\nstart(routes);`,
    });
    const lists = (await computeClientPreloads(dir))!;
    expect(await markers(dir, lists.entry)).toEqual(['runtime-marker']);
    expect(await markers(dir, lists.pages['page-home']!)).toEqual(['home-marker', 'shared-marker']);
  });
});

describe('computeClientPreloads on hand-written files', () => {
  it('lists the router, which the outlet loads in a lifecycle method', async () => {
    const dir = await built({
      'router.js': `export class LitroRouter { mark = 'router-marker'; }`,
      'app.js': `import './hook.js';\nvoid import('./app-main.js');`,
      'app-main.js': `import { routes } from './routes.js';
        class Outlet { async connected() { const { LitroRouter } = await import('./router.js'); new LitroRouter(routes); } }
        globalThis.outlet = new Outlet();
        globalThis.onclick = () => import('./later.js');`,
    });
    const lists = (await computeClientPreloads(dir))!;
    expect(await markers(dir, lists.entry)).toEqual(['hook-marker', 'router-marker']);
  });

  it('leaves out imports that may not run, other origins, and files outside the build', async () => {
    const dir = await write({
      'app.js': `import "./assets/a.js"; import "https://cdn.example/x.js"; import "../../up.js";
if (globalThis.debug) import("./assets/debug.js");
const later = () => import("./assets/later.js");
import("./assets/main.js").then(() => {});`,
      'assets/a.js': `import "./b.js"; import "../app.js";`,
      'assets/b.js': `import "./a.js";`,
      'assets/main.js': '',
    });
    expect(await computeClientPreloads(dir)).toEqual({
      entry: ['assets/a.js', 'assets/b.js', 'assets/main.js'],
      pages: {},
    });
  });

  it('gives nothing when there is no build, or a file is missing', async () => {
    expect(await computeClientPreloads(join(tmpdir(), 'litro-no-such-dir'))).toBeNull();
    expect(await computeClientPreloads(await write({ 'app.js': `import "./gone.js";` }))).toBeNull();
    expect(clientPreloadsStatement(null)).toBe('');
  });

  it('writes a statement that sets the global', () => {
    const statement = clientPreloadsStatement({ entry: ['assets/a.js'], pages: {} });
    expect(statement).toBe('\nglobalThis["__litro_preloads__"] = {"entry":["assets/a.js"],"pages":{}};\n');
  });
});

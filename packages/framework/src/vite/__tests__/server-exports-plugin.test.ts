import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import fastGlob from 'fast-glob';
import { build, createLogger, type Plugin } from 'vite';
import { litroEntryPlugin } from '../entry.js';
import { litroServerExportsPlugin } from '../server-exports.js';

/**
 * Real client builds of small apps. Each marker is a string that must not be
 * in any emitted file.
 */
let root: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'litro-server-exports-')));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const APP = {
  'app.ts': `import { routes } from './routes.js';\n(globalThis as any).routes = routes;\n`,
  // Stands in for the framework: the plugin goes by the imported name.
  'lib/litro.ts': `export const definePageData = (fetcher: any) => ({ __litroPageData: true, fetcher });\n`,
  'lib/element.ts':
    `export const customElement = (n: string) => (c: any) => { customElements.define(n, c); return c; };\n`,
  'tsconfig.json': `{ "compilerOptions": { "experimentalDecorators": true } }`,
};

let count = 0;
interface Built { all: string; code: string; warnings: string[] }

async function buildApp(
  files: Record<string, string>,
  plugins: Plugin[] = [litroServerExportsPlugin()],
): Promise<Built> {
  const dir = join(root, `app-${count++}`);
  const pages = Object.keys(files).filter(f => f.startsWith('pages/'));
  const routes = `export const routes = [${pages
    .map(p => `async () => { await import('./${p.replace(/\.tsx?$/, '.js')}'); }`)
    .join(', ')}];\n`;
  for (const [name, text] of Object.entries({ ...APP, 'routes.ts': routes, ...files })) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  const warnings: string[] = [];
  const logger = createLogger('silent');
  logger.warn = logger.warnOnce = msg => void warnings.push(msg);
  await build({
    root: dir,
    configFile: false,
    customLogger: logger,
    base: '/_litro/',
    plugins,
    build: {
      outDir: 'dist/client',
      sourcemap: true,
      rollupOptions: { input: 'app.ts', output: { entryFileNames: '[name].js' } },
    },
  });
  const out = join(dir, 'dist/client');
  const read = async (glob: string): Promise<string> =>
    (await Promise.all((await fastGlob(glob, { cwd: out, dot: true })).map(f => readFile(join(out, f), 'utf-8')))).join('\n');
  return { all: await read('**/*'), code: await read('**/*.js'), warnings };
}

const PAGE = `
import { definePageData } from '../lib/litro.js';
import { customElement } from '../lib/element.js';
import { query } from '../server/db.js';
import '../src/card.js';
const helper = () => 'marker-helper';
/** marker-comment */
export const pageData = definePageData(async () => ({ a: 'marker-fetcher', b: helper(), c: query() }));
export const routeMeta = { title: 'marker-title' };
export async function generateRoutes(): Promise<string[]> { return ['marker-routes']; }

@customElement('page-home')
export default class HomePage extends HTMLElement {
  greeting: string = 'browser-page';
}
`;
const PARTS = {
  'pages/index.ts': PAGE,
  'server/db.ts': `const pool = new (globalThis as any).Pool('marker-connection');\nexport const query = () => pool.all();\n`,
  'src/card.ts':
    `import { customElement } from '../lib/element.js';\n@customElement('x-card')\nexport class Card extends HTMLElement { t = 'browser-card'; }\n`,
};
const MARKERS = ['marker-helper', 'marker-comment', 'marker-fetcher', 'marker-title', 'marker-routes', 'marker-connection'];

describe('litroServerExportsPlugin', () => {
  it('without the plugin, the server code is in the client build (the fault)', async () => {
    const { all } = await buildApp(PARTS, []);
    for (const m of MARKERS) expect(all).toContain(m);
  });

  it('with the plugin, no server code is in any file, source maps included', async () => {
    const { all, code, warnings } = await buildApp(PARTS);
    for (const m of MARKERS) expect(all).not.toContain(m);
    expect(all).toContain('"sourcesContent"');
    expect(code).toContain('browser-page');
    expect(code).toContain('browser-card');
    expect(code).toMatch(/customElements\.define/);
    expect(warnings).toEqual([]);
  });

  it('litroEntryPlugin() carries it, and two copies warn once', async () => {
    const files = {
      ...PARTS,
      'pages/index.ts': PAGE.replace('const helper', `query.name.toString();\nconst helper`),
    };
    const { all, warnings } = await buildApp(files, [litroServerExportsPlugin(), litroEntryPlugin()]);
    expect(all).not.toContain('marker-fetcher');
    expect(warnings.filter(w => w.includes('"query"'))).toHaveLength(1);

    const alone = await buildApp(PARTS, [litroEntryPlugin()]);
    for (const m of MARKERS) expect(alone.all).not.toContain(m);
  });

  it('follows export * from a page into the module that holds the page', async () => {
    const { all, code } = await buildApp({
      ...PARTS,
      'pages/index.ts': `export * from '../src/shared-page.js';\nexport { default } from '../src/shared-page.js';\n`,
      'src/shared-page.ts': PAGE.replace("'../src/card.js'", "'./card.js'"),
    });
    for (const m of MARKERS) expect(all).not.toContain(m);
    expect(code).toContain('browser-page');
  });

  it('strips a fetcher from a module that browser code also imports', async () => {
    const { all, code } = await buildApp({
      ...PARTS,
      'pages/index.ts': `
import { homeData, format } from '../src/home.js';
export { homeData as pageData };
customElements.define('page-home', class extends HTMLElement { t = format('browser-page'); });`,
      'src/home.ts': `
import { definePageData } from '../lib/litro.js';
import { query } from '../server/db.js';
export const homeData = definePageData(async () => query('marker-fetcher'));
export const format = (x: string) => x + 'browser-format';`,
    });
    expect(all).not.toContain('marker-');
    expect(code).toContain('browser-format');
  });

  it('keeps an element that the page reached only through a removed import', async () => {
    const { all, code } = await buildApp({
      ...PARTS,
      'src/index.ts': `export { Card } from './card.js';\nexport { formatDate } from './format.js';\n`,
      'src/format.ts': `import { query } from '../server/db.js';\nexport const formatDate = () => query();\n`,
      'pages/index.ts': PAGE.replace("import '../src/card.js'", "import { formatDate } from '../src/index.js'").replace(
        'c: query()',
        'c: query(formatDate())',
      ),
    });
    expect(code).toContain('browser-card');
    expect(all).not.toContain('marker-');
    expect(all).not.toContain(root);
  });

  it('stops the build when browser code reads pageData', async () => {
    await expect(
      buildApp({ ...PARTS, 'pages/index.ts': PAGE.replace("'browser-page'", 'String(pageData)') }),
    ).rejects.toThrow(/pages\/index\.ts:14: browser code reads "pageData"/);
  });

  it('says why, when browser code in another module imports what was removed', async () => {
    await expect(
      buildApp({
        ...PARTS,
        'src/card.ts': `import { routeMeta } from '../pages/index.js';\ncustomElements.define('x-card', class extends HTMLElement { t = routeMeta.title; });`,
      }),
    ).rejects.toThrow(/src\/card\.ts imports "routeMeta" from pages\/index\.ts/);
  });

  it('stops the build for a fetcher it cannot remove', async () => {
    const shapes: Record<string, Record<string, string>> = {
      'src/card.ts': {
        'src/card.ts': `import { definePageData } from '../lib/litro.js';\n(globalThis as any).all = { home: definePageData(async () => 1) };`,
      },
      'pages/index.ts': {
        'pages/index.ts': PAGE.replace('greeting:', `static loader = definePageData(async () => query());\n  greeting:`),
      },
    };
    for (const [file, files] of Object.entries(shapes)) {
      await expect(buildApp({ ...PARTS, ...files }), file).rejects.toThrow(`${file} calls definePageData() in a place`);
    }
  });

  const DP = `import { definePageData } from '../lib/litro.js';\n`;
  const NS = `import * as litro from '../lib/litro.js';\n`;
  // How an app can come to its own name → [the module with the name, how data.ts imports it, the call].
  const ALIASES: Record<string, [dp: string, head: string, call: string]> = {
    'a renamed re-export': [`export { definePageData as dp } from '../lib/litro.js';`, `import { dp } from './dp.js';`, 'dp'],
    'a renamed export of an import': [`${DP}export { definePageData as dp };`, `import { dp } from './dp.js';`, 'dp'],
    'a namespace of the app': [`${DP}export { definePageData as dp };`, `import * as own from './dp.js';`, 'own.dp'],
    'a constant': [`${NS}export const dp = litro.definePageData;`, `import { dp } from './dp.js';`, 'dp'],
    'a constant of a constant': [`${DP}const a = definePageData;\nexport const dp = a as any;`, `import { dp } from './dp.js';`, 'dp'],
    'a default export': [`${NS}export default litro.definePageData;`, `import load from './dp.js';`, 'load'],
    'an object': [`${DP}export const api = { load: definePageData };`, `import { api } from './dp.js';`, 'api.load'],
    'an object in an object': [`${DP}const a = { load: definePageData };\nexport default { ...a, x: 1 };`, `import api from './dp.js';`, 'api.load'],
    destructuring: [`${NS}export const { definePageData: dp } = litro;`, `import { dp } from './dp.js';`, 'dp'],
    'a constant in the same module': [`${DP}export { definePageData as dp };`, `import { dp } from './dp.js';\nconst load = dp;`, 'load'],
    'a namespace member in the same module': ['', `${NS}const load = litro.definePageData;`, 'load'],
    'a quoted name': ['', `${NS}const l = litro;`, `l['definePageData']`],
    'export * as': [`export * as inner from './again.js';`, `import { inner } from './dp.js';`, 'inner.dp'],
    'modules in a circle': [`export * from './again.js';\nexport * from './last.js';`, `import { dp } from './dp.js';`, 'dp'],
  };
  const MORE = {
    'src/again.ts': `export * from './dp.js';\nexport { definePageData as dp } from '../lib/litro.js';`,
    'src/last.ts': `export * from './again.js';`,
  };
  for (const [name, [dp, head, call]] of Object.entries(ALIASES)) {
    const app = (posts: string): Record<string, string> => ({
      ...PARTS,
      ...MORE,
      'src/dp.ts': dp,
      'src/data.ts': `import { query } from '../server/db.js';\n${head}\n${posts}\nexport const size = 'browser-size';`,
      'pages/index.ts': PAGE.replace("import { query } from '../server/db.js'", "import { posts, size } from '../src/data.js'")
        .replace(/export const pageData.*/, 'export const pageData = posts;')
        .replace("'browser-page'", "'browser-page' + size"),
    });
    it(`removes a fetcher made with definePageData under another name: ${name}`, async () => {
      const { all, code, warnings } = await buildApp(app(`export const posts = ${call}(async () => query() + 'marker-fetcher');`));
      expect(warnings).toEqual([]);
      expect(all).not.toContain('marker-fetcher');
      expect(all).not.toContain('marker-connection');
      expect(code).toContain('browser-size');
    });
    it(`stops the build when that fetcher sits in an object: ${name}`, async () => {
      await expect(buildApp(app(`export const posts = { d: ${call}(async () => query()) };`))).rejects.toThrow(
        /src\/data\.ts:\d+ calls definePageData\(\) in a place/,
      );
    });
  }

  const MISSED: Record<string, [dp: string, posts: string]> = {
    'set inside a function': [
      `${DP}export const api = { load: definePageData };`,
      `import { api } from './dp.js';\nexport const posts = (() => { const go = api.load; return go(async () => 'marker-fetcher'); })();`,
    ],
    'from a nested pattern': [
      `${DP}export const api = { a: { load: definePageData } };`,
      `import { api } from './dp.js';\nconst { a: { load } } = api;\nexport const posts = load(async () => 'marker-fetcher');`,
    ],
    'returned by a function': [
      `${DP}export const get = () => definePageData;`,
      `import { get } from './dp.js';\nexport const posts = get()(async () => 'marker-fetcher');`,
    ],
    'in the same module': ['', `${DP}let load: any;\nload = definePageData;\nexport const posts = load(async () => 'marker-fetcher');`],
  };
  for (const [name, [dp, posts]] of Object.entries(MISSED)) {
    it(`warns about a name that it cannot follow: ${name}`, async () => {
      const { all, warnings } = await buildApp({
        ...PARTS,
        'src/dp.ts': dp,
        'src/data.ts': posts,
        'src/card.ts': `import { posts } from './data.js';\n(globalThis as any).x = posts;`,
      });
      expect(all).toContain('marker-fetcher'); // if this is gone, Litro follows it now
      expect(warnings.join()).toMatch(/src\/(?:dp|data)\.ts:\d+: definePageData gets another name here/);
    });
  }

  it('does not mistake other code for a fetcher under another name', async () => {
    const { code, warnings } = await buildApp({
      ...PARTS,
      'src/types.ts': `export type definePageData = 1;`,
      'src/make.ts': `export { type definePageData as make } from './types.js';\nexport * from './real.js';`,
      'src/real.ts': `export const make = (f: any) => f;`,
      'src/dp.ts': `export { definePageData as dp } from '../lib/litro.js';`,
      'src/card.ts': `import { make } from './make.js';\nimport { dp } from './dp.js';\n(globalThis as any).x = [dp];
const run = (dp: any) => dp(() => 'browser-card');\nexport const unused = dp(async () => 1), card = make(() => run((f: any) => f())), inner = (dp: any) => dp(() => 'browser-inner');
customElements.define('x-card', class extends HTMLElement { t = [card(), inner]; });`,
    });
    expect(code).toContain('browser-card');
    expect(code).toContain('browser-inner');
    // Not one of them is an error. `dp` is there as a plain value, and the build says so.
    expect(warnings).toHaveLength(2);
    expect(warnings.join()).toContain('src/dp.ts:1: definePageData gets another name here');
  });

  it('leaves a file that is not plain JavaScript to the plugin that reads it', async () => {
    const reader: Plugin = {
      name: 'reader',
      load: id => (id.endsWith('/odd.js') ? `export const odd = 'browser-odd';` : null),
    };
    const { code } = await buildApp(
      { ...PARTS, 'src/odd.js': `@@ not javascript`, 'src/card.ts': `import { odd } from './odd.js';\n(globalThis as any).odd = odd;` },
      [litroServerExportsPlugin(), reader],
    );
    expect(code).toContain('browser-odd');
  });

  it('leaves alone a constant made with another imported function', async () => {
    const { code } = await buildApp({
      ...PARTS,
      'src/make.ts': `export const definePage = (f: any) => f;\nexport { definePage as dp };`,
      'src/card.ts': `import { dp } from './make.js';\nexport const card = dp(() => 'browser-card');
customElements.define('x-card', class extends HTMLElement { t = card(); });`,
    });
    expect(code).toContain('browser-card');
  });

  it('does not take a server module for an element', async () => {
    const { all, warnings } = await buildApp({
      ...PARTS,
      'src/services.ts': `import { container } from './container.js';
class UserService { url = 'marker-connection'; }
container.register('user-service', UserService);
const { register } = container;
register('user-service', UserService);
export const formatDate = (d: any) => d;`,
      'src/container.ts': `export const container = { register(_n: string, _c: any) {} };`,
      'pages/index.ts': FETCHER_ONLY('../src/services.js'),
    });
    expect(all).not.toContain('marker-');
    expect(warnings.join()).toContain('src/services.ts:3 container.register()');
  });

  it('does not stop for definePageData without a fetcher, or for the words in a text', async () => {
    const { code } = await buildApp({
      ...PARTS,
      'src/card.ts': `void import('../lib/litro.js').then(m => ((globalThis as any).litro = m));
customElements.define('x-card', class extends HTMLElement { t = 'browser-card definePageData(async () => 1)'; });`,
    });
    expect(code).toContain('__litroPageData');
    expect(code).toContain('browser-card');
  });
});

/** A page whose fetcher is the only code that uses the import. */
const FETCHER_ONLY = (specifier: string, end = ''): string => `
import { definePageData } from '../lib/litro.js';
import { formatDate } from '${specifier}';
export const pageData = definePageData(async () => formatDate('marker-fetcher'));
customElements.define('page-home', class extends HTMLElement { t = 'browser-page'; });${end}`;

describe('exports of a page that the router does not read', () => {
  it('removes a helper that only another page or nothing uses', async () => {
    const { all, warnings } = await buildApp({
      ...PARTS,
      'pages/blog.ts': `import { query } from '../server/db.js';
export async function getPost(slug: string) { return query() + 'marker-post' + slug; }
customElements.define('page-blog', class extends HTMLElement { t = 'browser-blog'; });`,
      'pages/index.ts': FETCHER_ONLY('./blog.js').replace('formatDate }', 'getPost as formatDate }'),
    });
    expect(all).not.toContain('marker-');
    expect(all).toContain('browser-blog');
    expect(warnings).toEqual([]);
  });

  it('stops the build when browser code imports one, also through a namespace', async () => {
    const blog = `export const SIZE = 10;\nexport * from '../src/more.js';\ncustomElements.define('page-blog', class extends HTMLElement {});`;
    const files = { ...PARTS, 'pages/blog.ts': blog, 'src/more.ts': 'export const MORE = 1;' };
    const card = (head: string, value: string): Record<string, string> => ({
      ...files,
      'src/card.ts': `${head}\ncustomElements.define('x-card', class extends HTMLElement { t = ${value}; });`,
    });
    for (const [name, head, value] of [
      ['SIZE', `import { SIZE } from '../pages/blog.js';`, 'SIZE'],
      ['SIZE', `import * as blog from '../pages/blog.js';`, 'blog.SIZE'],
      ['MORE', `import { MORE } from '../pages/blog.js';`, 'MORE'],
    ] as const) {
      await expect(buildApp(card(head, value)), head).rejects.toThrow(
        `src/card.ts imports "${name}" from pages/blog.ts`,
      );
    }
  });
});

describe('a page that re-exports another module', () => {
  const HOME = `
import { definePageData } from '../lib/litro.js';
const pool = new (globalThis as any).Pool('marker-top');
export async function generateRoutes() { return [pool.x, 'marker-routes']; }
export async function paths() { return ['marker-paths']; }
export const pageData = definePageData(async () => 'marker-fetcher');
export const format = (x: string) => x + 'browser-format';
export default class Home extends HTMLElement { t = 'browser-page'; }
customElements.define('page-home', Home);`;
  const forms: Record<string, string> = {
    'by name': `export { default, generateRoutes, pageData } from '../src/home.js';`,
    'with an import first': `import Home, { generateRoutes } from '../src/home.js';\nexport { Home as default, generateRoutes };`,
    'the default only': `import Home from '../src/home.js';\nexport default Home;`,
    'through a second module': `export { default } from '../src/again.js';`,
  };
  for (const [name, page] of Object.entries(forms)) {
    it(name, async () => {
      const { all, code } = await buildApp({
        ...PARTS,
        'pages/index.ts': page,
        'src/home.ts': HOME.replace(/export async function paths.*/, ''),
        'src/again.ts': `export { default, generateRoutes } from './home.js';`,
      });
      expect(all).not.toContain('marker-');
      expect(code).toContain('browser-page');
    });
  }

  it('under another name, and with an export that browser code imports', async () => {
    const { all, code } = await buildApp({
      ...PARTS,
      'pages/index.ts': `export { default, paths as generateRoutes } from '../src/home.js';`,
      'src/home.ts': HOME,
      'pages/other.ts': `import { format } from '../src/home.js';\ncustomElements.define('page-other', class extends HTMLElement { t = format('x'); });`,
    });
    expect(all).not.toContain('marker-');
    expect(code).toContain('browser-format');
  });
});

describe('modules that only a removed import led to', () => {
  const INDEX = `export * from './card.js';\nexport const formatDate = (d: any) => String(d);`;
  const CARD = `class Card extends HTMLElement { t = 'browser-card'; }\n`;
  const forms: Record<string, Record<string, string>> = {
    'an element behind an if': {
      'src/card.ts': `${CARD}if (!customElements.get('x-card')) customElements.define('x-card', Card);`,
    },
    'an element registered by a helper': {
      'src/card.ts': `import { register } from './register.js';\n${CARD}register('x-card', Card);`,
      'src/register.ts': `export const register = (n: string, c: any) => customElements.define(n, c);`,
    },
    'an element registered in a function that the module calls': {
      'src/card.ts': `${CARD}function setup() { customElements.define('x-card', Card); }\nsetup();`,
    },
    'a style sheet': {
      'src/card.ts': `import './card.css';\nexport const x = 1;`,
      'src/card.css': `.browser-card { color: red }`,
    },
    'an element package': {
      'src/card.ts': `export { fmt } from 'ui';`,
      'node_modules/ui/package.json': `{ "name": "ui", "type": "module", "main": "i.js" }`,
      'node_modules/ui/i.js': `export * from './b.js';\nexport const fmt = x => x;`,
      'node_modules/ui/b.js': `class B extends HTMLElement { t = 'browser-card'; }\ncustomElements.define('ui-b', B);`,
    },
    'a package that registers with a method': {
      'src/card.ts': `export { fmt } from 'ui';`,
      'node_modules/ui/package.json': `{ "name": "ui", "type": "module", "main": "i.js" }`,
      'node_modules/ui/i.js': `const kit = { register: (n, c) => customElements.define(n, c) };\nclass B extends HTMLElement { t = 'browser-card'; }\nkit.register('ui-b', B);\nexport const fmt = x => x;`,
    },
  };
  for (const [name, files] of Object.entries(forms)) {
    it(`keeps ${name}, and says so`, async () => {
      const { all, warnings } = await buildApp({
        ...PARTS,
        ...files,
        'src/index.ts': INDEX,
        'pages/index.ts': FETCHER_ONLY('../src/index.js'),
      });
      expect(all).toContain('browser-card');
      expect(all).not.toContain('marker-');
      expect(all).not.toContain(root);
      expect(warnings.join()).toMatch(/pages\/index\.ts: only server code uses the import that leads to /);
      expect(warnings.join()).toContain('anyone can read it');

      // The warning says to import it directly. That has to be the end of it.
      const direct = { 'a style sheet': '../src/card.css', 'an element package': 'ui', 'a package that registers with a method': 'ui' }[name] ?? '../src/card.js';
      const after = await buildApp({
        ...PARTS,
        ...files,
        'src/index.ts': INDEX,
        'pages/index.ts': `import '${direct}';${FETCHER_ONLY('../src/index.js')}`,
      });
      expect(after.all).toContain('browser-card');
      expect(after.warnings).toEqual([]);
    });
  }

  it('keeps an element when the page ends with a comment and no line break', async () => {
    const { code } = await buildApp({
      ...PARTS,
      'src/index.ts': INDEX,
      'pages/index.ts': FETCHER_ONLY('../src/index.js', '\n// the end'),
    });
    expect(code).toContain('browser-card');
  });

  it('keeps an element that the page re-exports, without a warning', async () => {
    const { code, warnings } = await buildApp({
      ...PARTS,
      'pages/index.ts': PAGE.replace("import '../src/card.js'", "export { Card } from '../src/card.js'"),
    });
    expect(code).toContain('browser-card');
    expect(warnings).toEqual([]);
  });

  it('is silent about Litro itself', async () => {
    const { code, warnings } = await buildApp({
      ...PARTS,
      'node_modules/@beatzball/litro/package.json': `{ "name": "@beatzball/litro", "type": "module", "main": "../../../lib/outlet.ts" }`,
      'lib/outlet.ts': `export * from './litro.js';\nexport * from './mixin.js';\ncustomElements.define('litro-outlet', class extends HTMLElement {});`,
      'lib/mixin.ts': `export const Page = mixin();\ndeclare const mixin: any;`,
      'pages/index.ts': FETCHER_ONLY('../src/start.js').replace('../lib/litro.js', '@beatzball/litro'),
      'src/start.ts': `import { Page } from '@beatzball/litro';\nexport const formatDate = (d: any) => [d, Page];`,
    });
    expect(code).toContain('litro-outlet');
    expect(warnings).toEqual([]);
  });

  it('names code that ran on load and is gone, unless other browser code still runs it', async () => {
    const files = {
      ...PARTS,
      'src/start.ts': `document.title = 'x';\nstartAnalytics('secret');\nexport const formatDate = (d: any) => d;\ndeclare const startAnalytics: any;`,
      'pages/index.ts': FETCHER_ONLY('../src/start.js').replace('export const', 'const theme = formatDate(1);\nexport const').replace("('marker", "(theme + 'marker"),
    };
    const { warnings } = await buildApp(files);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/leaves out this code/);
    expect(warnings[0]).toContain('pages/index.ts:4 formatDate()');
    expect(warnings[0]).toContain('src/start.ts:1 document.title = ...');
    expect(warnings[0]).toContain('src/start.ts:2 startAnalytics()');
    expect(warnings[0]).not.toContain('secret');

    const kept = await buildApp({ ...files, 'app.ts': `import './src/start.js';\n${APP['app.ts']}` });
    expect(kept.warnings.join()).not.toContain('src/start.ts');
  });
});

import { describe, it, expect } from 'vitest';
import { freeNames } from '../free-names.js';
import { registersElement } from '../load-effects.js';
import { parseSource, stripServerCode } from '../strip-server-code.js';

const strip = (code: string, isPage = true, filename = 'pages/index.ts') =>
  stripServerCode(code, { filename, isPage });
const stripped = (code: string, isPage = true): string => {
  const result = strip(code, isPage);
  if (!result) throw new Error('nothing was removed');
  return result.code;
};

const COMPONENT = `
@customElement('page-home')
export class HomePage extends LitroPage {
  render() { return html\`<p>\${format(this.serverData)}</p>\`; }
}
export default HomePage;
`;

describe('stripServerCode: every form of a server export', () => {
  const MARK = 'postgres://secret';
  const forms: Record<string, string> = {
    'export const': `export const pageData = definePageData(async () => '${MARK}');`,
    'export const with a type and satisfies': `export const pageData: X = definePageData(async () => ('${MARK}' satisfies string)) as X;`,
    'export async function': `export async function generateRoutes(): Promise<string[]> { return ['${MARK}']; }`,
    'export function with overloads': `export function generateRoutes(): string[];\nexport function generateRoutes(a?: string): string[] { return ['${MARK}']; }`,
    'export { x }': `const pageData = definePageData(async () => '${MARK}');\nexport { pageData };`,
    'export { x as pageData }': `const data = load('${MARK}');\nexport { data as pageData };`,
    'export { x as "pageData" }': `const data = load('${MARK}');\nexport { data as "pageData" };`,
    'one declarator of several': `export const keepMe = 1, pageData = load('${MARK}');`,
    'object destructuring': `export const { pageData } = make('${MARK}');`,
    'class with static routes': `export class routeMeta { static title = '${MARK}'; }`,
    'definePageData under another name': `const loader = definePageData(async () => '${MARK}');`,
    'definePageData through a namespace': `export const anything = litro.definePageData(async () => '${MARK}');`,
    'definePageData renamed on import': `export const anything = define(async () => '${MARK}');`,
  };
  const imports = `import * as litro from '@beatzball/litro';\nimport { definePageData, definePageData as define } from '@beatzball/litro';\n`;

  for (const [name, code] of Object.entries(forms)) {
    it(name, () => {
      const out = stripped(imports + code + COMPONENT);
      expect(out).not.toContain(MARK);
      expect(out).not.toMatch(/\bpageData\b|\bgenerateRoutes\b|\brouteMeta\b/);
      expect(out).toContain('export class HomePage');
      expect(() => parseSource(out, 'pages/index.ts')).not.toThrow();
    });
  }

  it('keeps the other declarators and specifiers of the same statement', () => {
    const use = `export default class P { x = [keepMe, a]; }`;
    expect(stripped(`export const keepMe = 1, pageData = load();\n${use}`)).toContain('export const keepMe = 1;');
    const out = stripped(`const data = load();\nconst a = 1;\nexport { a, data as pageData, a as b };\n${use}`);
    expect(out).toContain('export { a, a as b };');
    expect(out).not.toContain('load');
  });

  it('drops a re-export, and says which module is no longer imported', () => {
    const whole = strip(`export { pageData, generateRoutes } from '../server/home.js';${COMPONENT}`)!;
    expect(whole.code).not.toContain('server/home');
    expect(whole.removedImports).toEqual([{ source: '../server/home.js', at: 0, reExport: false }]);

    const renamed = strip(`export { load as pageData } from '../server/home.js';${COMPONENT}`)!;
    expect(renamed.code).not.toContain('server/home');

    // A module that is not a page keeps its other exports.
    const part = stripServerCode(`export { pageData, Card } from '../src/home.js';`, {
      filename: 'src/x.ts',
      isPage: false,
      serverNames: new Set(['pageData']),
    })!;
    expect(part.code).toBe(`export { Card } from '../src/home.js';`);
    expect(part.removedImports).toEqual([]);
  });

  it('leaves a module with no server code alone', () => {
    expect(strip(COMPONENT)).toBeNull();
    // Not a page: these are ordinary names there.
    expect(strip(`export const routeMeta = { title: 'x' };\nexport const pageData = 1;`, false)).toBeNull();
  });

  it('removes a fetcher from a module that is not a page', () => {
    const out = stripped(
      `import { definePageData } from '@beatzball/litro';\nimport { db } from './db.js';\n` +
        `export const homeData = definePageData(() => db.all());\nexport const format = (x) => x;`,
      false,
    );
    expect(out).not.toContain('db');
    expect(out).toContain('export const format');
  });
});

describe('stripServerCode: helpers and imports', () => {
  it('removes a chain that only the fetcher used', () => {
    const out = stripped(`
import { definePageData, LitroPage } from '@beatzball/litro';
import { Pool } from 'pg';
import hljs from 'highlight.js';
const URL = 'postgres://secret';
const pool = new Pool(URL);
pool.on('error', () => console.error(URL));
const off = pool.subscribe(URL);
function rows() { return pool.query('select 1'); }
class Repo { all() { return rows(); } }
enum Table { Posts = 'posts' }
export async function loadPosts() { return hljs.highlight(new Repo().all(), Table.Posts); }
export const pageData = definePageData(async () => loadPosts());
${COMPONENT}`);
    for (const gone of ['pg', 'highlight.js', 'secret', 'pool', 'Repo', 'loadPosts', 'posts']) {
      expect(out).not.toContain(gone);
    }
    expect(out).toContain('import { definePageData, LitroPage }');
  });

  it('keeps a helper that the component also uses, with what it needs', () => {
    const out = stripped(`
import { slug } from './slug.js';
import { secret } from './secret.js';
const locale = 'en';
function format(x) { return slug(x, locale); }
export const pageData = definePageData(async () => format(secret));
${COMPONENT}`);
    expect(out).toContain('./slug.js');
    expect(out).toContain("const locale = 'en'");
    expect(out).toContain('function format');
    expect(out).not.toContain('./secret.js');
  });

  it('is not fooled by a local variable or a property with the same name', () => {
    const out = stripped(`
import { posts } from '../server/posts.js';
const pageSize = Number(process.env.PAGE_SIZE);
export const pageData = definePageData(async () => posts.slice(0, pageSize));
@customElement('page-home')
export default class HomePage extends LitroPage {
  posts = [];
  render() {
    const posts = this.serverData?.posts ?? [];
    const { pageSize = 3 } = this;
    const pageData = this.serverData;
    return posts.map((posts, pageSize) => posts.title + pageSize + pageData.pageSize + { posts: 1 }.posts);
  }
}`);
    expect(out).not.toContain('../server/posts.js');
    expect(out).not.toContain('PAGE_SIZE');
  });

  it('is not fooled by a type', () => {
    const out = stripped(`
import { load, type Post } from '../server/posts.js';
type Data = Awaited<ReturnType<typeof load>>;
export const pageData = definePageData(load);
@customElement('page-home')
export default class HomePage extends LitroPage {
  declare data: Data;
  posts: typeof pageData | Post[] = [];
}`);
    expect(out).not.toContain(`from '../server/posts.js'`);
  });

  it('never removes a bare import, a registration, or a class that registers itself', () => {
    const out = stripped(`
import '../src/card.js';
class Plain extends HTMLElement {}
customElements.define('x-plain', Plain);
@customElement('x-self') class Self extends LitElement {}
class Fast extends FASTElement {}
Fast.define({ name: 'x-fast' });
export const pageData = definePageData(async () => [Plain.name, Self.name, Fast.name]);
${COMPONENT}`);
    for (const kept of ['../src/card.js', "'x-plain'", "'x-self'", "'x-fast'", 'class Fast']) {
      expect(out).toContain(kept);
    }
  });

  it('removes dead code that would read a removed name', () => {
    const out = stripped(`
import { db } from '../server/db.js';
const unused = () => db.all();
function alsoUnused() { return unused(); }
const own = () => 1;
export const pageData = definePageData(async () => db.all());
${COMPONENT}`);
    expect(out).not.toContain('nused');
    expect(out).toContain('const own');
  });

  it('warns when a top-level statement keeps server code', () => {
    const { warnings, code } = strip(`import { db } from '../server/db.js';
db.connect();
export const pageData = definePageData(async () => db.all());
${COMPONENT}`)!;
    expect(code).toContain('../server/db.js');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^pages\/index\.ts:2: .*"db"/);

    const variable = strip(`import { setup } from './setup.js';
import { db } from '../server/db.js';
const done = setup(db);
export const pageData = definePageData(async () => db.all());
${COMPONENT}`)!;
    expect(variable.warnings.join()).toContain('"db"');
  });

  it('does not warn about a helper that the component uses', () => {
    const { warnings } = strip(`import { format } from './format.js';
const label = format('x');
export const pageData = definePageData(async () => format('y'));
export default class P extends LitroPage { render() { return format(label); } }`)!;
    expect(warnings).toEqual([]);
  });
});

describe('stripServerCode: exports that the router does not read', () => {
  it('removes an exported helper that nothing in the page uses, with what it needs', () => {
    const { code, removedExports, keptExports } = strip(`
import { query } from '../server/db.js';
const pool = new Pool('postgres://secret');
export async function getPost(slug) { return query(pool, slug); }
export const getStaticPaths = async () => ['secret'];
export class Repo { all() { return query('secret'); } }
export let cache = new Map([['secret', 1]]);
export { getPost as loader };
export * as db from '../server/db.js';
export * from '../server/more.js';
export { rows } from '../server/rows.js';
${COMPONENT}`)!;
    expect(code.trim()).toBe(COMPONENT.trim());
    expect(removedExports.sort()).toEqual(['*', 'Repo', 'cache', 'db', 'getPost', 'getStaticPaths', 'loader', 'rows']);
    expect(keptExports).toEqual(['HomePage', 'default']);
  });

  it('keeps an export that the component uses, or that registers an element', () => {
    const out = stripped(`
export const PAGE_SIZE = 10;
const label = () => PAGE_SIZE;
export { label };
export const Card = FASTElement.define(CardImpl, { name: 'x-card' });
export const Row = RowImpl.compose({ template }).define();
@customElement('x-self') export class Self extends LitElement {}
export const gone = 1;
export default class P extends LitroPage { render() { return label(); } }`);
    for (const kept of ['PAGE_SIZE = 10', 'export { label }', 'x-card', 'const Row', 'class Self']) {
      expect(out).toContain(kept);
    }
    expect(out).not.toContain('gone');
  });

  it('leaves the other exports of a module behind a page, and warns when one brings code along', () => {
    const { code, warnings } = stripServerCode(
      `import { query } from '../server/db.js';
export const format = (x) => x;
export async function getPost(slug) { return query(slug); }
export async function slugs() { return ['secret']; }
export default class Home {}`,
      { filename: 'src/home.ts', isPage: false, serverNames: new Set(['slugs']) },
    )!;
    expect(code).toContain('getPost');
    expect(code).not.toContain('secret');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^src\/home\.ts:3: .*"getPost"/);
  });
});

describe('stripServerCode: removed code that would have run on load', () => {
  const effects = (code: string): string[] =>
    strip(`${code}\n${COMPONENT}`)!.removedEffects.map(e => e.text);

  it('names each removed call, without its arguments', () => {
    expect(
      effects(`const theme = new Theme('secret');
theme.install('secret');
const id = start('secret');
const conn = await connect('secret');
export const pageData = definePageData(async () => [theme.name, id, conn]);`),
    ).toEqual(['theme.install()', 'start()', 'connect()']);
  });

  it('is silent about code that only makes a value', () => {
    expect(
      effects(`const pool = new Pool(process.env.URL);
const size = Number(process.env.SIZE);
const names = ['a'].map(x => x.trim());
const load = () => start();
export const pageData = definePageData(async () => [pool, size, names, load()]);`),
    ).toEqual([]);
  });
});

it('does not take a computed key for the property definePageData', () => {
  const code = `import { formats } from './formats.js';
const definePageData = 'compact';
export const label = formats[definePageData](42);`;
  expect(stripServerCode(code, { filename: 'src/a.ts', isPage: false })).toBeNull();
});

describe('registersElement', () => {
  const yes: Record<string, string> = {
    'a decorator': `@customElement('x-card') class Card extends LitElement {}`,
    'a compiled decorator': `Card = __decorate([customElement('x-card')], Card);`,
    'customElements.define': `customElements.define('x-card', Card);`,
    'window.customElements.define': `window.customElements.define('x-card', Card);`,
    'behind an if': `if (!customElements.get('x-card')) customElements.define('x-card', Card);`,
    'behind ||': `customElements.get('x-card') || customElements.define('x-card', Card);`,
    'FASTElement.define': `export const Card = FASTElement.define(CardImpl, { name: 'x-card' });`,
    'compose().define()': `FASTElement.compose(Card, { name: 'x-card' }).define();`,
    'Card.define()': `Card.define();`,
    'a helper that defines': `register('x-card', Card);`,
    'Card.define({ name })': `Card.define({ name: 'x-card', template });`,
    'Card.define({ name }) with a prefix': 'Card.define({ name: `${prefix}-card`, template });',
    'a helper and a class of the module': `class Card extends HTMLElement {} register('x-card', Card);`,
    'Card.define({ ...base, lifecycleCallbacks })': `Card.define({ ...base, lifecycleCallbacks });`,
    'Card.define({ ...base })': `Card.define({ ...base, template });`,
    'a function that runs at once': `(() => { customElements.define('x-card', Card); })();`,
    'a static block': `class Card extends HTMLElement { static { customElements.define('x-card', this); } }`,
  };
  for (const [name, code] of Object.entries(yes)) {
    it(`sees ${name}`, () => expect(registersElement(parseSource(code, 'x.ts').body)).toBe(true));
  }

  const no: Record<string, string> = {
    'a database model': `const User = sequelize.define('user', { name: String });`,
    'a definition inside a function': `export function setup() { customElements.define('x-card', Card); }`,
    'a plain class': `export class Repo { define() {} }`,
    'a service in a container': `container.register('user-service', UserService);`,
    'an event handler': `bus.on('post-saved', Handler);`,
    'a model with a table': `Post.define({ table: 'blog-posts' });`,
    'a plain class and a helper': `class UserService {} register('user-service', UserService);`,
    'an unnamed plain class and a helper': `register('user-service', class { url = 1 });`,
    'a model with shared options': `Post.define({ ...config, table: 'posts' });`,
    'a model with a name': `Post.define({ name: 'posts', table });`,
  };
  for (const [name, code] of Object.entries(no)) {
    it(`is not fooled by ${name}`, () => expect(registersElement(parseSource(code, 'x.ts').body)).toBe(false));
  }
});

it('registersElement counts any helper of an npm package', () => {
  const { body } = parseSource(`ui.register('x-card', Card);`, 'x.js');
  expect(registersElement(body, true)).toBe(true);
  expect(registersElement(body)).toBe(false);
});

describe('stripServerCode: browser code that reads a server export', () => {
  it('keeps routeMeta when the component reads it', () => {
    const code = `
import { site } from './site.js';
export const routeMeta = { title: 'Home | ' + site };
export const pageData = definePageData(async () => 'secret');
export default class P extends LitroPage { render() { return routeMeta.title; } }`;
    const out = stripped(code);
    expect(out).toContain('export const routeMeta');
    expect(out).toContain('./site.js');
    expect(out).not.toContain('secret');
  });

  it('stops the build for pageData, with the line and the way out', () => {
    const code = `export const pageData = definePageData(async () => 'secret');
export default class P extends LitroPage {
  fetchData() {
    return pageData.fetcher();
  }
}`;
    expect(() => strip(code)).toThrow(/^pages\/index\.ts:4: browser code reads "pageData".*this\.serverData/);
  });

  it('stops the build for generateRoutes, a renamed export and a shared fetcher', () => {
    expect(() =>
      strip(`export function generateRoutes() { return []; }\nexport default class P { x = generateRoutes(); }`),
    ).toThrow(/"generateRoutes"/);
    expect(() =>
      strip(`import { definePageData } from 'x';\nconst d = definePageData(f);\nexport { d as pageData };\nexport default class P { x = d; }`),
    ).toThrow(/reads "d"/);
    expect(() =>
      strip(`export const { pageData, tag } = make();\nexport default class P { x = tag; }`),
    ).toThrow(/declare the two apart/);
  });
});

describe('stripServerCode: the text that is left', () => {
  it('keeps every line number, and removes the comments of removed code', () => {
    const code = `/*! banner */

// é — 🔥 not ASCII, before the cut
import { LitroPage } from '@beatzball/litro';

/**
 * Reads from db.internal.example.
 */
// second comment
export const pageData = definePageData(async () => {
  return 'secret 🔥';
}); // trailing note

export default class P extends LitroPage {}
`;
    const out = stripped(code);
    expect(out.split('\n')).toHaveLength(code.split('\n').length);
    expect(out.split('\n')[13]).toBe('export default class P extends LitroPage {}');
    expect(out).toContain('banner');
    expect(out).toContain('not ASCII');
    for (const gone of ['internal', 'second', 'secret', 'trailing']) expect(out).not.toContain(gone);
  });

  it('reads tsx', () => {
    const out = stripServerCode(
      `import { Card } from './card.js';\nimport { Row } from './row.js';\n` +
        `export const pageData = definePageData(async () => <Row />);\n` +
        `export default class P { render() { return <Card title={1}><div>{2}</div></Card>; } }`,
      { filename: 'pages/index.tsx', isPage: true },
    )!.code;
    expect(out).toContain('./card.js');
    expect(out).not.toContain('./row.js');
  });
});

describe('freeNames', () => {
  const names = (code: string): string[] =>
    [...freeNames(parseSource(code, 'x.ts').body[0])!.keys()].sort();

  const cases: Array<[string, string, string[]]> = [
    ['parameters and defaults', 'function f(a, { b, c: [d = z] }, ...e) { return a + b + c + d + e + y; }', ['c', 'y', 'z']],
    ['var is hoisted out of a block', 'function f() { if (a) { var b = 1; } return b; }', ['a']],
    ['let is not', 'function f() { if (a) { let b = 1; } return b; }', ['a', 'b']],
    ['catch, for and switch scopes', 'function f() { try { g(); } catch (e) { e; } for (const x of xs) x; switch (s) { case k: let q; q; } }', ['g', 'k', 's', 'xs']],
    ['labels and members', 'function f() { out: for (;;) { a.b.c; a[b]; break out; } }', ['a', 'b']],
    ['class parts', 'class A extends B { @dec() [k] = v; static { w; } m() { return A; } #p = this.#p; }', ['B', 'dec', 'k', 'v', 'w']],
    ['a function expression knows its own name', 'const f = function g() { return g; };', []],
    ['shorthand and spread', '({ a, b: c, ...d });', ['a', 'c', 'd']],
    ['assignment patterns', '({ a: x.y, b } = z);', ['b', 'x', 'z']],
    ['type positions are ignored, wrappers are not', 'const v = (a as T)!.b satisfies U<typeof q>;', ['a']],
    ['parameter properties', 'class A { constructor(private a: T = d) { a; } }', ['d']],
    ['enum members', 'enum E { A = x, B = A }', ['x']],
    ['dynamic import and import.meta', 'import(a + import.meta.url);', ['a']],
  ];
  for (const [name, code, expected] of cases) {
    it(name, () => {
      const found = names(code).filter(n => code.startsWith('const') ? n !== 'f' && n !== 'v' : true);
      expect(found).toEqual(expected);
    });
  }
});

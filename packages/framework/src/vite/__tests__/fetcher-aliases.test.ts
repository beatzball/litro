import { describe, expect, it } from 'vitest';
import { FetcherAliases, givesAnotherName } from '../fetcher-aliases.js';
import { parseSource } from '../strip-server-code.js';

describe('FetcherAliases', () => {
  it('reads each module once, however many names a module takes from an index file', async () => {
    const files: Record<string, string> = { index: '' };
    let main = '';
    for (let i = 0; i < 100; i++) {
      files.index += `export * from 'm${i}';\n`;
      files[`m${i}`] = `export const f${i} = (x) => x;`;
      main += `import { f${i} } from 'index';\nconst v${i} = f${i}(() => ${i});\n`;
    }
    const reads: string[] = [];
    const resolved: string[] = [];
    const aliases = new FetcherAliases({
      resolve: async (source, importer) => (resolved.push(`${importer} ${source}`), source in files ? source : null),
      parse: async file => (reads.push(file), parseSource(files[file]!, `${file}.js`)),
    });
    expect(await aliases.callsIn('main', parseSource(main, 'main.js'))).toEqual(new Set());
    expect(reads).toHaveLength(101);
    expect(resolved).toHaveLength(101);
  });

  it('ends when modules and names refer to each other', async () => {
    const files: Record<string, string> = {
      a: `export * from 'b';\nexport { x } from 'b';\nconst p = q, q = p;\nexport { p };`,
      b: `export * from 'a';\nexport { x } from 'a';`,
    };
    const aliases = new FetcherAliases({
      resolve: async source => (source in files ? source : null),
      parse: async file => parseSource(files[file]!, `${file}.js`),
    });
    const main = `import { none, x, p } from 'a';\nnone(() => 1);\nx(() => 1);\np(() => 1);`;
    expect(await aliases.callsIn('main', parseSource(main, 'main.js'))).toEqual(new Set());
  });
});

it('looks up a property once in objects that spread each other', async () => {
  const levels = 40;
  let main = 'const a0 = {}, b0 = {};\n';
  for (let i = 1; i <= levels; i++) {
    main += `const a${i} = { ...a${i - 1}, ...b${i - 1} }, b${i} = { ...b${i - 1}, ...a${i - 1} };\n`;
  }
  main += `const x = a${levels}.load(() => 1);`;
  const aliases = new FetcherAliases({ resolve: async () => null, parse: async () => null });
  expect(await aliases.callsIn('main', parseSource(main, 'main.js'))).toEqual(new Set());
});

describe('givesAnotherName', () => {
  const at = (code: string): number | null => givesAnotherName(parseSource(code, 'x.ts'));
  const I = `import { definePageData } from 'litro';\n`;
  const yes: Record<string, string> = {
    'a renamed re-export': `export { definePageData as dp } from 'litro';`,
    'a renamed export': `${I}export { definePageData as dp };`,
    'a renamed import passed on': `import { definePageData as dp } from 'litro';\nexport { dp };`,
    'a constant': `${I}const dp = definePageData;`,
    'a cast': `${I}const dp = definePageData as any;`,
    'a default export': `${I}export default definePageData;`,
    'a member': `import * as l from 'litro';\nconst dp = l.definePageData;`,
    'a quoted member': `import * as l from 'litro';\nconst dp = l['definePageData'];`,
    'an object': `${I}const api = { load: definePageData };`,
    'a pattern': `import * as l from 'litro';\nconst { definePageData: dp } = l;`,
    'a pattern in a function': `import * as l from 'litro';\nfunction f() { const { definePageData: dp } = l; }`,
    'a returned value': `${I}const get = () => definePageData;`,
    'an argument': `${I}wrap(definePageData);`,
    'a later assignment': `${I}let dp;\ndp = definePageData;`,
    'a class field': `${I}class A { static load = definePageData; }`,
    'an array': `${I}const [dp] = [definePageData];`,
    bind: `${I}const dp = definePageData.bind(null);`,
  };
  for (const [name, code] of Object.entries(yes)) it(`sees ${name}`, () => expect(at(code)).not.toBeNull());
  const no: Record<string, string> = {
    'a call': `${I}export const pageData = definePageData<string>(async () => 'x');`,
    'a call of a renamed import': `import { definePageData as dp } from 'litro';\nexport const pageData = dp(async () => 1);`,
    'a call of a member': `import * as l from 'litro';\nconst a = l.definePageData(f), b = l['definePageData'](f);`,
    'an export with the same name': `${I}export { definePageData };\nexport { definePageData as definePageData } from 'litro';`,
    'the function itself': `export function definePageData(f: any) { return { f }; }`,
    'a constant with the name': `export const definePageData = (f: any) => ({ f });`,
    'an object that keeps the name': `${I}export const api = { definePageData };\nconst { definePageData: definePageData } = api;`,
    'a type': `${I}export type D = typeof definePageData;\nexport type { definePageData as T } from 'litro';\nlet x: typeof definePageData;`,
    'a regular expression and a template': 'const r = /x/g, t = `a${r}b`;',
    'a text': `const s = 'definePageData';`,
  };
  for (const [name, code] of Object.entries(no)) it(`is not fooled by ${name}`, () => expect(at(code)).toBeNull());
});

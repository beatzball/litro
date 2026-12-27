import { describe, expect, it } from 'vitest';
import { FetcherAliases } from '../fetcher-aliases.js';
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

import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'pathe';
import { NITRO_V3_GUIDE, checkNitro } from './check-nitro.js';

const roots: string[] = [];

async function app(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'litro-check-nitro-'));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('checkNitro', () => {
  it('names every file of an app written for Nitro v2, and the guide', async () => {
    const { error: message } = await checkNitro(await app({
      'package.json': '{"dependencies":{"nitropack":"^2.13.4"}}',
      'nitro.config.ts': "import { defineNitroConfig } from 'nitropack/config';",
      'server/plugins/a.ts': 'const x = await import("nitropack/runtime");',
      'server/stubs/page-manifest.ts': "import 'nitropack';",
      'pages/index.ts': "import { html } from 'lit';",
    }));
    expect(message).toContain('  nitro.config.ts\n  server/plugins/a.ts\n  package.json\n');
    expect(message).not.toContain('stubs');
    expect(message).not.toContain('pages/index.ts');
    expect(message).toContain(NITRO_V3_GUIDE);
  });

  it('says nothing for an app on Nitro v3, also when a comment names nitropack', async () => {
    expect(await checkNitro(await app({
      'package.json': '{"dependencies":{"nitro":"^3.0.0"}}',
      'nitro.config.ts': "// was nitropack\nimport { defineConfig } from 'nitro';",
    }))).toEqual({});
  });

  it.each([
    ['a comment', "// migrated from 'nitropack/config'\nexport default 1;"],
    ['a string', `export const help = "import x from 'nitropack'";`],
    ['a template', "export const help = `import('nitropack')`;"],
    ['another package', "import x from 'nitropack-extra';"],
    ['a file with a syntax error', "import x from 'nitropack"],
  ])('does not stop for %s', async (_name, code) => {
    expect(await checkNitro(await app({ 'server/api/a.ts': code }))).toEqual({});
  });

  it.each([
    ['an import', "import { x } from 'nitropack/runtime';"],
    ['a type import', "import type { Nitro } from 'nitropack';"],
    ['a bare import', "import 'nitropack';"],
    ['an export', "export * from 'nitropack/types';"],
    ['a dynamic import', "export const f = async () => (await import('nitropack')).build;"],
    ['a require', "const n = require('nitropack');"],
    ['a JSX file', "import n from 'nitropack';\nexport const a = <p>{n}</p>;", 'tsx'],
  ])('stops for %s', async (_name, code, ext = 'ts') => {
    expect((await checkNitro(await app({ [`server/api/a.${ext}`]: code }))).error).toContain(`server/api/a.${ext}`);
  });

  it('only warns about h3, which an app may use by itself', async () => {
    const files = { 'server/api/a.ts': "import { getQuery } from 'h3';", 'server/api/b.ts': "import { getQuery } from 'nitro/h3';" };
    const { error, warning } = await checkNitro(await app(files));
    expect(error).toBeUndefined();
    expect(warning).toContain('server/api/a.ts');
    expect(warning).not.toContain('server/api/b.ts');
  });

  it('names the h3 files too when it stops', async () => {
    const { error, warning } = await checkNitro(await app({
      'nitro.config.ts': "import { defineNitroConfig } from 'nitropack/config';",
      'server/api/a.ts': "import { getQuery } from 'h3';",
    }));
    expect(error).toContain('server/api/a.ts');
    expect(warning).toBeUndefined();
  });

  it('says nothing for a folder without an app', async () => {
    expect(await checkNitro(await app({}))).toEqual({});
  });
});

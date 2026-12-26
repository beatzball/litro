import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'pathe';
import { NITRO_V3_GUIDE, nitroV2Message } from './check-nitro.js';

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

describe('nitroV2Message', () => {
  it('names every file of an app written for Nitro v2, and the guide', async () => {
    const message = await nitroV2Message(await app({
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
    expect(await nitroV2Message(await app({
      'package.json': '{"dependencies":{"nitro":"^3.0.0"}}',
      'nitro.config.ts': "// was nitropack\nimport { defineConfig } from 'nitro';",
    }))).toBeUndefined();
  });

  it('says nothing for a folder without an app', async () => {
    expect(await nitroV2Message(await app({}))).toBeUndefined();
  });
});

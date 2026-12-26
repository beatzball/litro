import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rolldown } from 'rolldown';
import { leaveFastImports } from '../unused-adapter.js';

let root: string;
beforeEach(() => {
  // Outside the repository, where no package can be found, as in a Lit app.
  root = mkdtempSync(join(tmpdir(), 'litro-unused-adapter-'));
  mkdirSync(join(root, 'adapter/fast'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The imports that a build warns about. */
async function warnings(files: Record<string, string>, plugins = [leaveFastImports()]): Promise<string[]> {
  for (const [file, code] of Object.entries(files)) writeFileSync(join(root, file), code);
  const found: string[] = [];
  const bundle = await rolldown({
    input: join(root, 'entry.js'),
    platform: 'node',
    plugins,
    onLog: (_level, log) => { if (log.code === 'UNRESOLVED_IMPORT') found.push(/resolve '([^']+)'/.exec(log.message)![1]); },
  });
  await bundle.generate({});
  await bundle.close();
  return found;
}

const ADAPTER = {
  'entry.js': `export const load = () => import('./adapter/fast/index.js');`,
  'adapter/fast/index.js': `export const f = () => import('@microsoft/fast-element');`,
};

describe('leaveFastImports', () => {
  it('stops the warning about the FAST adapter, which is there without it', async () => {
    expect(await warnings(ADAPTER, [])).toEqual(['@microsoft/fast-element']);
    expect(await warnings(ADAPTER)).toEqual([]);
  });

  it('keeps the warning for a file of the app, and for another package', async () => {
    expect(await warnings({ 'entry.js': `import('@microsoft/fast-element'); import('missing-package');` }))
      .toEqual(['@microsoft/fast-element', 'missing-package']);
  });
});

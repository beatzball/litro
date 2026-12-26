/**
 * Finds an app that is still written for Nitro v2, before a command runs.
 *
 * Litro 0.20 runs on Nitro v3. That is another npm package (`nitro`, not
 * `nitropack`) with other import paths, so an app that did not follow the
 * upgrade guide fails deep in the bundler with a message about a missing
 * module. This check names the files and the guide instead.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'pathe';

export const NITRO_V3_GUIDE = 'https://litro.dev/docs/upgrading-to-nitro-v3';

const CONFIG = /^nitro\.config\.[cm]?[jt]s$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
/** `from 'nitropack/config'`, `import('nitropack')`, `require("nitropack/types")`. */
const NITROPACK_IMPORT = /(?:from|import|require)\s*\(?\s*['"]nitropack(?:\/[^'"]*)?['"]/;

async function sources(root: string): Promise<string[]> {
  const files = (await readdir(root)).filter(name => CONFIG.test(name));
  for (const dir of ['server', 'pages']) {
    const names = await readdir(join(root, dir), { recursive: true }).catch(() => [] as string[]);
    for (const name of names) {
      const file = `${dir}/${name.replace(/\\/g, '/')}`;
      // The scanners write server/stubs/ again on every run.
      if (SOURCE.test(file) && !file.startsWith('server/stubs/')) files.push(file);
    }
  }
  return files;
}

/** The message to stop with, or `undefined` for an app that is up to date. */
export async function nitroV2Message(root: string): Promise<string | undefined> {
  const found: string[] = [];
  for (const file of await sources(root)) {
    if (NITROPACK_IMPORT.test(await readFile(join(root, file), 'utf8'))) found.push(file);
  }

  if (existsSync(join(root, 'package.json'))) {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (deps.nitropack && !deps.nitro) found.push('package.json');
  }

  if (found.length === 0) return undefined;
  return (
    `This version of Litro runs on Nitro v3, and this app still uses Nitro v2 ("nitropack"):\n` +
    found.map(file => `  ${file}\n`).join('') +
    `Follow the upgrade guide: ${NITRO_V3_GUIDE}`
  );
}

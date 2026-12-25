/**
 * `vite build` for a Litro app.
 *
 * It does what the `vite build` command does, with the app's own Vite and its
 * own `vite.config.ts`, and adds the plugins that no app may miss. An app's
 * config was written when the app was created and does not change when the
 * package is updated, so a plugin that keeps server code out of the browser
 * cannot depend on being listed there.
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { litroServerExportsPlugin } from '../vite/server-exports.js';

type Vite = typeof import('vite');

/** The app's Vite, as `node_modules/.bin/vite` would be. Falls back to ours. */
export async function loadVite(cwd: string): Promise<Vite> {
  let manifest: string;
  try {
    manifest = createRequire(join(cwd, 'package.json')).resolve('vite/package.json');
  } catch {
    return import('vite');
  }
  const entry = join(manifest, '..', 'dist', 'node', 'index.js');
  if (!existsSync(entry)) return import('vite');
  return (await import(pathToFileURL(entry).href)) as Vite;
}

/** The oldest Vite the server code plugin is tested with. */
const OLDEST_VITE = 5;

export async function buildClient(vite: Vite, cwd: string): Promise<void> {
  const config = { root: cwd, plugins: [litroServerExportsPlugin()] };
  // An app made before July 2026 has Vite 5, which has no builder yet.
  if (typeof vite.createBuilder === 'function') {
    const builder = await vite.createBuilder(config, null);
    await builder.buildApp();
    return;
  }
  if (!(parseInt(vite.version, 10) >= OLDEST_VITE)) {
    throw new Error(
      `[litro] This app has Vite ${vite.version ?? '(unknown version)'}. Litro cannot keep server code out of the ` +
        `browser build with it, so the build stops. Install Vite 8 in the app: npm install --save-dev vite@8`,
    );
  }
  await vite.build(config);
}

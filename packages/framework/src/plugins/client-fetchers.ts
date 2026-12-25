/**
 * Finds `definePageData()` calls in a finished client build.
 *
 * `litro build` removes them (vite/server-exports.ts). An app that runs
 * `vite build` itself, with a config from before `litroEntryPlugin()`, does
 * not get that step. The server build runs after it and can still see the
 * result, so this is where such an app is told.
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import fastGlob from 'fast-glob';
import { join } from 'pathe';

/** Property that `definePageData()` puts on its result. No minifier renames it. */
export const FETCHER_MARK = '__litroPageData';

/** Client scripts that hold a fetcher, relative to `clientDir`. */
export async function clientFilesWithFetchers(clientDir: string, publicDir: string): Promise<string[]> {
  const found: string[] = [];
  for (const file of (await fastGlob('**/*.{js,mjs}', { cwd: clientDir })).sort()) {
    // Vite copies its publicDir here. Those files are the app's own.
    if (existsSync(join(publicDir, file))) continue;
    if ((await readFile(join(clientDir, file), 'utf-8')).includes(FETCHER_MARK)) found.push(file);
  }
  return found;
}

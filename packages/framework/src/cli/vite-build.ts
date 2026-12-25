/**
 * Builds the client bundle, as its own process. `litro build` starts this
 * file where it used to start the `vite build` command. See client-build.ts.
 */

import process from 'node:process';
import { inspect } from 'node:util';
import { buildClient, loadVite } from './client-build.js';

const vite = await loadVite(process.cwd());
try {
  await buildClient(vite, process.cwd());
} catch (error) {
  vite.createLogger().error(`error during build:\n${inspect(error)}`, { error: error as Error });
  process.exit(1);
}

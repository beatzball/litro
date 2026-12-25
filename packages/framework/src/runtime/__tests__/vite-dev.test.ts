import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { litroViteDevConfig } from '../vite-dev.js';

const realPlatform = process.platform;

function watchOptionsOn(platform: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { value: platform });
  return litroViteDevConfig({ root: '/app' }).server?.watch;
}

/**
 * Does what Nitro does on a dev rebuild: runs Vite in a worker thread, then
 * terminates the worker while Vite's file watcher is still open.
 */
const TERMINATE_WORKER = `
import { Worker } from 'node:worker_threads';
const worker = new Worker(\`
  const { parentPort, workerData } = require('node:worker_threads');
  import(workerData.vite).then(async ({ createServer }) => {
    const server = await createServer(workerData.config);
    const watching = () => parentPort.postMessage('watching');
    // 'ready' may already have fired by the time createServer() resolves.
    if (Object.keys(server.watcher.getWatched()).length > 0) watching();
    else server.watcher.once('ready', watching);
  });
\`, { eval: true, execArgv: [], workerData: {
  vite: import.meta.resolve('vite'),
  config: JSON.parse(process.argv[1]),
} });
worker.once('error', (err) => { console.error(err); process.exit(1); });
worker.once('message', async () => {
  await worker.terminate();
  // The abort comes from a native thread, so give it a moment to happen.
  setTimeout(() => { console.log('survived'); process.exit(0); }, 300);
});
`;

describe('litroViteDevConfig: file watcher', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
  });

  it('uses neither fsevents nor polling on macOS', () => {
    expect(watchOptionsOn('darwin')).toMatchObject({ useFsEvents: false, usePolling: false });
  });

  it.each(['linux', 'win32'] as const)('leaves the watcher choice to the app on %s', (platform) => {
    // An inline `usePolling` would override `server.watch` in the app's
    // vite.config.ts, which containers and network drives rely on.
    const watch = watchOptionsOn(platform);
    expect(watch).not.toHaveProperty('usePolling');
    expect(watch).not.toHaveProperty('useFsEvents');
  });

  it.each(['darwin', 'linux'] as const)('ignores .nitro and .litro on %s', (platform) => {
    expect(watchOptionsOn(platform)?.ignored).toEqual(['**/.nitro/**', '**/.litro/**']);
  });

  // Before the fix this ended with SIGABRT on macOS. Other systems have no
  // fsevents, so there it only checks that the dev config survives a restart.
  it('survives the end of the worker thread that runs Vite', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'litro-vite-dev-')));
    try {
      writeFileSync(join(root, 'app.ts'), 'export {};\n');
      const config = litroViteDevConfig({ root });
      const quiet = {
        ...config,
        configFile: false,
        logLevel: 'silent',
        server: { ...config.server, hmr: false },
      };
      const child = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', TERMINATE_WORKER, JSON.stringify(quiet)],
        { cwd: resolve(__dirname, '../../..'), encoding: 'utf8', timeout: 30_000 },
      );
      expect({ signal: child.signal, status: child.status, stderr: child.stderr }).toEqual({
        signal: null,
        status: 0,
        stderr: '',
      });
      expect(child.stdout).toContain('survived');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 40_000);
});

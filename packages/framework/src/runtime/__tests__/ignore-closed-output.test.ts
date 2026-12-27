/**
 * A real Nitro server whose output pipes are closed must still stop on
 * SIGTERM (issue 398). Without the plugin it loops at 100% CPU.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, createNitro, prepare } from 'nitro/builder';
import type { Nitro } from 'nitro/types';
import pagesPlugin from '../../plugins/pages.js';

const PLUGIN = fileURLToPath(new URL('../ignore-closed-output.ts', import.meta.url));

let root: string;
let server: ChildProcess | undefined;
afterEach(async () => {
  server?.kill('SIGKILL');
  await rm(root, { recursive: true, force: true });
});

describe('ignore-closed-output', () => {
  it('lets a server with closed stdout and stderr stop on SIGTERM', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'litro-closed-output-')));
    await mkdir(join(root, 'server/routes'), { recursive: true });
    await writeFile(join(root, 'server/routes/index.ts'), `export default () => 'ok';\n`);
    const nitro = await createNitro({
      rootDir: root,
      serverDir: 'server',
      preset: 'node-server',
      builder: 'rolldown',
      logLevel: 0,
      compatibilityDate: '2026-02-28',
      plugins: [PLUGIN],
    });
    await prepare(nitro);
    await build(nitro);
    await nitro.close();

    // srvx installs no signal handler when CI or TEST is set.
    const { CI: _ci, TEST: _test, ...env } = process.env;
    const child = (server = spawn(process.execPath, [join(nitro.options.output.serverDir, 'index.mjs')], {
      env: { ...env, NODE_ENV: 'production', PORT: '0', HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
    const exit = new Promise(done => child.once('exit', (code, signal) => done(code ?? signal)));
    let log = '';
    child.stderr!.on('data', chunk => (log += chunk));
    const started = new Promise(done => child.stdout!.once('data', () => done('started')));
    expect(await Promise.race([started, exit]), log).toBe('started');
    child.stdout!.destroy();
    child.stderr!.destroy();
    await new Promise(done => setTimeout(done, 200));
    child.kill('SIGTERM');
    const result = await Promise.race([exit, new Promise(done => setTimeout(done, 8_000, 'still running'))]);
    expect(result).toBe(0);
  }, 60_000);

  it('is in a build that runs as a server of its own, and in no other', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'litro-closed-output-')));
    const added = async (preset: string, dev = false): Promise<boolean> => {
      const nitro = await createNitro({ rootDir: root, preset, dev, builder: 'rolldown', logLevel: 0 });
      vi.spyOn(nitro.logger, 'info').mockImplementation(() => {});
      await pagesPlugin(nitro as Nitro);
      const found = nitro.options.plugins.some(p => /ignore-closed-output/.test(p));
      await nitro.close();
      return found;
    };
    for (const preset of ['node-server', 'node-cluster', 'heroku', 'bun', 'deno-server']) {
      expect(await added(preset), preset).toBe(true);
    }
    for (const preset of ['vercel', 'netlify', 'cloudflare-module', 'nitro-prerender', 'static']) {
      expect(await added(preset), preset).toBe(false);
    }
    expect(await added('node-server', true), 'litro dev').toBe(false);
  }, 60_000);
});

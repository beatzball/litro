/**
 * An action called in-process sees the event of the request, so the headers it
 * sets reach the browser. This builds a server with `pagesPlugin` and asks it
 * over HTTP: a fake event would hide the case where the headers go nowhere.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { build, createNitro, prepare } from 'nitro/builder';
import type { Nitro } from 'nitro/types';
import { ssrPreset } from '../../config/presets.js';
import pagesPlugin from '../../plugins/pages.js';

const FRAMEWORK = resolve(__dirname, '../../..');
const APP_CONFIG = '__litro_event_test_config__';
const DEFINE = JSON.stringify(join(FRAMEWORK, 'src/actions/define.ts'));

const FILES: Record<string, string> = {
  'nitro.config.mjs': `export default globalThis.${APP_CONFIG};`,
  'pages/index.ts': 'export default class {}',
  'server/action.ts': `
    import { setCookie } from 'nitro/h3';
    import { defineAction } from ${DEFINE};
    export const inner = defineAction({ async handler(name: string, { event }) {
      if (event) setCookie(event, name, 'yes');
      return !!event;
    } });
    export const outer = defineAction({ handler: () => inner('fromOuter') });`,
  'server/middleware/a.ts': `
    import { defineEventHandler } from 'nitro/h3';
    import { inner } from '../action.js';
    export default defineEventHandler(async () => { await inner('fromMiddleware'); });`,
  'server/routes/api/nested.ts': `
    import { defineEventHandler, setCookie } from 'nitro/h3';
    import { inner, outer } from '../../action.js';
    export default defineEventHandler(async (event) => {
      setCookie(event, 'direct', 'yes');
      return { inner: await inner('fromRoute'), outer: await outer(undefined) };
    });`,
};

let root: string;
let server: ChildProcess | undefined;
let base: string;

beforeAll(async () => {
  vi.stubEnv('NITRO_PRESET', undefined);
  // Inside the package, so the bundle finds nitro.
  root = mkdtempSync(join(FRAMEWORK, '.tmp-event-'));
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  (globalThis as Record<string, unknown>)[APP_CONFIG] = {
    ...ssrPreset(),
    serverDir: 'server',
    logLevel: 0,
    compatibilityDate: '2025-01-01',
    hooks: { 'build:before': (nitro: Nitro) => pagesPlugin(nitro) },
  };
  const nitro = await createNitro({ rootDir: root, dev: false });
  try {
    await prepare(nitro);
    await build(nitro);
  } finally {
    await nitro.close();
  }

  const port = await new Promise<number>((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [join(root, 'dist/server/server/index.mjs')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    stdio: 'ignore',
  });
  await vi.waitFor(() => fetch(base), { timeout: 10_000, interval: 50 });
}, 40_000);

afterAll(() => {
  server?.kill();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it('sends the cookies that an action sets when a route, a middleware or another action calls it', async () => {
  const response = await fetch(`${base}/api/nested`);
  expect(await response.json()).toEqual({ inner: true, outer: true });
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split('=')[0]);
  expect(cookies.sort()).toEqual(['direct', 'fromMiddleware', 'fromOuter', 'fromRoute']);
});

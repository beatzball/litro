import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// Runs `litro preview` itself (src/cli/index.ts through jiti, a dependency of
// this package) in a throwaway project, and reads what it binds and prints.

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'index.ts');
const JITI_CLI = join(dirname(createRequire(import.meta.url).resolve('jiti/package.json')), 'lib', 'jiti-cli.mjs');

// The host lines of Nitro 2.13.4's node-server entry
// (nitropack/dist/presets/node/runtime/node-server.mjs), then the address it
// really bound, as one JSON line.
const NITRO_LIKE_ENTRY = `
import { createServer } from 'node:http';
const port = Number(process.env.NITRO_PORT || process.env.PORT) || 3000;
const host = process.env.NITRO_HOST || process.env.HOST;
const listener = createServer((req, res) => res.end('ssr')).listen({ port, host }, () => {
  console.log('BOUND ' + JSON.stringify(listener.address()));
});
`;

let tmp: string;
let ssrProject: string;
let staticProject: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'litro-preview-cli-'));
  ssrProject = join(tmp, 'ssr');
  mkdirSync(join(ssrProject, 'dist', 'server', 'server'), { recursive: true });
  writeFileSync(join(ssrProject, 'dist', 'server', 'server', 'index.mjs'), NITRO_LIKE_ENTRY);
  staticProject = join(tmp, 'static');
  mkdirSync(join(staticProject, 'dist', 'static'), { recursive: true });
  writeFileSync(join(staticProject, 'dist', 'static', 'index.html'), '<h1>home</h1>');
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const children: ChildProcess[] = [];
afterEach(() => {
  // The SSR branch runs the entry through a shell, so stop the whole group.
  for (const child of children.splice(0)) {
    try {
      process.kill(-child.pid!, 'SIGTERM');
    } catch {
      // already gone
    }
  }
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** Start `litro preview` and resolve with its output once `until` matches. */
function preview(
  cwd: string,
  args: string[],
  env: Record<string, string>,
  until: RegExp,
): Promise<string> {
  // A clean environment: only what the test passes, plus PATH and HOME.
  const childEnv: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env };
  const child = spawn(process.execPath, [JITI_CLI, CLI, 'preview', ...args], {
    cwd,
    env: childEnv,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`timed out; output so far:\n${out}`)), 15000);
    const onData = (chunk: Buffer) => {
      out += chunk.toString();
      if (until.test(out)) {
        clearTimeout(timer);
        resolve(out);
      }
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`litro preview exited with ${code}:\n${out}`));
    });
  });
}

function bound(out: string): AddressInfo {
  return JSON.parse(/BOUND (\{.*\})/.exec(out)![1]) as AddressInfo;
}

describe('litro preview (SSR build): listen address', () => {
  it('listens on 127.0.0.1 without --host, even with NITRO_HOST and HOST inherited', async () => {
    const port = await freePort();
    const out = await preview(
      ssrProject,
      ['--port', String(port)],
      { NITRO_HOST: '0.0.0.0', HOST: '0.0.0.0' },
      /BOUND/,
    );
    expect(bound(out)).toMatchObject({ address: '127.0.0.1', port });
  }, 20000);

  it('listens on 0.0.0.0 with --host, even with NITRO_HOST inherited', async () => {
    const port = await freePort();
    const out = await preview(
      ssrProject,
      ['--port', String(port), '--host'],
      { NITRO_HOST: '127.0.0.1' },
      /BOUND/,
    );
    expect(bound(out)).toMatchObject({ address: '0.0.0.0', port });
  }, 20000);
});

describe('litro preview (static build): startup line', () => {
  it('prints the address it listens on, also when PORTLESS_URL is set', async () => {
    const port = await freePort();
    const out = await preview(
      staticProject,
      ['--port', String(port)],
      { PORTLESS_URL: 'https://site.localhost' },
      /Previewing static build at .*\n/,
    );
    expect(out).toContain('Portless detected — https://site.localhost');
    expect(out).toContain(`Previewing static build at http://127.0.0.1:${port}\n`);
  }, 20000);
});

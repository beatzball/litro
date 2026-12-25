import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Which program the CLI starts for the client build. The plain `vite build`
// command would build an app without the step that removes server code
// (BUILD-012), and the build would still succeed.

const started: string[] = [];
const record = (command: string, args?: unknown): EventEmitter => {
  started.push([command, ...(Array.isArray(args) ? args : [])].join(' ').replaceAll('"', ''));
  return new EventEmitter();
};
vi.mock('node:child_process', () => ({ spawn: vi.fn(record), spawnSync: vi.fn(record) }));
vi.mock('../plugins/pages.js', () => ({ scanAndWriteClientRoutes: vi.fn(async () => {}) }));

const argv = process.argv;
let app: string;
beforeEach(() => {
  started.length = 0;
  vi.resetModules();
  app = mkdtempSync(join(tmpdir(), 'litro-cli-build-'));
  vi.spyOn(process, 'cwd').mockReturnValue(app);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
  rmSync(app, { recursive: true, force: true });
});

describe('the client build', () => {
  for (const command of ['build', 'generate', 'dev']) {
    it(`litro ${command} starts vite-build.js, not the vite command`, async () => {
      process.argv = ['node', 'litro', command];
      await import('./index.js');
      await vi.waitFor(() => expect(started.length).toBeGreaterThan(0));
      expect(started[0]).toMatch(/[\\/]vite-build\.js$/);
      expect(started.filter(c => /^vite\b/.test(c))).toEqual([]);
    });
  }
});

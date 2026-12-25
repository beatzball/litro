import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fastGlob from 'fast-glob';
import * as vite from 'vite';
import { buildClient } from './client-build.js';

/**
 * The whole path of an app that updates the package and edits nothing: its
 * vite.config.ts lists no Litro plugin, as every config did before
 * `litroEntryPlugin()`. One app per adapter, with that adapter's real runtime.
 */
const FRAMEWORK = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const ALIAS = pathToFileURL(resolve(FRAMEWORK, '../../scripts/litro-source-alias.mjs')).href;

const PAGES: Record<string, string> = {
  lit: `
import { html } from 'lit';
import { customElement } from 'lit/decorators.js';
import { definePageData, LitroPage } from '@beatzball/litro';
%SERVER%
@customElement('page-home')
export class HomePage extends LitroPage {
  render() { return html\`<p>browser-page \${JSON.stringify(this.serverData)}</p>\`; }
}
export default HomePage;`,
  fast: `
import { html } from '@microsoft/fast-element';
import { LitroPage } from '@beatzball/litro/adapter/fast/page';
import { definePageData } from '@beatzball/litro/runtime/page-data.js';
%SERVER%
export class HomePage extends LitroPage {}
HomePage.define({ name: 'page-home', template: html\`<p>browser-page</p>\` });
export default HomePage;`,
  elena: `
import { html } from '@elenajs/core';
import { LitroPage } from '@beatzball/litro/adapter/elena/page';
import { definePageData } from '@beatzball/litro/runtime/page-data.js';
%SERVER%
export class HomePage extends LitroPage {
  static override tagName = 'page-home';
  render() { return html\`<p>browser-page</p>\`; }
}
HomePage.define();
export default HomePage;`,
};
const SERVER = `
const connection = 'marker-in-constant';
function helper() { return 'marker-in-helper' + connection; }
export const pageData = definePageData(async () => ({ text: 'marker-in-fetcher', more: helper() }));
export const routeMeta = { title: 'marker-in-meta' };
export async function generateRoutes() { return ['/marker-in-routes']; }
`;

let root: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'litro-client-build-')));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('buildClient with an older Vite', () => {
  // Vite 5 has no createBuilder(). scripts/verify-scaffolded-apps.mjs builds
  // an app with the real Vite 5.
  const without = (version: string | undefined, build = vi.fn(async (_config: vite.InlineConfig) => {})) => ({
    build,
    vite: { version, build } as unknown as typeof vite,
  });

  it('uses vite.build() with the plugin when there is no createBuilder()', async () => {
    const { vite: old, build } = without('5.4.21');
    await buildClient(old, '/app');
    expect(build).toHaveBeenCalledTimes(1);
    const config = build.mock.calls[0]![0];
    expect(config.root).toBe('/app');
    expect((config.plugins as vite.Plugin[]).map(p => p.name)).toEqual(['litro:server-exports']);
  });

  it('stops, and says what to install, when Vite is older than that', async () => {
    for (const version of ['4.5.14', undefined]) {
      const { vite: old, build } = without(version);
      await expect(buildClient(old, '/app')).rejects.toThrow(/Install Vite 8 in the app: npm install --save-dev vite@8/);
      expect(build).not.toHaveBeenCalled();
    }
  });
});

describe('buildClient', () => {
  for (const [adapter, page] of Object.entries(PAGES)) {
    it(`keeps server code out of dist/client: ${adapter}, with no Litro plugin in the config`, async () => {
      const app = join(root, adapter);
      await mkdir(join(app, 'pages'), { recursive: true });
      await symlink(join(FRAMEWORK, 'node_modules'), join(app, 'node_modules'));
      await writeFile(join(app, 'package.json'), '{ "type": "module" }');
      await writeFile(
        join(app, 'tsconfig.json'),
        '{ "compilerOptions": { "experimentalDecorators": true, "useDefineForClassFields": false } }',
      );
      await writeFile(join(app, 'app.ts'), `void import('./pages/index.js');\n`);
      await writeFile(join(app, 'pages/index.ts'), page.replace('%SERVER%', SERVER));
      await writeFile(
        join(app, 'vite.config.mjs'),
        `import { litroSourceAlias } from ${JSON.stringify(ALIAS)};
export default {
  logLevel: 'silent',
  resolve: { alias: litroSourceAlias() },
  build: {
    outDir: 'dist/client',
    sourcemap: true,
    rollupOptions: { input: 'app.ts', output: { entryFileNames: '[name].js' } },
  },
};`,
      );

      await buildClient(vite, app);

      const files = await fastGlob('**/*', { cwd: join(app, 'dist/client'), dot: true });
      expect(files.some(f => f.endsWith('.map'))).toBe(true);
      const texts = await Promise.all(files.map(f => readFile(join(app, 'dist/client', f), 'utf-8')));
      expect(files.filter((_, i) => texts[i]!.includes('marker-in-'))).toEqual([]);
      // The page itself is still there, and registers its element.
      expect(texts.join('\n')).toContain('browser-page');
      expect(texts.join('\n')).toContain('page-home');
    });
  }
});

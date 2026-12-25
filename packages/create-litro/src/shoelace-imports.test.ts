/**
 * Every registered Shoelace component is JavaScript each visitor downloads, so
 * an app registers the ones it has a tag for and no others.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const STARLIGHT = 'packages/create-litro/recipes/starlight';

/** Each app, and the folders whose code and Markdown it renders. */
const APPS: Record<string, string[]> = {
  docs: ['docs', 'packages/docs-ui/src', 'packages/docs-content/content'],
  'docs-ssr': ['docs-ssr', 'packages/docs-ui/src', 'packages/docs-content/content'],
  [`${STARLIGHT}/template`]: [`${STARLIGHT}/template`],
  [`${STARLIGHT}/template-fast`]: [`${STARLIGHT}/template`, `${STARLIGHT}/template-fast`],
  'playground-starlight': ['playground-starlight'],
  'playground-starlight-fast': ['playground-starlight-fast'],
  'playground-supernova': ['playground-supernova'],
};

const SKIP = new Set(['node_modules', 'dist', '.nitro', '.output', 'test-results']);

async function sources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const found = await Promise.all(
    entries.map(async (entry) => {
      if (SKIP.has(entry.name)) return [];
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sources(path);
      return /\.(ts|md)$/.test(entry.name) ? [await readFile(path, 'utf8')] : [];
    }),
  );
  return found.flat();
}

/** Comments and Markdown code show a tag without rendering it. */
function rendered(source: string): string {
  return source
    .replace(/^```[\s\S]*?^```/gm, '')
    .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
    .replace(/`<[^`\n]*>`/g, '');
}

describe('each app registers only the Shoelace components it uses', () => {
  for (const [app, roots] of Object.entries(APPS)) {
    it(app, async () => {
      const own = (await Promise.all(['app.ts', 'app-main.ts'].map((entry) =>
        readFile(join(REPO, app, entry), 'utf8').catch(() => ''),
      ))).join('\n');
      const imported = [...own.matchAll(/^import '@shoelace-style\/shoelace\/dist\/components\/([a-z-]+)\//gm)]
        .map((match) => `sl-${match[1]}`);

      const used = new Set<string>();
      for (const root of roots) {
        for (const source of await sources(join(REPO, root))) {
          for (const match of rendered(source).matchAll(/<(sl-[a-z-]+)[\s>/]/g)) used.add(match[1]!);
        }
      }

      expect(imported.sort()).toEqual([...used].sort());
    });
  }
});

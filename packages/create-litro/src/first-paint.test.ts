/**
 * The server renders each page, so nothing may hide it while JavaScript loads
 * (CONTENT-005). A `:not(:defined)` rule for every element did exactly that:
 * `litro-outlet` and the page element are undefined until the bundle has run.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const ROOTS = [
  'packages/create-litro/recipes',
  'docs/public',
  'playground-starlight/public',
  'playground-starlight-fast/public',
  'playground-starlight-elena/public',
  'playground-supernova/public',
];

async function stylesheets(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const found = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return stylesheets(path);
      return entry.name.endsWith('.css') ? [path] : [];
    }),
  );
  return found.flat();
}

/** A `:not(:defined)` with no tag name in front of it matches every element. */
const HIDES_EVERYTHING = /(^|[\s,{}*])\*?:not\(:defined\)/m;

describe('server-rendered pages are visible before JavaScript', () => {
  it('no stylesheet hides every undefined element', async () => {
    const files = (await Promise.all(ROOTS.map((root) => stylesheets(join(REPO, root))))).flat();
    expect(files.length).toBeGreaterThan(5);

    const offenders: string[] = [];
    for (const file of files) {
      const css = (await readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
      if (HIDES_EVERYTHING.test(css)) offenders.push(relative(REPO, file));
    }
    expect(offenders).toEqual([]);
  });

  // FAST renders no `:innerHTML` on the server, so these two keep their own rule.
  for (const base of ['packages/create-litro/recipes/starlight/template-fast', 'playground-starlight-fast']) {
    for (const [section, tag] of [['docs', 'page-docs-slug'], ['blog', 'page-blog-slug']]) {
      it(`${base}/pages/${section}/[slug].ts hides only ${tag}`, async () => {
        const source = await readFile(join(REPO, base, 'pages', section!, '[slug].ts'), 'utf8');
        expect(source).toContain(`${tag}:not(:defined) { visibility: hidden; }`);
        expect(source).toContain('head: starlightHead + hideUntilDefined');
      });
    }
  }
});

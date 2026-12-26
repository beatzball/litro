/**
 * The page title in `routes.generated.ts` (issue 361). The client router sets
 * it on a navigation, because `routeMeta` is not in the browser bundle.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanAndWriteClientRoutes } from '../pages.js';
import { titleInSource } from '../page-title.js';

const read = (code: string) => titleInSource(code, 'page.ts');

describe('titleInSource', () => {
  it.each([
    ['a string', `export const routeMeta = { head, title: 'About' };`, 'About'],
    ['a quoted key', `export const routeMeta = { 'title': "About" };`, 'About'],
    ['a cast', `export const routeMeta = { title: 'About' } satisfies Meta as Meta;`, 'About'],
    ['a constant', `const SITE = 'My Site';\nexport const routeMeta = { title: \`About — \${SITE}\` };`, 'About — My Site'],
    ['a sum', `const SITE = 'My Site';\nexport const routeMeta = { title: 'About, ' + SITE };`, 'About, My Site'],
    ['an export list', `const meta = { title: 'About' };\nexport { meta as routeMeta };`, 'About'],
    ['a title after a spread', `export const routeMeta = { ...shared, title: 'About' };`, 'About'],
  ])('reads %s', (_name, code, title) => {
    expect(read(code)).toEqual({ title });
  });

  it.each([
    ['an imported constant', `import { SITE } from './site.js';\nexport const routeMeta = { title: SITE };`],
    ['a call', `export const routeMeta = { title: t('about') };`],
    ['a variable that can change', `let site = 'a';\nexport const routeMeta = { title: site };`],
    ['constants that name each other', `const a = b;\nconst b = a;\nexport const routeMeta = { title: a };`],
    ['a spread', `export const routeMeta = { title: 'About', ...shared };`],
    ['another module', `export { routeMeta } from './meta.js';`],
    ['a function result', `export const routeMeta = makeMeta('About');`],
  ])('says that it cannot read %s', (_name, code) => {
    expect(read(code)).toEqual({ unreadable: true });
  });

  it.each([
    ['no routeMeta', `export default class {}`],
    ['no title', `export const routeMeta = { head: '<meta>' };`],
    ['a routeMeta that is not exported', `const routeMeta = { title: 'About' };`],
    ['a syntax error', `export const routeMeta = { title: 'About'`],
  ])('finds none with %s', (_name, code) => {
    expect(read(code)).toEqual({});
  });
});

describe('routes.generated.ts', () => {
  let root: string | undefined;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('holds the title of each page that has one', async () => {
    root = await mkdtemp(join(tmpdir(), 'litro-title-'));
    await mkdir(join(root, 'pages'));
    await writeFile(join(root, 'pages/about.ts'), `export const routeMeta = { title: 'Say "hi"' };\nexport default class {}\n`);
    await writeFile(join(root, 'pages/plain.ts'), `export default class {}\n`);
    await scanAndWriteClientRoutes(root);
    const entries = (await readFile(join(root, 'routes.generated.ts'), 'utf-8')).split('  },');
    expect(entries.find(e => e.includes('"/about"'))).toContain('title: "Say \\"hi\\"",');
    expect(entries.find(e => e.includes('"/plain"'))).not.toContain('title');
  });
});

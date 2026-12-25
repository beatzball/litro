import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientFilesWithFetchers } from '../client-fetchers.js';

describe('clientFilesWithFetchers', () => {
  it('names the built files that hold a fetcher, and skips public files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'litro-client-fetchers-'));
    try {
      const client = join(root, 'dist/client');
      await mkdir(join(client, 'assets'), { recursive: true });
      await mkdir(join(root, 'public'));
      await writeFile(join(client, 'app.js'), 'console.log(1)');
      await writeFile(join(client, 'assets/page.js'), 'const a={__litroPageData:!0,fetcher:async()=>1}');
      await writeFile(join(client, 'mine.js'), '__litroPageData');
      await writeFile(join(root, 'public/mine.js'), '__litroPageData');
      expect(await clientFilesWithFetchers(client, join(root, 'public'))).toEqual(['assets/page.js']);
      expect(await clientFilesWithFetchers(join(root, 'none'), root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

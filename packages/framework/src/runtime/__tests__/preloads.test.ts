import { describe, it, expect } from 'vitest';
import { pagePreloadUrls } from '../preloads.js';
import { buildShell } from '../shell.js';

const LISTS = { entry: ['assets/boot-1.js'], pages: { 'page-home': ['assets/home-2.js'] } };

describe('pagePreloadUrls', () => {
  it('resolves the names against the entry URL, as the browser does', () => {
    const cases: Array<[string, string]> = [
      ['/_litro/app.js?v=abc', '/_litro/'],
      ['/_litro/app.js', '/_litro/'],
      ['/base/_litro/app.js?v=abc', '/base/_litro/'],
      ['https://cdn.example/v1/app.js?v=abc', 'https://cdn.example/v1/'],
    ];
    for (const [entry, dir] of cases) {
      const urls = pagePreloadUrls('page-home', entry, LISTS);
      expect(urls).toEqual([`${dir}assets/boot-1.js`, `${dir}assets/home-2.js`]);
      expect(new URL('./assets/boot-1.js', new URL(entry, 'http://x')).href).toBe(new URL(urls[0]!, 'http://x').href);
    }
  });

  it('lists the entry chain alone for an unknown page', () => {
    expect(pagePreloadUrls('page-none', '/_litro/app.js', LISTS)).toEqual(['/_litro/assets/boot-1.js']);
  });

  it('lists nothing without lists, or for an entry that is not app.js', () => {
    expect(pagePreloadUrls('page-home', '/_litro/app.js', undefined)).toEqual([]);
    expect(pagePreloadUrls('page-home', 'https://cdn.example/bundle.js?f=/app.js', LISTS)).toEqual([]);
    expect(pagePreloadUrls('page-home', '/app.ts', LISTS)).toEqual([]);
  });
});

describe('buildShell preload links', () => {
  it('writes them after bodyScript and right before the app script, not in the head', () => {
    const { head, foot } = buildShell('page-home', '', {
      bodyScript: '<script>1</script>',
      preloadUrls: ['/_litro/a.js', 'https://cdn.example/b.js?x=1&y="2"'],
      appScriptUrl: '/_litro/app.js?v=abc',
    });
    expect(head).not.toContain('modulepreload');
    expect(foot).toContain(
      `<script>1</script>
  <link rel="modulepreload" href="/_litro/a.js">
  <link rel="modulepreload" href="https://cdn.example/b.js?x=1&amp;y=&quot;2&quot;">
  <script type="module" src="/_litro/app.js?v=abc"></script>`,
    );
  });

  it('writes the same shell as before when there are none', () => {
    expect(buildShell('page-home', '', { preloadUrls: [] })).toEqual(buildShell('page-home', ''));
  });
});

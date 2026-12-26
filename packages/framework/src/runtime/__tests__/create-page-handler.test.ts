/**
 * Unit tests for createPageHandler() — specifically the seoHead / seoTitle
 * extraction from pageData and injection into the HTML shell.
 *
 * Heavy dependencies (framework adapter, H3 streams) are mocked so the test
 * runs in a plain Node environment without a browser or Nitro server.
 *
 * Run with: pnpm --filter @beatzball/litro test
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — must be declared before any imports of the modules under test.
// Vitest hoists vi.mock() calls to the top of the file automatically.
// ---------------------------------------------------------------------------

vi.mock('../shell.js', () => ({
  buildShell: vi.fn().mockReturnValue({ head: '', foot: '' }),
}));

// Mock the adapter resolver to return a minimal adapter that yields an empty stream.
vi.mock('../../adapter/resolve.js', () => ({
  resolveAdapter: vi.fn().mockResolvedValue({
    name: 'lit',
    renderPage: vi.fn().mockReturnValue(
      (async function* () {
        // empty stream
      })(),
    ),
    getHeadScripts: vi.fn().mockReturnValue(''),
    needsDSDPolyfill: true,
    clientEntryModule: '../runtime/client.js',
    vitePlugins: () => [],
    nitroConfig: () => ({}),
  }),
}));

// Mock iterableToReadable to return a PassThrough that ends immediately.
vi.mock('../../adapter/stream.js', async () => {
  const { PassThrough } = await import('node:stream');
  return {
    iterableToReadable: vi.fn().mockImplementation(() => {
      const pt = new PassThrough();
      process.nextTick(() => pt.end());
      return pt;
    }),
  };
});

// requestHeaders map — must be declared via vi.hoisted() so it is available
// inside the vi.mock() factory, which is hoisted to the top of the file.
const { mockRequestHeaders } = vi.hoisted(() => ({
  mockRequestHeaders: { current: {} as Record<string, string> },
}));

vi.mock('h3', () => ({
  defineEventHandler: (fn: Function) => fn,
  setResponseHeader: vi.fn(),
  sendStream: vi.fn().mockResolvedValue(undefined),
  getRequestHeader: vi.fn((_: unknown, name: string) => mockRequestHeaders.current[name.toLowerCase()] ?? undefined),
  getRequestURL: vi.fn(() => new URL('http://localhost/')),
}));

// ---------------------------------------------------------------------------
// Imports — resolved after mocks are registered
// ---------------------------------------------------------------------------

import { buildShell } from '../shell.js';
import { createPageHandler } from '../create-page-handler.js';
import { setResponseHeader, getRequestHeader } from 'h3';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRoute(tag = 'page-test') {
  return {
    filePath: '/fake/page.ts',
    componentTag: tag,
    path: '/',
    isDynamic: false,
    isCatchAll: false,
  };
}

function makePageData(fetcher: (event: unknown) => Promise<unknown>) {
  return { __litroPageData: true as const, fetcher };
}

// Call the handler with a minimal fake H3 event.
async function callHandler(handler: unknown): Promise<void> {
  await (handler as (event: unknown) => Promise<void>)({});
}

// Call the handler and return its result (needed for JSON branch tests).
async function callHandlerWithResult(handler: unknown): Promise<unknown> {
  return (handler as (event: unknown) => Promise<unknown>)({});
}

// Return the options object passed to buildShell in the last call.
function lastBuildShellOpts(): Parameters<typeof buildShell>[2] {
  const calls = vi.mocked(buildShell).mock.calls;
  return calls[calls.length - 1]?.[2];
}

// ---------------------------------------------------------------------------
// seoHead injection
// ---------------------------------------------------------------------------

describe('createPageHandler — seoHead from pageData', () => {
  beforeEach(() => {
    vi.mocked(buildShell).mockClear();
  });

  it('passes seoHead string to buildShell as head option', async () => {
    const seoHead = '<meta name="description" content="Test page" />';
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ seoHead })) },
    });

    await callHandler(handler);

    expect(vi.mocked(buildShell)).toHaveBeenCalledOnce();
    expect(lastBuildShellOpts()?.head).toBe(seoHead);
  });

  it('ignores non-string seoHead values (number, object, null)', async () => {
    for (const badValue of [42, {}, null, true]) {
      vi.mocked(buildShell).mockClear();
      const handler = createPageHandler({
        route: makeRoute(),
        pageModule: { pageData: makePageData(async () => ({ seoHead: badValue })) },
      });
      await callHandler(handler);
      // head should be undefined (empty staticHead + empty dynamicHead → falsy → undefined)
      expect(lastBuildShellOpts()?.head).toBeUndefined();
    }
  });

  it('uses only seoHead when routeMeta.head is absent', async () => {
    const seoHead = '<meta property="og:title" content="My Post" />';
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ seoHead })) },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.head).toBe(seoHead);
  });

  it('omits head option when neither routeMeta.head nor seoHead are present', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ message: 'hello' })) },
    });

    await callHandler(handler);

    // '' + '' = '' which is falsy → '' || undefined = undefined
    expect(lastBuildShellOpts()?.head).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// routeMeta.head + seoHead concatenation
// ---------------------------------------------------------------------------

describe('createPageHandler — routeMeta.head + seoHead concatenation', () => {
  beforeEach(() => {
    vi.mocked(buildShell).mockClear();
  });

  it('concatenates routeMeta.head and seoHead in that order', async () => {
    const staticHead = '<link rel="stylesheet" href="/styles.css" />';
    const seoHead = '<meta name="description" content="SEO desc" />';
    const handler = createPageHandler({
      route: makeRoute(),
      routeMeta: { head: staticHead },
      pageModule: { pageData: makePageData(async () => ({ seoHead })) },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.head).toBe(staticHead + seoHead);
  });

  it('uses only routeMeta.head when pageData returns no seoHead', async () => {
    const staticHead = '<link rel="preload" href="/font.woff2" as="font" />';
    const handler = createPageHandler({
      route: makeRoute(),
      routeMeta: { head: staticHead },
      pageModule: { pageData: makePageData(async () => ({ message: 'data' })) },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.head).toBe(staticHead);
  });
});

// ---------------------------------------------------------------------------
// seoTitle injection
// ---------------------------------------------------------------------------

describe('createPageHandler — seoTitle from pageData', () => {
  beforeEach(() => {
    vi.mocked(buildShell).mockClear();
  });

  it('passes seoTitle from pageData as title option', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ seoTitle: 'Dynamic Title' })) },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.title).toBe('Dynamic Title');
  });

  it('seoTitle overrides routeMeta.title', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      routeMeta: { title: 'Static Title' },
      pageModule: { pageData: makePageData(async () => ({ seoTitle: 'Dynamic Title' })) },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.title).toBe('Dynamic Title');
  });

  it('falls back to routeMeta.title when seoTitle is absent', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      routeMeta: { title: 'Static Title' },
      pageModule: { pageData: makePageData(async () => ({ message: 'data' })) },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.title).toBe('Static Title');
  });

  it('title is undefined when neither seoTitle nor routeMeta.title are present', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ message: 'data' })) },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.title).toBeUndefined();
  });

  // The client router reads the page's own title too, so a reload and a
  // navigation have to agree when the app's handler passes no routeMeta.
  it("uses the page's own routeMeta.title when the handler passes none", async () => {
    await callHandler(createPageHandler({ route: makeRoute(), pageModule: { routeMeta: { title: 'About' } } }));

    expect(lastBuildShellOpts()?.title).toBe('About');
    expect(lastBuildShellOpts()?.handlerTitle).toBeUndefined();
  });

  it('tells the router about a title that comes from the handler', async () => {
    await callHandler(createPageHandler({ route: makeRoute(), routeMeta: { title: 'My App' }, pageModule: {} }));

    expect(lastBuildShellOpts()?.title).toBe('My App');
    expect(lastBuildShellOpts()?.handlerTitle).toBe('My App');
  });
});

// ---------------------------------------------------------------------------
// bodyScript injection
// ---------------------------------------------------------------------------

describe('createPageHandler — bodyScript from pageData', () => {
  beforeEach(() => {
    vi.mocked(buildShell).mockClear();
  });

  const BODY_SCRIPT = '<script>window.__prePaint = true;</script>';

  it('passes bodyScript string to buildShell as bodyScript option', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ bodyScript: BODY_SCRIPT })) },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.bodyScript).toBe(BODY_SCRIPT);
  });

  it('strips bodyScript from the serialized client JSON, keeping other fields', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: {
        pageData: makePageData(async () => ({ bodyScript: BODY_SCRIPT, message: 'hello' })),
      },
    });

    await callHandler(handler);

    const json = lastBuildShellOpts()?.serverDataJson;
    expect(json).toBeDefined();
    expect(JSON.parse(json as string)).toEqual({ message: 'hello' });
  });

  it('ignores non-string bodyScript values (number, object, null)', async () => {
    for (const badValue of [42, { js: 'x' }, null]) {
      const handler = createPageHandler({
        route: makeRoute(),
        pageModule: { pageData: makePageData(async () => ({ bodyScript: badValue })) },
      });

      await callHandler(handler);

      expect(lastBuildShellOpts()?.bodyScript).toBeUndefined();
    }
  });

  it('omits bodyScript option when pageData does not return one', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ message: 'hello' })) },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.bodyScript).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// pageData fetch failure
// ---------------------------------------------------------------------------

describe('createPageHandler — pageData.fetcher failure', () => {
  beforeEach(() => {
    vi.mocked(buildShell).mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('still calls buildShell with routeMeta values when fetcher throws', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      routeMeta: { title: 'Static Title', head: '<link rel="stylesheet" />' },
      pageModule: {
        pageData: makePageData(async () => {
          throw new Error('Data fetch failed');
        }),
      },
    });

    await callHandler(handler);

    expect(vi.mocked(buildShell)).toHaveBeenCalledOnce();
    const opts = lastBuildShellOpts();
    expect(opts?.title).toBe('Static Title');
    expect(opts?.head).toBe('<link rel="stylesheet" />');
  });

  it('emits a console.warn with the component tag and error when fetcher throws', async () => {
    const warnSpy = vi.mocked(console.warn as (...args: unknown[]) => void);
    const handler = createPageHandler({
      route: makeRoute('page-blog-slug'),
      pageModule: {
        pageData: makePageData(async () => {
          throw new Error('Network error');
        }),
      },
    });

    await callHandler(handler);

    expect(warnSpy).toHaveBeenCalledWith(
      '[litro] pageData.fetcher failed for',
      'page-blog-slug',
      expect.any(Error),
    );
  });

  it('head is undefined (not the error) when fetcher throws and no routeMeta.head', async () => {
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: {
        pageData: makePageData(async () => {
          throw new Error('fail');
        }),
      },
    });

    await callHandler(handler);

    expect(lastBuildShellOpts()?.head).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Content negotiation — Accept: application/json
// ---------------------------------------------------------------------------

describe('createPageHandler — Accept: application/json content negotiation', () => {
  beforeEach(() => {
    vi.mocked(buildShell).mockClear();
    vi.mocked(setResponseHeader).mockClear();
    vi.mocked(getRequestHeader).mockClear();
    mockRequestHeaders.current = {};
  });

  it('returns pageData result as JSON when Accept: application/json is sent', async () => {
    mockRequestHeaders.current = { accept: 'application/json' };
    const payload = { title: 'Hello', count: 3 };
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => payload) },
    });

    const result = await callHandlerWithResult(handler);

    expect(result).toEqual(payload);
  });

  it('sets content-type: application/json on JSON requests', async () => {
    mockRequestHeaders.current = { accept: 'application/json' };
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ x: 1 })) },
    });

    await callHandlerWithResult(handler);

    expect(vi.mocked(setResponseHeader)).toHaveBeenCalledWith(
      expect.anything(),
      'content-type',
      'application/json; charset=utf-8',
    );
  });

  it('sets vary: Accept on JSON requests', async () => {
    mockRequestHeaders.current = { accept: 'application/json' };
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ x: 1 })) },
    });

    await callHandlerWithResult(handler);

    expect(vi.mocked(setResponseHeader)).toHaveBeenCalledWith(
      expect.anything(),
      'vary',
      'Accept',
    );
  });

  it('returns {} when there is no pageData export and Accept: application/json', async () => {
    mockRequestHeaders.current = { accept: 'application/json' };
    // pageModule with no pageData
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: {},
    });

    const result = await callHandlerWithResult(handler);

    expect(result).toEqual({});
  });

  it('returns {} when pageModule is absent and Accept: application/json', async () => {
    mockRequestHeaders.current = { accept: 'application/json' };
    const handler = createPageHandler({
      route: makeRoute(),
    });

    const result = await callHandlerWithResult(handler);

    expect(result).toEqual({});
  });

  it('returns {} when pageData.fetcher throws on a JSON request', async () => {
    mockRequestHeaders.current = { accept: 'application/json' };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handler = createPageHandler({
      route: makeRoute('page-err'),
      pageModule: {
        pageData: makePageData(async () => {
          throw new Error('boom');
        }),
      },
    });

    const result = await callHandlerWithResult(handler);

    expect(result).toEqual({});
  });

  it('emits console.warn with the component tag when fetcher throws on JSON request', async () => {
    mockRequestHeaders.current = { accept: 'application/json' };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handler = createPageHandler({
      route: makeRoute('page-warn-tag'),
      pageModule: {
        pageData: makePageData(async () => {
          throw new Error('failure');
        }),
      },
    });

    await callHandlerWithResult(handler);

    expect(warnSpy).toHaveBeenCalledWith(
      '[litro] pageData.fetcher failed (JSON request) for',
      'page-warn-tag',
      expect.any(Error),
    );
  });

  it('does NOT call buildShell or sendStream on JSON requests', async () => {
    mockRequestHeaders.current = { accept: 'application/json' };
    const { sendStream } = await import('h3');
    vi.mocked(sendStream).mockClear();

    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ msg: 'hi' })) },
    });

    await callHandlerWithResult(handler);

    expect(vi.mocked(buildShell)).not.toHaveBeenCalled();
    expect(vi.mocked(sendStream)).not.toHaveBeenCalled();
  });

  it('also matches Accept header containing application/json among other types', async () => {
    mockRequestHeaders.current = { accept: 'text/html,application/json,*/*' };
    const payload = { found: true };
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => payload) },
    });

    const result = await callHandlerWithResult(handler);

    expect(result).toEqual(payload);
  });
});

// ---------------------------------------------------------------------------
// HTML path — vary: Accept header
// ---------------------------------------------------------------------------

describe('createPageHandler — vary: Accept on HTML path', () => {
  beforeEach(() => {
    vi.mocked(buildShell).mockClear();
    vi.mocked(setResponseHeader).mockClear();
    mockRequestHeaders.current = {};
  });

  it('sets vary: Accept header on normal HTML responses', async () => {
    // No Accept: application/json — normal HTML path
    const handler = createPageHandler({
      route: makeRoute(),
      pageModule: { pageData: makePageData(async () => ({ message: 'hi' })) },
    });

    await callHandler(handler);

    expect(vi.mocked(setResponseHeader)).toHaveBeenCalledWith(
      expect.anything(),
      'vary',
      'Accept',
    );
  });
});

// ---------------------------------------------------------------------------
// Client entry URL — issue 253
// ---------------------------------------------------------------------------

describe('createPageHandler — client entry URL', () => {
  const g = globalThis as Record<string, unknown>;

  beforeEach(() => {
    vi.mocked(buildShell).mockClear();
    mockRequestHeaders.current = {};
    delete g.__litro_app_version__;
  });

  it('loads the bare /_litro/app.js when the manifest set no version', async () => {
    await callHandler(createPageHandler({ route: makeRoute(), pageModule: {} }));
    expect(lastBuildShellOpts()?.appScriptUrl).toBe('/_litro/app.js');
  });

  it('loads /_litro/app.js?v=<version> when the manifest set one', async () => {
    g.__litro_app_version__ = '1ee500dabf80';
    await callHandler(createPageHandler({ route: makeRoute(), pageModule: {} }));
    expect(lastBuildShellOpts()?.appScriptUrl).toBe('/_litro/app.js?v=1ee500dabf80');
    delete g.__litro_app_version__;
  });

  it('uses the appScriptUrl option in production', async () => {
    g.__litro_app_version__ = 'abc';
    await callHandler(
      createPageHandler({ route: makeRoute(), pageModule: {}, appScriptUrl: '/custom/app.js' }),
    );
    expect(lastBuildShellOpts()?.appScriptUrl).toBe('/custom/app.js');
    delete g.__litro_app_version__;
  });

  it('preloads the entry chain and this route\'s chunks, but not under litro dev', async () => {
    const tag = makeRoute().componentTag;
    g.__litro_preloads__ = {
      entry: ['assets/boot.js'],
      pages: { [tag]: ['assets/mine.js'], 'page-other': ['assets/other.js'] },
    };
    const savedDev = process.env.LITRO_DEV;
    try {
      await callHandler(createPageHandler({ route: makeRoute(), pageModule: {} }));
      expect(lastBuildShellOpts()?.preloadUrls).toEqual(['/_litro/assets/boot.js', '/_litro/assets/mine.js']);

      process.env.LITRO_DEV = 'true';
      await callHandler(createPageHandler({ route: makeRoute(), pageModule: {} }));
      expect(lastBuildShellOpts()?.preloadUrls).toEqual([]);
    } finally {
      delete g.__litro_preloads__;
      if (savedDev === undefined) delete process.env.LITRO_DEV;
      else process.env.LITRO_DEV = savedDev;
    }
  });
});

describe("createPageHandler — the dev refresh script", () => {
  const saved = { dev: process.env.LITRO_DEV, live: process.env.LITRO_DEV_LIVE_ENTRY };
  const set = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  const refreshWith = async (dev?: string, live?: string, options = {}) => {
    set('LITRO_DEV', dev);
    set('LITRO_DEV_LIVE_ENTRY', live);
    vi.mocked(buildShell).mockClear();
    await callHandler(createPageHandler({ route: makeRoute(), pageModule: {}, ...options }));
    return lastBuildShellOpts()?.devRefresh;
  };
  afterEach(() => {
    set('LITRO_DEV', saved.dev);
    set('LITRO_DEV_LIVE_ENTRY', saved.live);
  });

  it('is on the page under litro dev, so that an edit reloads it (issue 358)', async () => {
    expect(await refreshWith('true', '1')).toBe(true);
  });

  it('is on the fallback page of a failed render too', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const adapter = { getHeadScripts: () => '', renderPage: () => { throw new Error('no render'); } };
    expect(await refreshWith('true', '1', { adapter })).toBe(true);
  });

  it('never reaches a production page', async () => {
    expect(await refreshWith()).toBe(false);
    expect(await refreshWith(undefined, '1')).toBe(false);
  });

  it('is not on the page of an app with the older dev middleware', async () => {
    expect(await refreshWith('true')).toBe(false);
  });
});

describe('shellScriptOptions (inlineScripts)', async () => {
  const { shellScriptOptions } = await import('../create-page-handler.js');

  it('is inline by default', () => {
    expect(shellScriptOptions(undefined, { isDev: false, basePath: '', files: 'all' })).toEqual({});
    expect(shellScriptOptions(true, { isDev: false, basePath: '', files: 'all' })).toEqual({});
  });

  it('serves files under the base path in production when the build has them', () => {
    expect(shellScriptOptions(false, { isDev: false, basePath: '/b', files: 'all' })).toEqual({
      inlineScripts: false,
      scriptFilesUrl: '/b/_litro/assets',
    });
  });

  it('stays inline in dev, and in a build without the files', () => {
    expect(shellScriptOptions(false, { isDev: true, basePath: '', files: 'all' })).toEqual({});
    expect(shellScriptOptions(false, { isDev: false, basePath: '', files: 'none' })).toEqual({});
    expect(shellScriptOptions(false, { isDev: false, basePath: '', files: 'partial' })).toEqual({});
  });
});

describe('fallback shell — DSD polyfill', () => {
  it('follows the adapter, so an Elena-like adapter gets no polyfill on SSR failure', async () => {
    mockRequestHeaders.current = {};
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(buildShell).mockClear();
    const handler = createPageHandler({
      route: makeRoute('page-fallback'),
      adapter: {
        name: 'elena',
        renderPage: () => {
          throw new Error('ssr blew up');
        },
        getHeadScripts: () => '',
        needsDSDPolyfill: false,
      } as unknown as import('../../adapter/types.js').FrameworkAdapter,
    });

    await callHandlerWithResult(handler);

    const calls = vi.mocked(buildShell).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[calls.length - 1][2]?.includeDSDPolyfill).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Prerender list (static builds) — see runtime/prerender-routes.ts
// ---------------------------------------------------------------------------

describe('createPageHandler — x-nitro-prerender header', () => {
  const store = globalThis as Record<string, unknown>;
  const lastHeader = () =>
    vi.mocked(setResponseHeader).mock.calls.filter(([, name]) => name === 'x-nitro-prerender').at(-1)?.[2];

  it('names every page with the first page only', async () => {
    store.__litro_prerender_pages__ = [
      { path: '/about', file: 'pages/about.ts' },
      { path: '/blog/:slug', file: 'pages/blog/[slug].ts', module: { generateRoutes: () => ['/blog/a,b'] } },
    ];
    const handler = createPageHandler({ route: makeRoute(), pageModule: {} });
    await callHandler(handler);
    expect(lastHeader()).toBe('/__og/index.png,%2Fabout,%2Fblog%2Fa%2Cb');
    await callHandler(handler);
    expect(lastHeader()).toBe('/__og/index.png');
    delete store.__litro_prerender_result__;
  });

  it('names only the OG image outside a static build', async () => {
    await callHandler(createPageHandler({ route: makeRoute(), pageModule: {} }));
    expect(lastHeader()).toBe('/__og/index.png');
  });
});

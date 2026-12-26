/**
 * Unit tests for LitroRouter and h3ToURLPattern.
 *
 * Run with: pnpm --filter litro-router test
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// URLPattern type — mirrors the declare in index.ts so tests can use it.
// ---------------------------------------------------------------------------
interface URLPatternInit { pathname?: string }
interface URLPatternResult { pathname: { groups: Record<string, string | undefined> } }
declare class URLPattern {
  constructor(init?: URLPatternInit);
  exec(input?: URLPatternInit): URLPatternResult | null;
}

// ---------------------------------------------------------------------------
// jsdom environment stubs — must run before the router module loads
// ---------------------------------------------------------------------------

// jsdom doesn't implement scrollTo or CSS.escape — provide no-op stubs.
if (typeof window.scrollTo !== 'function' || (window.scrollTo as unknown) === undefined) {
  window.scrollTo = (() => {}) as typeof window.scrollTo;
}
// jsdom has no layout engine, so scrollIntoView does nothing. Record its
// targets instead, so a test can assert which element the router scrolled to.
const scrollIntoViewTargets: Element[] = [];
Element.prototype.scrollIntoView = function (this: Element) {
  scrollIntoViewTargets.push(this);
};

if (typeof CSS === 'undefined' || typeof CSS.escape !== 'function') {
  (globalThis as Record<string, unknown>).CSS = {
    escape: (s: string) => s.replace(/([^\w-])/g, '\\$1'),
  };
}

// Ensure the native URLPattern is NOT available so the router's built-in
// fallback activates. This simulates Safari < 18.2 / iOS < 18.2.
delete (globalThis as Record<string, unknown>).URLPattern;

// Import AFTER deleting globalThis.URLPattern so the fallback installs.
const { LitroRouter, h3ToURLPattern, normalizePathname } = await import('../index.js');

// ---------------------------------------------------------------------------
// h3ToURLPattern — catch-all syntax conversion
// ---------------------------------------------------------------------------

describe('h3ToURLPattern', () => {
  it('leaves static paths unchanged', () => {
    expect(h3ToURLPattern('/')).toBe('/');
    expect(h3ToURLPattern('/about')).toBe('/about');
    expect(h3ToURLPattern('/blog/post')).toBe('/blog/post');
  });

  it('leaves named params unchanged', () => {
    expect(h3ToURLPattern('/blog/:slug')).toBe('/blog/:slug');
    expect(h3ToURLPattern('/docs/:section/:page')).toBe('/docs/:section/:page');
  });

  it('converts :param(.*)* to :param* (catch-all)', () => {
    expect(h3ToURLPattern('/:all(.*)*')).toBe('/:all*');
    expect(h3ToURLPattern('/files/:rest(.*)*')).toBe('/files/:rest*');
  });

  it('leaves optional :param? unchanged', () => {
    expect(h3ToURLPattern('/docs/:section?')).toBe('/docs/:section?');
  });

  it('does not modify plain named params that happen to precede other segments', () => {
    expect(h3ToURLPattern('/a/:b/c')).toBe('/a/:b/c');
  });
});

// ---------------------------------------------------------------------------
// No click interceptor on document
//
// The global click interceptor (_interceptClicks) was removed. LitroRouter
// no longer calls document.addEventListener('click', ...) in setRoutes().
// Plain <a> tags do full page reloads; only <litro-link> (which calls
// LitroRouter.go() directly) performs SPA navigation.
// ---------------------------------------------------------------------------

describe('LitroRouter — no document click listener', () => {
  it('setRoutes() does not register a click listener on document', () => {
    const clickListeners: EventListenerOrEventListenerObject[] = [];
    const original = document.addEventListener.bind(document);
    const spy = vi.spyOn(document, 'addEventListener').mockImplementation(
      (type: string, listener: EventListenerOrEventListenerObject, ...rest: Parameters<typeof document.addEventListener> extends [string, EventListenerOrEventListenerObject, ...infer R] ? R : never[]) => {
        if (type === 'click') clickListeners.push(listener);
        original(type, listener, ...(rest as [EventListenerOptions | boolean | undefined]));
      },
    );

    const outlet = document.createElement('div');
    document.body.appendChild(outlet);
    if (!customElements.get('no-click-page')) {
      customElements.define('no-click-page', class extends HTMLElement {});
    }
    const router = new LitroRouter(outlet);
    router.setRoutes([{ path: '/', component: 'no-click-page' }]);

    expect(clickListeners).toHaveLength(0);

    spy.mockRestore();
    outlet.remove();
  });

  it('clicking a plain <a> tag does NOT call LitroRouter.go()', () => {
    // setRoutes() registers only a popstate listener, not a click listener.
    // A plain <a href="/about"> click therefore triggers full navigation, not SPA.
    const goSpy = vi.spyOn(history, 'pushState');

    const outlet = document.createElement('div');
    document.body.appendChild(outlet);
    if (!customElements.get('no-intercept-page')) {
      customElements.define('no-intercept-page', class extends HTMLElement {});
    }
    const router = new LitroRouter(outlet);
    router.setRoutes([{ path: '/about', component: 'no-intercept-page' }]);

    // Simulate a click on a plain anchor in the document
    const anchor = document.createElement('a');
    anchor.href = '/about';
    document.body.appendChild(anchor);

    // Dispatch a click event — LitroRouter should NOT intercept it,
    // so pushState should NOT be called as a result of the click.
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(clickEvent);

    // pushState was NOT called by the router's click handler (there is none)
    expect(goSpy).not.toHaveBeenCalled();

    goSpy.mockRestore();
    anchor.remove();
    outlet.remove();
  });
});

// ---------------------------------------------------------------------------
// LitroRouter.go()
// ---------------------------------------------------------------------------

describe('LitroRouter.go()', () => {
  it('pushes a new history entry', () => {
    const spy = vi.spyOn(history, 'pushState');
    LitroRouter.go('/about');
    expect(spy).toHaveBeenCalledWith(null, '', '/about');
    spy.mockRestore();
  });

  it('dispatches a popstate event on window', () => {
    return new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true });
      LitroRouter.go('/dispatch-test');
    });
  });
});

// ---------------------------------------------------------------------------
// Route resolution
// ---------------------------------------------------------------------------

describe('LitroRouter — setRoutes and resolve', () => {
  let outlet: HTMLDivElement;
  let router: InstanceType<typeof LitroRouter>;

  beforeEach(() => {
    outlet = document.createElement('div');
    document.body.appendChild(outlet);
    router = new LitroRouter(outlet);
  });

  afterEach(() => {
    outlet.remove();
  });

  it('mounts the matching static-route component into the outlet', async () => {
    history.replaceState(null, '', '/');
    if (!customElements.get('rr-home')) {
      customElements.define('rr-home', class extends HTMLElement {});
    }
    router.setRoutes([{ path: '/', component: 'rr-home' }]);
    await new Promise(r => setTimeout(r, 0));
    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-home');
  });

  it('extracts named params and passes them to onBeforeEnter', async () => {
    history.replaceState(null, '', '/blog/hello-world');
    let receivedParams: Record<string, string | undefined> | undefined;
    customElements.define('rr-blog-slug', class extends HTMLElement {
      onBeforeEnter(loc: { params: Record<string, string | undefined> }) {
        receivedParams = loc.params;
      }
    });
    router.setRoutes([{ path: '/blog/:slug', component: 'rr-blog-slug' }]);
    await new Promise(r => setTimeout(r, 0));
    expect(receivedParams?.slug).toBe('hello-world');
  });

  it('matches catch-all routes (/:all(.*)*)', async () => {
    history.replaceState(null, '', '/some/deep/unknown/path');
    if (!customElements.get('rr-catch')) {
      customElements.define('rr-catch', class extends HTMLElement {});
    }
    router.setRoutes([{ path: '/:all(.*)*', component: 'rr-catch' }]);
    await new Promise(r => setTimeout(r, 0));
    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-catch');
  });

  it('removes stale outlet children after the new element renders (FOUC prevention)', async () => {
    // The new element is appended hidden alongside stale content while it
    // renders, then stale content is removed and the new element is revealed.
    // This prevents layout shifts caused by clearing before the new element
    // is ready. The swap happens after a requestAnimationFrame; jsdom fires
    // rAF via a ~16ms timeout, so we wait 50ms to be safe.
    history.replaceState(null, '', '/');
    const stale = document.createElement('span');
    outlet.appendChild(stale);
    if (!customElements.get('rr-fresh')) {
      customElements.define('rr-fresh', class extends HTMLElement {});
    }
    router.setRoutes([{ path: '/', component: 'rr-fresh' }]);
    await new Promise(r => setTimeout(r, 50));
    expect(outlet.querySelector('span')).toBeNull();
    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-fresh');
  });

  it('marks the outlet data-litro-settled only after the atomic swap completes', async () => {
    // Until the swap, the visible content on an initial load is the SSR'd
    // shell whose event handlers are not wired — the attribute is the
    // router's observable "current page element is live" signal, polled by
    // consumers (including e2e tests) before interacting with the page.
    history.replaceState(null, '', '/');
    const ssrShell = document.createElement('span');
    outlet.appendChild(ssrShell);
    if (!customElements.get('rr-settle')) {
      customElements.define('rr-settle', class extends HTMLElement {});
    }
    expect(outlet.hasAttribute('data-litro-settled')).toBe(false);
    router.setRoutes([{ path: '/', component: 'rr-settle' }]);
    // Synchronously after setRoutes the swap is still pending (updateComplete
    // + rAF have not run) — the marker must not be set yet.
    expect(outlet.hasAttribute('data-litro-settled')).toBe(false);
    await new Promise(r => setTimeout(r, 50));
    expect(outlet.hasAttribute('data-litro-settled')).toBe(true);
    // And it is set by the same pass that removed the stale SSR content.
    expect(outlet.querySelector('span')).toBeNull();
  });

  it('runs action() before mounting the component', async () => {
    history.replaceState(null, '', '/');
    const order: string[] = [];
    let mountedAfterAction = false;
    customElements.define('rr-action-order', class extends HTMLElement {
      connectedCallback() {
        mountedAfterAction = order.includes('action');
      }
    });
    router.setRoutes([{
      path: '/',
      component: 'rr-action-order',
      action: async () => { order.push('action'); },
    }]);
    await new Promise(r => setTimeout(r, 10));
    expect(order).toContain('action');
    expect(mountedAfterAction).toBe(true);
  });

  it('does not mount anything when no route has a component', async () => {
    history.replaceState(null, '', '/');
    router.setRoutes([{ path: '/' }]); // no component key
    await new Promise(r => setTimeout(r, 0));
    expect(outlet.children.length).toBe(0);
  });

  it('does not scroll to top on the first resolve after a document load', async () => {
    // Issue 196. The browser restores the scroll position of a reloaded page
    // before any script runs. A scrollTo(0, 0) here throws that away, and the
    // reader lands back at the top of the page.
    history.replaceState(null, '', '/');
    if (!customElements.get('rr-scroll-load')) {
      customElements.define('rr-scroll-load', class extends HTMLElement {});
    }
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    router.setRoutes([{ path: '/', component: 'rr-scroll-load' }]);
    await new Promise(r => setTimeout(r, 50));
    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-scroll-load');
    expect(scrollSpy).not.toHaveBeenCalled();
    scrollSpy.mockRestore();
  });

  it('scrolls to top when a link click navigates to a new page', async () => {
    history.replaceState(null, '', '/');
    if (!customElements.get('rr-scroll-push')) {
      customElements.define('rr-scroll-push', class extends HTMLElement {});
    }
    router.setRoutes([{ path: '/scroll-push', component: 'rr-scroll-push' }]);
    await new Promise(r => setTimeout(r, 20)); // initial resolve, no match
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    LitroRouter.go('/scroll-push');
    await new Promise(r => setTimeout(r, 50));

    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-scroll-push');
    expect(scrollSpy).toHaveBeenCalledWith(0, 0);
    scrollSpy.mockRestore();
  });

  it('leaves the scroll position alone on a back or forward move', async () => {
    // A genuine popstate. The browser restores the position saved for the
    // entry it moved to, so the router must not scroll to the top.
    history.replaceState(null, '', '/');
    if (!customElements.get('rr-scroll-back')) {
      customElements.define('rr-scroll-back', class extends HTMLElement {});
    }
    router.setRoutes([{ path: '/scroll-back', component: 'rr-scroll-back' }]);
    await new Promise(r => setTimeout(r, 20)); // initial resolve, no match
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    // What the browser does for back/forward: change the URL, then fire
    // popstate. No pushState, and no flag set by LitroRouter.go().
    history.replaceState(null, '', '/scroll-back');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await new Promise(r => setTimeout(r, 50));

    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-scroll-back');
    expect(scrollSpy).not.toHaveBeenCalled();
    scrollSpy.mockRestore();
  });

  it('puts the reader back where they were on a back or forward move', async () => {
    // The browser restores the offset while the page being left is still on
    // screen, so a move back to a longer page is clamped to the shorter page's
    // height. The router re-applies the saved offset after the new page has
    // rendered. jsdom reports scrollY as 0, so drive it directly.
    history.replaceState(null, '', '/mem-one');
    for (const tag of ['rr-mem-one', 'rr-mem-two']) {
      if (!customElements.get(tag)) customElements.define(tag, class extends HTMLElement {});
    }
    router.setRoutes([
      { path: '/mem-one', component: 'rr-mem-one' },
      { path: '/mem-two', component: 'rr-mem-two' },
    ]);
    await new Promise(r => setTimeout(r, 50));

    // The reader scrolls down page one.
    Object.defineProperty(window, 'scrollY', { value: 940, writable: true, configurable: true });
    window.dispatchEvent(new Event('scroll'));

    // A link click to page two, then back to page one.
    LitroRouter.go('/mem-two');
    await new Promise(r => setTimeout(r, 50));
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    history.replaceState(null, '', '/mem-one');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await new Promise(r => setTimeout(r, 50));

    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-mem-one');
    expect(scrollSpy).toHaveBeenCalledWith({ top: 940, left: 0, behavior: 'instant' });
    scrollSpy.mockRestore();
  });

  it('does not invent a position for a page it has never seen', async () => {
    history.replaceState(null, '', '/mem-fresh');
    for (const tag of ['rr-fresh-one', 'rr-fresh-two']) {
      if (!customElements.get(tag)) customElements.define(tag, class extends HTMLElement {});
    }
    router.setRoutes([
      { path: '/mem-fresh', component: 'rr-fresh-one' },
      { path: '/mem-unseen', component: 'rr-fresh-two' },
    ]);
    await new Promise(r => setTimeout(r, 50));
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    // A back move to a page with no saved offset: the browser owns it.
    history.replaceState(null, '', '/mem-unseen');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await new Promise(r => setTimeout(r, 50));

    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-fresh-two');
    expect(scrollSpy).not.toHaveBeenCalled();
    scrollSpy.mockRestore();
  });

  it('does not scroll to top when the URL has a hash fragment', async () => {
    history.replaceState(null, '', '/');
    if (!customElements.get('rr-scroll-hash')) {
      customElements.define('rr-scroll-hash', class extends HTMLElement {});
    }
    router.setRoutes([{ path: '/scroll-hash', component: 'rr-scroll-hash' }]);
    await new Promise(r => setTimeout(r, 20));
    const scrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});

    LitroRouter.go('/scroll-hash#section');
    await new Promise(r => setTimeout(r, 50));

    // scrollTo(0, 0) must NOT be called — _scrollToHash runs instead.
    expect(scrollSpy).not.toHaveBeenCalledWith(0, 0);
    scrollSpy.mockRestore();
  });

  it('scrolls to a hash target inside a shadow root on a fresh load', async () => {
    history.replaceState(null, '', '/hash-deep#deep-heading');
    if (!customElements.get('rr-hash-deep')) {
      customElements.define('rr-hash-deep', class extends HTMLElement {
        connectedCallback() {
          const root = this.attachShadow({ mode: 'open' });
          const h = document.createElement('h2');
          h.id = 'deep-heading';
          root.appendChild(h);
        }
      });
    }
    router.setRoutes([{ path: '/hash-deep', component: 'rr-hash-deep' }]);
    await new Promise(r => setTimeout(r, 50));

    const heading = outlet.firstElementChild?.shadowRoot?.getElementById('deep-heading');
    expect(heading).toBeTruthy();
    // jsdom has no layout, so scrollIntoView is a no-op stub we can spy on.
    expect(scrollIntoViewTargets).toContain(heading);
  });

  it('ignores the hash on a reloaded page, leaving the restored position', async () => {
    // A reload already has the reader's position restored by the browser. The
    // hash is only where they first entered the page, so it must not win.
    const navSpy = vi.spyOn(performance, 'getEntriesByType').mockImplementation(
      ((type: string) =>
        (type === 'navigation' ? [{ type: 'reload' }] : [])) as unknown as typeof performance.getEntriesByType,
    );
    history.replaceState(null, '', '/hash-reload#deep-heading');
    if (!customElements.get('rr-hash-reload')) {
      customElements.define('rr-hash-reload', class extends HTMLElement {
        connectedCallback() {
          const root = this.attachShadow({ mode: 'open' });
          const h = document.createElement('h2');
          h.id = 'deep-heading';
          root.appendChild(h);
        }
      });
    }
    scrollIntoViewTargets.length = 0;
    router.setRoutes([{ path: '/hash-reload', component: 'rr-hash-reload' }]);
    await new Promise(r => setTimeout(r, 50));

    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-hash-reload');
    expect(scrollIntoViewTargets).toHaveLength(0);
    navSpy.mockRestore();
  });

  it('re-resolves when LitroRouter.go() triggers popstate', async () => {
    if (!customElements.get('rr-nav')) {
      customElements.define('rr-nav', class extends HTMLElement {});
    }
    history.replaceState(null, '', '/');
    router.setRoutes([{ path: '/nav-target', component: 'rr-nav' }]);
    await new Promise(r => setTimeout(r, 0)); // initial resolve (no match)

    LitroRouter.go('/nav-target');
    await new Promise(r => setTimeout(r, 50));
    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-nav');
  });
});

// ---------------------------------------------------------------------------
// URLPattern fallback (LitroURLPattern)
//
// The router installs a minimal URLPattern fallback on globalThis when the
// native API is missing (Safari < 18.2 / iOS < 18.2). These tests verify
// the fallback is active and handles all Litro route patterns correctly.
// ---------------------------------------------------------------------------

describe('URLPattern fallback (LitroURLPattern)', () => {
  it('installs on globalThis when native URLPattern is absent', () => {
    const g = globalThis as Record<string, unknown>;
    expect(typeof g.URLPattern).toBe('function');
    // The fallback class is named LitroURLPattern internally
    expect((g.URLPattern as { name: string }).name).toBe('LitroURLPattern');
  });

  it('matches static paths exactly', () => {
    const p = new URLPattern({ pathname: '/' });
    expect(p.exec({ pathname: '/' })).not.toBeNull();
    expect(p.exec({ pathname: '/other' })).toBeNull();
  });

  it('matches multi-segment static paths', () => {
    const p = new URLPattern({ pathname: '/blog/post' });
    expect(p.exec({ pathname: '/blog/post' })).not.toBeNull();
    expect(p.exec({ pathname: '/blog' })).toBeNull();
  });

  it('extracts named parameters', () => {
    const p = new URLPattern({ pathname: '/blog/:slug' });
    const result = p.exec({ pathname: '/blog/hello-world' });
    expect(result).not.toBeNull();
    expect(result!.pathname.groups.slug).toBe('hello-world');
  });

  it('named params do not match across slashes', () => {
    const p = new URLPattern({ pathname: '/blog/:slug' });
    expect(p.exec({ pathname: '/blog/a/b' })).toBeNull();
  });

  it('extracts multiple named parameters', () => {
    const p = new URLPattern({ pathname: '/docs/:section/:page' });
    const result = p.exec({ pathname: '/docs/guide/intro' });
    expect(result).not.toBeNull();
    expect(result!.pathname.groups.section).toBe('guide');
    expect(result!.pathname.groups.page).toBe('intro');
  });

  it('handles optional parameters', () => {
    const p = new URLPattern({ pathname: '/docs/:section?' });
    expect(p.exec({ pathname: '/docs/' })).not.toBeNull();
    expect(p.exec({ pathname: '/docs/guide' })).not.toBeNull();
  });

  it('handles catch-all patterns', () => {
    const p = new URLPattern({ pathname: '/:all*' });
    const result = p.exec({ pathname: '/some/deep/path' });
    expect(result).not.toBeNull();
    expect(result!.pathname.groups.all).toBe('some/deep/path');
  });

  it('handles prefixed catch-all patterns', () => {
    const p = new URLPattern({ pathname: '/files/:rest*' });
    const result = p.exec({ pathname: '/files/docs/readme.md' });
    expect(result).not.toBeNull();
    expect(result!.pathname.groups.rest).toBe('docs/readme.md');
  });

  it('catch-all matches root path', () => {
    const p = new URLPattern({ pathname: '/:all*' });
    const result = p.exec({ pathname: '/' });
    expect(result).not.toBeNull();
  });
});


// ---------------------------------------------------------------------------
// Trailing slash — issue 203
//
// `/docs/getting-started/` and `/docs/getting-started` are the same page. A
// static host serving an SSG build answers both (autoSubfolderIndex writes
// `docs/getting-started/index.html`), so the client router has to agree or the
// page loads, hydrates nothing, and the `:not(:defined)` rule hides it.
// ---------------------------------------------------------------------------

describe('normalizePathname', () => {
  it('leaves a canonical path unchanged', () => {
    expect(normalizePathname('/')).toBe('/');
    expect(normalizePathname('/about')).toBe('/about');
    expect(normalizePathname('/docs/getting-started')).toBe('/docs/getting-started');
  });

  it('strips one trailing slash', () => {
    expect(normalizePathname('/about/')).toBe('/about');
    expect(normalizePathname('/docs/getting-started/')).toBe('/docs/getting-started');
  });

  it('never strips the root path', () => {
    expect(normalizePathname('/')).toBe('/');
  });

  it('strips only the last slash of a repeated run', () => {
    // '//' is a distinct path, not the root — only the final slash comes off.
    expect(normalizePathname('/docs//')).toBe('/docs/');
  });

  it('is a no-op on the empty string', () => {
    expect(normalizePathname('')).toBe('');
  });
});

describe('LitroRouter — trailing slash', () => {
  let outlet: HTMLDivElement;
  let router: InstanceType<typeof LitroRouter>;

  beforeEach(() => {
    outlet = document.createElement('div');
    document.body.appendChild(outlet);
    router = new LitroRouter(outlet);
  });

  afterEach(() => {
    outlet.remove();
  });

  it('mounts a static route requested with a trailing slash', async () => {
    history.replaceState(null, '', '/about/');
    if (!customElements.get('rr-ts-about')) {
      customElements.define('rr-ts-about', class extends HTMLElement {});
    }
    router.setRoutes([{ path: '/about', component: 'rr-ts-about' }]);
    await new Promise(r => setTimeout(r, 50));
    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-ts-about');
  });

  it('mounts a dynamic route requested with a trailing slash, with the same params', async () => {
    history.replaceState(null, '', '/docs/getting-started/');
    let receivedParams: Record<string, string | undefined> | undefined;
    customElements.define('rr-ts-docs', class extends HTMLElement {
      onBeforeEnter(loc: { params: Record<string, string | undefined> }) {
        receivedParams = loc.params;
      }
    });
    router.setRoutes([{ path: '/docs/:slug', component: 'rr-ts-docs' }]);
    await new Promise(r => setTimeout(r, 50));
    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-ts-docs');
    expect(receivedParams?.slug).toBe('getting-started');
  });

  it('reports the canonical pathname to onBeforeEnter', async () => {
    history.replaceState(null, '', '/guide/');
    let seen: string | undefined;
    customElements.define('rr-ts-guide', class extends HTMLElement {
      onBeforeEnter(loc: { pathname: string }) {
        seen = loc.pathname;
      }
    });
    router.setRoutes([{ path: '/guide', component: 'rr-ts-guide' }]);
    await new Promise(r => setTimeout(r, 50));
    expect(seen).toBe('/guide');
  });

  it('still mounts the root route at /', async () => {
    history.replaceState(null, '', '/');
    if (!customElements.get('rr-ts-root')) {
      customElements.define('rr-ts-root', class extends HTMLElement {});
    }
    router.setRoutes([{ path: '/', component: 'rr-ts-root' }]);
    await new Promise(r => setTimeout(r, 50));
    expect(outlet.firstElementChild?.tagName.toLowerCase()).toBe('rr-ts-root');
  });
});

// ---------------------------------------------------------------------------
// The server-rendered page on a first load (issue 336)
// ---------------------------------------------------------------------------

describe('LitroRouter — keepServerPage', () => {
  let outlet: HTMLElement;
  let count = 0;

  interface Hooks {
    updateComplete?: Promise<boolean>;
    requestUpdate?: () => void;
    onBeforeEnter?: (loc: { params: Record<string, string | undefined> }) => Promise<void> | void;
  }

  /** Puts a server page with an input in the outlet, and returns its tag. */
  function serverPage(tag = `keep-${++count}`): { tag: string; page: HTMLElement; input: HTMLInputElement } {
    outlet.innerHTML = `\n<${tag}><h1>Server title</h1><input></${tag}>\n`;
    const page = outlet.firstElementChild as HTMLElement;
    return { tag, page, input: page.querySelector('input')! };
  }
  const define = (tag: string, hooks: Hooks = {}, statics: object = { keepServerPage: true }): (() => void) => () => {
    if (customElements.get(tag)) return;
    const c = class extends HTMLElement {};
    Object.defineProperties(c.prototype, Object.getOwnPropertyDescriptors(hooks));
    Object.defineProperties(c, Object.getOwnPropertyDescriptors(statics));
    customElements.define(tag, c);
  };
  const settled = (): Promise<void> =>
    vi.waitFor(() => {
      if (!outlet.hasAttribute('data-litro-settled')) throw new Error('not settled');
    });

  // A router listens for popstate for good, so an old one would answer the
  // navigations of a later test.
  let listeners: AbortController;
  beforeEach(() => {
    listeners = new AbortController();
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, fn: EventListener, options?: object) =>
      add(type, fn, { ...options, signal: listeners.signal })) as typeof window.addEventListener);
    history.replaceState(null, '', '/');
    scrollIntoViewTargets.length = 0;
    outlet = document.createElement('div');
    document.body.appendChild(outlet);
  });
  afterEach(() => {
    listeners.abort();
    vi.mocked(window.addEventListener).mockRestore();
    outlet.remove();
    document.querySelectorAll('#_litro_announce').forEach(e => e.remove());
  });

  it('keeps the element, its typed text and the focus, and announces nothing', async () => {
    const { tag, page, input } = serverPage();
    input.value = 'typed early';
    input.focus();
    const focusout = vi.fn();
    outlet.addEventListener('focusout', focusout);
    const children: number[] = [];
    const observer = new MutationObserver(() => children.push(outlet.childElementCount));
    observer.observe(outlet, { childList: true });

    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([{ path: '/', component: tag, action: define(tag) }]);
    await settled();
    await new Promise(r => setTimeout(r, 20));

    expect(outlet.firstElementChild).toBe(page);
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe('typed early');
    expect(document.activeElement).toBe(input);
    expect(focusout).not.toHaveBeenCalled();
    expect(document.getElementById('_litro_announce')!.textContent).toBe('');
    // Issue 237: there is never a second page next to the first.
    expect(children).toEqual([]);
    observer.disconnect();
  });

  it('is off by default', async () => {
    const { tag, page } = serverPage();
    new LitroRouter(outlet).setRoutes([{ path: '/', component: tag, action: define(tag) }]);
    await settled();
    expect(page.isConnected).toBe(false);
  });

  it('passes the route to onBeforeEnter, and settles only after it', async () => {
    history.replaceState(null, '', '/post/hello');
    const { tag, page } = serverPage();
    const seen: unknown[] = [];
    const hooks: Hooks = {
      async onBeforeEnter(loc) {
        await new Promise(r => setTimeout(r, 20));
        seen.push(this, loc.params.slug, outlet.hasAttribute('data-litro-settled'));
      },
    };
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      { path: '/post/:slug', component: tag, action: define(tag, hooks) },
    ]);
    await settled();
    expect(seen).toEqual([page, 'hello', false]);
  });

  it('swaps when the outlet holds another page, a bare tag, or nothing', async () => {
    for (const html of ['<other-page>404</other-page>', '<TAG></TAG>', '']) {
      const tag = `keep-${++count}`;
      outlet.removeAttribute('data-litro-settled');
      outlet.innerHTML = html.replaceAll('TAG', tag);
      const before = outlet.firstElementChild;
      new LitroRouter(outlet, { keepServerPage: true }).setRoutes([{ path: '/', component: tag, action: define(tag) }]);
      await settled();
      expect(outlet.children).toHaveLength(1);
      expect(outlet.firstElementChild!.localName).toBe(tag);
      expect(outlet.firstElementChild).not.toBe(before);
      expect(document.activeElement).toBe(outlet);
      (document.activeElement as HTMLElement).blur();
    }
  });

  it('renders again after the hook, which may set a plain field', async () => {
    const { tag, page } = serverPage();
    const calls: string[] = [];
    const hooks: Hooks = {
      onBeforeEnter: () => void calls.push('hook'),
      requestUpdate: () => void calls.push('update'),
    };
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      { path: '/', component: tag, action: define(tag, hooks, {}) },
    ]);
    await settled();
    expect(outlet.firstElementChild).toBe(page);
    expect(calls).toEqual(['hook', 'update']);
  });

  it('does not make a page render again when the class says it shows its own changes', async () => {
    const { tag, page } = serverPage();
    const requestUpdate = vi.fn();
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      { path: '/', component: tag, action: define(tag, { onBeforeEnter() {}, requestUpdate }) },
    ]);
    await settled();
    expect(outlet.firstElementChild).toBe(page);
    expect(requestUpdate).not.toHaveBeenCalled();
  });

  it('swaps for a page with a hook that cannot render again', async () => {
    const { tag, page } = serverPage();
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      { path: '/', component: tag, action: define(tag, { onBeforeEnter() {} }, {}) },
    ]);
    await settled();
    expect(page.isConnected).toBe(false);
  });

  it('swaps for a page class that opts out', async () => {
    const { tag, page } = serverPage();
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      { path: '/', component: tag, action: define(tag, {}, { keepServerPage: false }) },
    ]);
    await settled();
    expect(page.isConnected).toBe(false);
  });

  it('renders the page again when it, or an element inside it, cannot hydrate', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = (): Hooks => {
      const failure = Promise.reject(new Error('mismatch'));
      failure.catch(() => {});
      return { updateComplete: failure };
    };
    for (const where of ['page', 'child']) {
      warn.mockClear();
      outlet.removeAttribute('data-litro-settled');
      const { tag, page } = serverPage();
      const child = `keep-child-${count}`;
      // The child sits in a shadow root, as a nested component does.
      page.attachShadow({ mode: 'open' }).innerHTML = `<section><${child}></${child}></section>`;
      const entered: Element[] = [];
      const action = (): void => {
        define(child, where === 'child' ? broken() : {})();
        define(tag, {
          ...(where === 'page' ? broken() : {}),
          onBeforeEnter() {
            entered.push(this as unknown as Element);
          },
        })();
      };
      const router = new LitroRouter(outlet, { keepServerPage: true });
      if (where === 'page') {
        // The replacement renders: only the server's markup did not match.
        const create = document.createElement.bind(document);
        vi.spyOn(document, 'createElement').mockImplementation(((name: string) => {
          const el = create(name);
          if (name === tag) Object.defineProperty(el, 'updateComplete', { value: Promise.resolve(true) });
          return el;
        }) as typeof document.createElement);
      }
      router.setRoutes([{ path: '/', component: tag, action }]);
      await settled();
      vi.mocked(document.createElement).mockRestore?.();

      expect(page.isConnected).toBe(false);
      expect(outlet.firstElementChild!.localName).toBe(tag);
      // The page data is still there for the replacement to read.
      expect(entered).toEqual([outlet.firstElementChild]);
      expect(warn.mock.calls[0]![0]).toContain(`<${where === 'page' ? tag : child}> could not take over`);
    }
    warn.mockRestore();
  });

  it('does not wait for a nested element that never finishes', async () => {
    const { tag, page } = serverPage();
    const child = `keep-slow-${count}`;
    page.appendChild(document.createElement(child));
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      {
        path: '/',
        component: tag,
        action: () => {
          define(child, { updateComplete: new Promise<boolean>(() => {}) })();
          define(tag)();
        },
      },
    ]);
    await settled();
    expect(outlet.firstElementChild).toBe(page);
  });

  it('lets a navigation that starts before it settles win', async () => {
    const { tag, page } = serverPage();
    const next = `keep-next-${count}`;
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      { path: '/', component: tag, action: define(tag, { onBeforeEnter: () => gate }) },
      { path: '/next', component: next, action: define(next) },
    ]);
    await new Promise(r => setTimeout(r, 10));
    LitroRouter.go('/next');
    await settled();
    release();
    await new Promise(r => setTimeout(r, 20));
    expect(page.isConnected).toBe(false);
    expect(outlet.children).toHaveLength(1);
    expect(outlet.firstElementChild!.localName).toBe(next);
  });

  it('swaps, focuses and announces on the next navigation, and does not keep that page', async () => {
    const { tag, page } = serverPage();
    const next = `keep-later-${count}`;
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      { path: '/', component: tag, action: define(tag) },
      { path: '/next', component: next, action: define(next) },
    ]);
    await settled();
    LitroRouter.go('/next');
    await vi.waitFor(() => expect(outlet.firstElementChild!.localName).toBe(next));
    await vi.waitFor(() => expect(document.activeElement).toBe(outlet));
    LitroRouter.go('/');
    await vi.waitFor(() => expect(outlet.firstElementChild!.localName).toBe(tag));
    expect(outlet.firstElementChild).not.toBe(page);
  });

  it('asks the page only before its hook runs whether to render it again', async () => {
    const { tag, page } = serverPage();
    let hasData = true;
    const hooks: Hooks = { onBeforeEnter: () => void (hasData = false), requestUpdate: vi.fn() };
    const statics = {
      get keepServerPage() {
        return hasData;
      },
    };
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      { path: '/', component: tag, action: define(tag, hooks, statics) },
    ]);
    await settled();
    expect(outlet.firstElementChild).toBe(page);
    expect(hasData).toBe(false);
    expect(hooks.requestUpdate).not.toHaveBeenCalled();
  });

  it('settles only after the frame in which FAST writes its changes', async () => {
    const { tag, page } = serverPage();
    let atFrame: boolean | undefined;
    const hooks: Hooks = {
      onBeforeEnter: () => void requestAnimationFrame(() => (atFrame = outlet.hasAttribute('data-litro-settled'))),
    };
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([{ path: '/', component: tag, action: define(tag, hooks) }]);
    await settled();
    expect(outlet.firstElementChild).toBe(page);
    expect(atFrame).toBe(false);
  });

  it('is live even when the page\'s own hook throws', async () => {
    const { tag, page } = serverPage();
    const errors: unknown[] = [];
    const onError = (e: unknown): void => void errors.push(e);
    process.on('unhandledRejection', onError);
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([
      { path: '/', component: tag, action: define(tag, { onBeforeEnter: () => Promise.reject(new Error('mine')) }) },
    ]);
    await settled();
    await new Promise(r => setTimeout(r, 10));
    process.off('unhandledRejection', onError);
    expect(outlet.firstElementChild).toBe(page);
    expect(String(errors[0])).toContain('mine');
  });

  it('scrolls to a hash target inside a shadow root', async () => {
    history.replaceState(null, '', '/#deep');
    const { tag, page } = serverPage();
    page.attachShadow({ mode: 'open' }).innerHTML = '<h2 id="deep">Deep</h2>';
    new LitroRouter(outlet, { keepServerPage: true }).setRoutes([{ path: '/', component: tag, action: define(tag) }]);
    await settled();
    await new Promise(r => setTimeout(r, 0));
    expect(scrollIntoViewTargets.map(e => e.id)).toEqual(['deep']);
  });
});

// ---------------------------------------------------------------------------
// Document title (issue 361)
// ---------------------------------------------------------------------------

describe('LitroRouter — document title', () => {
  let outlet: HTMLElement;
  let count = 0;
  let listeners: AbortController;

  /** Defines a page element and returns its tag. */
  function page(hooks: object = {}): string {
    const tag = `title-page-${++count}`;
    const c = class extends HTMLElement {};
    Object.defineProperties(c.prototype, Object.getOwnPropertyDescriptors(hooks));
    customElements.define(tag, c);
    return tag;
  }
  const shows = (tag: string): Promise<void> =>
    vi.waitFor(() => {
      const el = outlet.querySelector(tag);
      if (!el || el.hasAttribute('hidden')) throw new Error(`${tag} is not on screen`);
    });
  /** Starts on `/`, a page with no title, whose HTML said "First page". */
  async function start(routes: Array<{ path: string; component: string; title?: string }>, options = {}): Promise<void> {
    const home = page();
    new LitroRouter(outlet, options).setRoutes([{ path: '/', component: home }, ...routes]);
    await shows(home);
  }

  beforeEach(() => {
    listeners = new AbortController();
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, fn: EventListener, options?: object) =>
      add(type, fn, { ...options, signal: listeners.signal })) as typeof window.addEventListener);
    history.replaceState(null, '', '/');
    document.title = 'First page';
    outlet = document.createElement('div');
    document.body.appendChild(outlet);
  });
  afterEach(() => {
    listeners.abort();
    vi.mocked(window.addEventListener).mockRestore();
    outlet.remove();
    document.querySelectorAll('#_litro_announce').forEach(e => e.remove());
  });

  it('keeps the title of the HTML on the first load', async () => {
    history.replaceState(null, '', '/about');
    const about = page();
    new LitroRouter(outlet, { defaultTitle: 'Litro' }).setRoutes([{ path: '/about', component: about, title: 'Route' }]);
    await shows(about);
    expect(document.title).toBe('First page');
  });

  it('uses the title of the route, and announces it for a page with no heading', async () => {
    const about = page();
    await start([{ path: '/about', component: about, title: 'About' }]);
    LitroRouter.go('/about');
    await shows(about);
    expect(document.title).toBe('About');
    await vi.waitFor(() => expect(document.getElementById('_litro_announce')!.textContent).toBe('About'));
  });

  it('prefers the seoTitle that the page fetched', async () => {
    const post = page({
      async onBeforeEnter(this: { serverData?: unknown }) {
        this.serverData = { seoTitle: 'A post' };
      },
    });
    await start([{ path: '/post', component: post, title: 'Blog' }]);
    LitroRouter.go('/post');
    await shows(post);
    expect(document.title).toBe('A post');
  });

  it.each([null, 'text', [], { seoTitle: 7 }])('uses the title of the route when the data is %j', async (data) => {
    const post = page({
      onBeforeEnter(this: { serverData?: unknown }) {
        this.serverData = data;
      },
    });
    await start([{ path: '/post', component: post, title: 'Blog' }]);
    LitroRouter.go('/post');
    await shows(post);
    expect(document.title).toBe('Blog');
  });

  it('gives a page with no title the default one', async () => {
    const plain = page();
    await start([{ path: '/plain', component: plain }], { defaultTitle: 'Litro' });
    LitroRouter.go('/plain');
    await shows(plain);
    expect(document.title).toBe('Litro');
  });

  it('leaves the title alone when neither the page nor the outlet has one', async () => {
    const plain = page();
    await start([{ path: '/plain', component: plain }]);
    LitroRouter.go('/plain');
    await shows(plain);
    expect(document.title).toBe('First page');
  });

  it.each(['onBeforeEnter', 'connectedCallback'])('does not replace a title that the page sets in %s', async (hook) => {
    const own = page({
      [hook]() {
        document.title = 'Set by the page';
      },
    });
    await start([{ path: '/own', component: own, title: 'Route' }], { defaultTitle: 'Litro' });
    LitroRouter.go('/own');
    await shows(own);
    expect(document.title).toBe('Set by the page');
  });

  it('decodes character references as a <title> element does, and nothing else', async () => {
    const about = page();
    await start([{ path: '/about', component: about, title: 'Q &amp; A <b>&lt;1&gt;</b>' }]);
    LitroRouter.go('/about');
    await shows(about);
    expect(document.title).toBe('Q & A <b><1></b>');
  });

  it('follows back and forward', async () => {
    const about = page();
    const blog = page();
    await start([
      { path: '/about', component: about, title: 'About' },
      { path: '/blog', component: blog, title: 'Blog' },
    ]);
    LitroRouter.go('/about');
    await shows(about);
    LitroRouter.go('/blog');
    await shows(blog);
    history.back();
    await shows(about);
    expect(document.title).toBe('About');
    history.forward();
    await shows(blog);
    expect(document.title).toBe('Blog');
  });

  it('ignores a page that a newer navigation has overtaken', async () => {
    let release!: () => void;
    const slow = page({ onBeforeEnter: () => new Promise<void>(resolve => (release = resolve)) });
    const fast = page();
    await start([
      { path: '/slow', component: slow, title: 'Slow' },
      { path: '/fast', component: fast, title: 'Fast' },
    ]);
    LitroRouter.go('/slow');
    await vi.waitFor(() => expect(release).toBeDefined());
    LitroRouter.go('/fast');
    await shows(fast);
    release();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(document.title).toBe('Fast');
  });
});

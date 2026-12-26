/**
 * LitroRouter — Litro's built-in client-side router.
 *
 * Replaces the @vaadin/router dependency Litro used previously. Built on the
 * native URLPattern API
 * (Baseline Newly Available Sep 2025; polyfill available for older browsers).
 *
 * Client-only — never import this module server-side. It accesses
 * `window`, `history`, `document`, and `location` at runtime.
 *
 * Design decisions:
 *
 * 1. URLPattern for matching — web-platform primitive, zero bundle overhead
 *    in modern browsers. The only format conversion needed is the catch-all
 *    modifier: Litro paths use `:param(.*)*` (h3/path-to-regexp convention),
 *    which URLPattern spells as `:param*`.
 *
 * 2. Same external API shape as @vaadin/router — setRoutes(), static go(),
 *    and onBeforeEnter() on page elements — so LitroOutlet and LitroPage
 *    need only minimal changes.
 *
 * 3. onBeforeEnter(location) is called on the newly created element BEFORE
 *    it is appended to the outlet, matching the vaadin-router lifecycle that
 *    LitroPage depends on for server-data hydration.
 */

// ---------------------------------------------------------------------------
// URLPattern types and fallback
//
// URLPattern (https://developer.mozilla.org/en-US/docs/Web/API/URLPattern) is
// Baseline Newly Available (Sep 2025) but missing in Safari < 18.2 / iOS < 18.2.
// When the native API is absent we install a minimal fallback that covers the
// three pattern shapes Litro generates:
//   /                  — static paths
//   /blog/:slug        — named parameters
//   /docs/:section?    — optional parameters
//   /:all*             — catch-all (produced by h3ToURLPattern)
//
// The fallback is intentionally NOT a full spec-compliant polyfill — it only
// handles pathname matching with the subset of syntax above.
// ---------------------------------------------------------------------------

interface URLPatternInit {
  pathname?: string;
}

interface URLPatternComponentResult {
  groups: Record<string, string | undefined>;
}

interface URLPatternResult {
  pathname: URLPatternComponentResult;
}

declare class URLPattern {
  constructor(init?: URLPatternInit);
  exec(input?: URLPatternInit): URLPatternResult | null;
}

/**
 * Minimal URLPattern fallback for browsers that lack the native API
 * (Safari < 18.2, iOS < 18.2). Installed on globalThis only when the native
 * constructor is absent — zero overhead on modern browsers.
 */
if (typeof (globalThis as Record<string, unknown>).URLPattern === 'undefined') {
  class LitroURLPattern {
    private _re: RegExp;
    private _names: string[] = [];

    constructor(init: URLPatternInit = {}) {
      const pattern = init.pathname ?? '*';
      const names: string[] = [];
      const src = pattern
        // catch-all :name*  →  captures the rest of the path
        .replace(/:([^/?*]+)\*/g, (_, n: string) => { names.push(n); return '(.*)'; })
        // optional :param?
        .replace(/:([^/?*]+)\?/g, (_, n: string) => { names.push(n); return '([^/]*)'; })
        // required :param
        .replace(/:([^/?*]+)/g, (_, n: string) => { names.push(n); return '([^/]+)'; });
      this._names = names;
      this._re = new RegExp('^' + src + '$');
    }

    exec(input: URLPatternInit = {}): URLPatternResult | null {
      const match = this._re.exec(input.pathname ?? '');
      if (!match) return null;
      const groups: Record<string, string | undefined> = {};
      this._names.forEach((n, i) => {
        groups[n] = match[i + 1] || undefined;
      });
      return { pathname: { groups } };
    }
  }

  (globalThis as Record<string, unknown>).URLPattern = LitroURLPattern;
}

// ---------------------------------------------------------------------------

// Path canonicalization lives in its own dependency-free module so a server
// bundle can import it (`@beatzball/litro-router/path`) without evaluating
// this client-only file. Re-exported here as part of the public API.
export { normalizePathname } from './path.js';
import { normalizePathname } from './path.js';

/** Route definition consumed by LitroOutlet and the generated routes file. */
export interface Route {
  /** Path pattern in h3/Litro format (e.g. '/', '/blog/:slug', '/:all(.*)*'). */
  path: string;
  /** Custom element tag name to render for this route. */
  component?: string;
  /** Optional async callback run before the component is mounted (e.g. dynamic import). */
  action?: () => Promise<void> | void;
  /**
   * Document title for this route, as it would stand in the HTML: character
   * references such as `&amp;` are decoded. Set on every navigation but the
   * first load. A `seoTitle` string in the page element's `serverData` wins,
   * and so does a title that the page sets itself.
   */
  title?: string;
}

/**
 * Route location object passed to page element lifecycle hooks.
 * Replaces @vaadin/router's RouterLocation.
 */
export interface LitroLocation {
  /** Current pathname (e.g. '/blog/hello-world'). */
  pathname: string;
  /** Named URL parameters extracted by URLPattern (e.g. { slug: 'hello-world' }). */
  params: Record<string, string | undefined>;
  /** Query string including '?' (e.g. '?page=2'), or '' if none. */
  search: string;
  /** Hash fragment including '#' (e.g. '#section'), or '' if none. */
  hash: string;
}

/**
 * Why a resolve is running. It decides what happens to the scroll position,
 * and the three cases want three different things:
 *
 * - `load`     the first resolve after a document load. The browser has
 *              already put the page where it belongs: restored for a reload
 *              or a back/forward between documents, at the top for a brand
 *              new entry. The router leaves it there.
 * - `push`     a link click, via `LitroRouter.go()`. A new page starts at the
 *              top, or at the hash target.
 * - `traverse` a real popstate, from back or forward. The browser restores
 *              the position of the entry it moved to. The router leaves it
 *              there.
 *
 * Before this distinction existed the router scrolled to the top on every
 * resolve, including the first one after a reload, which wiped the position
 * the browser had just restored (issue 196).
 */
type NavigationKind = 'load' | 'push' | 'traverse';

/**
 * Set by `LitroRouter.go()` for as long as it takes its synthetic popstate
 * event to reach the listener in `setRoutes()`. `go()` dispatches the same
 * event the browser fires for back and forward, so the listener cannot tell a
 * link click from a history move on its own. `dispatchEvent` is synchronous,
 * so the flag is set and read inside one task and cannot leak into a later,
 * genuine popstate.
 */
let pushPending = false;

/**
 * True when the browser restores a scroll position for this document load —
 * a reload, or a back/forward that left and re-entered the document.
 *
 * On such a load the router leaves the scroll position alone even when the URL
 * carries a hash: the restored position is where the reader was, and the hash
 * is only where they first entered the page. On a fresh load there is nothing
 * to restore, so the hash wins.
 *
 * Reading the navigation type instead of the current `scrollY` avoids a race:
 * a page with `scroll-behavior: smooth` animates the restore over several
 * frames, so the page can still be at the top when this runs.
 */
function isRestoredLoad(): boolean {
  try {
    if (history.scrollRestoration === 'manual') return false;
    const entries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    const type = entries[0]?.type;
    return type === 'reload' || type === 'back_forward';
  } catch {
    return false;
  }
}

interface InternalRoute {
  pattern: URLPattern;
  component: string;
  action: () => Promise<void> | void;
  title?: string;
}

/** A page element, with the optional hooks the router calls. */
type PageElement = HTMLElement & {
  onBeforeEnter?: (loc: LitroLocation) => Promise<void> | void;
  updateComplete?: Promise<boolean>;
  requestUpdate?: () => void;
  serverData?: unknown;
};

export interface LitroRouterOptions {
  /**
   * Keep the page that the server rendered into the outlet, on the first load
   * only, when it is the page for the current route.
   *
   * Off by default, because the router cannot tell whether an element can
   * take over its own server-rendered markup. An outlet that knows its
   * elements can turns it on, as the three `<litro-outlet>` elements do. A
   * page class decides for itself with `static keepServerPage`. `true` also
   * says that whatever its `onBeforeEnter()` changes shows by itself. Without
   * it, the router calls `requestUpdate()` after that hook, and a page that
   * has the hook but no `requestUpdate()` is not kept: it has rendered
   * already, and the router could not show what the hook changed.
   *
   * When it is off, or the server page cannot be kept, the first load works
   * like a navigation: a new element is rendered and swapped in.
   */
  keepServerPage?: boolean;
  /**
   * Document title for a route that has none. Without it, the title of the
   * page before stays.
   */
  defaultTitle?: string;
}

/** The text a browser shows for `<title>${html}</title>`. */
function titleText(html: string): string {
  if (!html.includes('&')) return html;
  // Inside a title element the parser knows text and character references
  // only, so no markup in the string can become an element.
  const el = document.createElement('title');
  el.innerHTML = html;
  return el.textContent ?? '';
}

export class LitroRouter {
  private routes: InternalRoute[] = [];
  private outlet: HTMLElement;
  private _defaultTitle: string | undefined;
  /**
   * The element the server rendered into the outlet, until the first page is
   * settled. Read before any page module is loaded: afterwards an element
   * that renders itself looks the same as one the server rendered.
   */
  private _serverPage: PageElement | null = null;
  /**
   * Monotonically increasing counter. Incremented at the start of every
   * `_resolve()` call. Each invocation captures its own token and checks it
   * after every `await`; if the counter has moved on, a newer navigation
   * superseded this one and we bail out without touching the DOM.
   */
  private _resolveToken = 0;
  /** Last pathname+search rendered by `_resolve()`. Used to skip re-renders on hash-only navigations. */
  private _lastPathAndSearch = '';
  /** Screen-reader live region for announcing page changes after SPA navigation. */
  private _announceEl: HTMLElement | null = null;
  /**
   * Scroll offset of each page the reader has visited, by pathname+search.
   *
   * A same-document back or forward move cannot rely on the browser alone. The
   * browser restores the offset while the page the reader is leaving is still
   * on screen, so a move back to a longer page is clamped to the shorter
   * page's height — measured on the server-rendered docs site as a return to
   * 866 instead of 1100 (issue 196). The router re-applies the saved offset
   * once the new page has rendered and the document is its full height again.
   */
  private _scrollMemory = new Map<string, number>();
  /**
   * True from the moment a navigation starts until its resolve has finished.
   * While it is set, `_rememberScroll()` ignores scroll events: the ones that
   * arrive in that window belong to the browser's own restore, or to the
   * router's scroll to the top, not to the reader.
   */
  private _navigating = false;
  /** Guards against a second scroll listener when setRoutes() runs twice. */
  private _scrollListenerAdded = false;

  constructor(outlet: HTMLElement, options: LitroRouterOptions = {}) {
    this.outlet = outlet;
    this._defaultTitle = options.defaultTitle;
    const first = outlet.firstElementChild as PageElement | null;
    if (options.keepServerPage && first && (first.shadowRoot || first.childNodes.length > 0)) {
      this._serverPage = first;
    }
  }

  setRoutes(routes: Route[]): void {
    this.routes = routes
      .filter((r): r is Route & { component: string } => !!r.component)
      .map(r => ({
        pattern: new URLPattern({ pathname: h3ToURLPattern(r.path) }),
        component: r.component,
        action: r.action ?? (() => {}),
        title: r.title,
      }));

    // Make the outlet programmatically focusable for post-navigation focus management.
    if (!this.outlet.hasAttribute('tabindex')) {
      this.outlet.setAttribute('tabindex', '-1');
      this.outlet.style.outline = 'none';
    }

    // Create a persistent live region for screen reader route announcements.
    if (!this._announceEl) {
      this._announceEl = document.createElement('div');
      this._announceEl.id = '_litro_announce';
      this._announceEl.setAttribute('role', 'status');
      this._announceEl.setAttribute('aria-live', 'polite');
      this._announceEl.setAttribute('aria-atomic', 'true');
      this._announceEl.className = 'sr-only';
      this._announceEl.style.cssText =
        'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0';
      document.body.appendChild(this._announceEl);
    }

    // Record where the reader is, so a later back or forward can bring them
    // back to it. setRoutes() can run more than once (LitroOutlet forwards
    // routes that arrive late), so only the first call adds the listener.
    if (!this._scrollListenerAdded) {
      this._scrollListenerAdded = true;
      window.addEventListener('scroll', () => this._rememberScroll(), { passive: true });
    }

    // Fragment navigations (clicking <a href="#section">) fire popstate per the
    // HTML spec. Guard against re-rendering the same page when only the hash changes.
    // Compare pathname+search so query string changes (e.g. /search?q=a → /search?q=b)
    // still trigger a re-render.
    window.addEventListener('popstate', () => {
      // `go()` clears the flag itself, once dispatchEvent has returned. A
      // listener must not clear it: several routers, or several listeners on
      // one router, read the same event in turn and each one needs the answer.
      const kind: NavigationKind = pushPending ? 'push' : 'traverse';
      if (normalizePathname(location.pathname) + location.search === this._lastPathAndSearch) {
        // Same page, hash only. Native fragment scrolling cannot reach a
        // heading inside a shadow root, so a link click is scrolled here.
        // A back or forward move is left to the browser, which restores the
        // position saved for that entry — closer to where the reader was than
        // the hash target is.
        if (kind === 'push' && location.hash) this._scrollToHash(location.hash);
        return;
      }
      this._navigating = true;
      void this._resolve(kind);
    });
    void this._resolve('load');
  }

  /**
   * Programmatic navigation. Pushes a new history entry and triggers routing.
   * Equivalent to @vaadin/router's Router.go().
   */
  static go(path: string): void {
    history.pushState(null, '', path);
    // Mark the event as a link click, so the listener scrolls to the top of
    // the new page instead of treating it as a back/forward move.
    pushPending = true;
    try {
      window.dispatchEvent(new PopStateEvent('popstate'));
    } finally {
      pushPending = false;
    }
  }

  private async _resolve(kind: NavigationKind = 'load'): Promise<void> {
    const token = ++this._resolveToken;
    // Match on the canonical path so '/docs/a/' resolves the same route as
    // '/docs/a' (issue 203). The address bar is left alone — a static host
    // already serves both, so rewriting it would make the same app behave
    // differently under SSG and SSR. `pathname` is what reaches
    // onBeforeEnter, so a page sees one stable value either way.
    const pathname = normalizePathname(location.pathname);
    this._lastPathAndSearch = pathname + location.search;

    try {
      await this._render(token, pathname, kind);
    } finally {
      // Let `_rememberScroll()` record the reader's scrolling again — unless a
      // newer navigation has started, which owns the flag now.
      if (token === this._resolveToken) this._navigating = false;
    }
  }

  /**
   * Matches `pathname`, mounts the page element, and settles the scroll
   * position. Split out of `_resolve()` so every exit runs through its
   * `finally` clause.
   */
  private async _render(token: number, pathname: string, kind: NavigationKind): Promise<void> {
    const titleBefore = document.title;
    for (const route of this.routes) {
      const match = route.pattern.exec({ pathname });
      if (!match) continue;

      const params = match.pathname.groups as Record<string, string | undefined>;

      // Run the action first (typically: dynamically import the page module so
      // customElements.define() runs before createElement is called).
      await route.action();

      // A newer navigation superseded this one — bail out without touching DOM.
      if (token !== this._resolveToken) return;

      const loc: LitroLocation = {
        pathname,
        params,
        search: location.search,
        hash: location.hash,
      };

      const serverPage = this._serverPage;
      if (kind === 'load' && serverPage && this._canKeep(serverPage, route.component)) {
        if (await this._keep(serverPage, loc, token)) return;
        if (token !== this._resolveToken) return;
      }

      // Create the element, call lifecycle hook, then mount.
      const el = document.createElement(route.component) as PageElement;

      if (typeof el.onBeforeEnter === 'function') {
        await el.onBeforeEnter(loc);
      }

      // Check again after the onBeforeEnter async hook.
      if (token !== this._resolveToken) return;

      // Before the element is connected, so a page that sets its own title
      // while it renders wins. One that did so in its hook wins as well.
      if (kind !== 'load' && document.title === titleBefore) this._setTitle(el, route);

      // Pre-render the new element before it's visible.
      //
      // Lit renders asynchronously (microtasks). If we clear the outlet and
      // append the new element in one step, the browser can paint the element
      // in several intermediate states (empty shell → page renders → nested
      // components like starlight-sidebar render), producing a layout shift.
      //
      // Fix: append the new element hidden *alongside* the existing content
      // so the old content stays visible while the new element renders. Once
      // the page component's first update completes and a rAF confirms that
      // nested Lit components have also flushed their microtask renders, swap
      // atomically: remove old children, reveal new element.
      el.setAttribute('hidden', '');
      this.outlet.appendChild(el);

      await (el.updateComplete ?? Promise.resolve(true));

      // One animation frame — microtasks (including nested Lit component
      // renders triggered by the page's first render) all complete before
      // the next rAF callback fires, ensuring a fully-rendered swap.
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

      // Bail if a newer navigation superseded this one while we were waiting.
      if (token !== this._resolveToken) {
        el.remove();
        return;
      }

      // Atomic swap: remove previous content, reveal the pre-rendered element.
      let child = this.outlet.firstChild;
      while (child && child !== el) {
        const next = child.nextSibling;
        this.outlet.removeChild(child);
        child = next;
      }
      el.removeAttribute('hidden');
      this._markSettled();

      // Focus the outlet so keyboard users start at the top of the new page.
      this.outlet.focus({ preventScroll: true });

      // Announce the new page to screen readers via the persistent live region.
      if (this._announceEl) {
        this._announceEl.textContent = '';
        // Use a microtask so the empty→filled transition triggers the live region.
        Promise.resolve().then(() => {
          if (this._announceEl) {
            // Try to find an h1 inside the new page element (may be in shadow DOM).
            const heading = el.querySelector('h1')
              ?? el.shadowRoot?.querySelector('h1');
            this._announceEl.textContent = heading?.textContent?.trim() || document.title;
          }
        });
      }

      // Scroll position. See NavigationKind: only a link click moves the page
      // by itself. A document load and a back/forward move belong to the
      // browser, which has already restored the reader's position.
      //
      // Heading elements injected via unsafeHTML live inside shadow roots, so
      // native fragment scrolling can't reach them — we traverse the shadow
      // tree for the hash target ourselves.
      const hash = location.hash;
      if (kind === 'push') {
        if (hash) this._scrollToHash(hash);
        else window.scrollTo(0, 0);
      } else if (kind === 'load' && hash && !isRestoredLoad()) {
        this._scrollToHash(hash);
      } else if (kind === 'traverse') {
        this._restoreScroll(pathname + location.search);
      }
      return;
    }
  }

  /**
   * Gives the document the title that a full load of the page would give it.
   * The first load needs none of this: the server's HTML has the title.
   */
  private _setTitle(page: PageElement, route: InternalRoute): void {
    const { seoTitle } = (page.serverData ?? {}) as { seoTitle?: unknown };
    const title = typeof seoTitle === 'string' ? seoTitle : (route.title ?? this._defaultTitle);
    if (title !== undefined) document.title = titleText(title);
  }

  /**
   * Marks the outlet once the current page element is live: kept from the
   * server and hydrated, or swapped in. Until then the visible content of a
   * first load is the server's HTML, whose event handlers are not wired, so a
   * click can land on nothing. The attribute lives on the persistent outlet
   * (not the page element), so consumers — including e2e tests — can poll for
   * it without racing a one-shot event.
   */
  private _markSettled(): void {
    this._serverPage = null;
    this.outlet.setAttribute('data-litro-settled', '');
  }

  private _canKeep(page: PageElement, component: string): boolean {
    if (page.localName !== component || this.outlet.firstElementChild !== page) return false;
    const { keepServerPage } = page.constructor as { keepServerPage?: boolean };
    return keepServerPage ?? (!page.onBeforeEnter || !!page.requestUpdate);
  }

  /**
   * Makes the server-rendered page the live page. Returns false when it could
   * not hydrate; the caller then renders a new element, as for a navigation.
   *
   * The browser has just loaded this document and read it out, and the reader
   * may already be typing in it. So there is no focus move, no announcement
   * and no scroll, except to a hash target the browser cannot reach.
   */
  private async _keep(page: PageElement, loc: LitroLocation, token: number): Promise<boolean> {
    // Read before the page's hook runs: the answer may depend on data that the
    // hook takes away.
    const { keepServerPage } = page.constructor as { keepServerPage?: boolean };
    if (!(await this._hydrated(page))) return false;
    if (token !== this._resolveToken) return true;

    try {
      // Still called on a load: a page reads its route parameters here. It
      // may keep them in a plain field, which does not cause a render.
      if (page.onBeforeEnter) {
        await page.onBeforeEnter(loc);
        if (!keepServerPage) page.requestUpdate?.();
      }
      await page.updateComplete;
      // FAST has no `updateComplete`, and writes changed data in the next
      // frame. Until then a list on the page can be empty.
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    } finally {
      // An error in the page's own hook is reported by the caller's rejected
      // promise. The page is hydrated, so it is live either way.
      if (token === this._resolveToken) this._markSettled();
    }
    if (token === this._resolveToken && loc.hash && !isRestoredLoad()) this._scrollToHash(loc.hash);
    return true;
  }

  /**
   * Waits for the page and every element in it to hydrate, and reports
   * whether all of them did. Lit throws when the markup is not what the
   * element renders, and then `updateComplete` rejects. The element is left
   * without event handlers, so one failed element inside the page is reason
   * enough to render the page again.
   */
  private async _hydrated(page: PageElement): Promise<boolean> {
    const failed: Array<{ element: Element; error: unknown }> = [];
    const watch = (root: Element | ShadowRoot): void => {
      for (const element of root.querySelectorAll('*')) check(element);
    };
    const check = (element: Element): void => {
      const { updateComplete } = element as PageElement;
      if (typeof updateComplete?.then === 'function') {
        updateComplete.then(undefined, (error: unknown) => failed.push({ element, error }));
      }
      if (element.shadowRoot) watch(element.shadowRoot);
    };
    check(page);
    watch(page);

    await Promise.resolve(page.updateComplete).catch(() => {});
    // Hydration runs in microtasks, so all of it is done before the next
    // task. Waiting for each `updateComplete` instead could wait for good: a
    // component may hold its own back until an image has loaded.
    await new Promise<void>(resolve => setTimeout(resolve));

    if (failed.length === 0) return true;
    console.warn(
      `[litro] <${failed[0]!.element.localName}> could not take over its server-rendered markup, so ` +
        `<${page.localName}> is rendered again. The element renders something else in the browser than on ` +
        'the server.',
      failed[0]!.error,
    );
    return false;
  }

  /** Saves the reader's own scrolling against the page that is on screen. */
  private _rememberScroll(): void {
    if (this._navigating || !this._lastPathAndSearch) return;
    this._scrollMemory.set(this._lastPathAndSearch, window.scrollY);
  }

  /**
   * Puts the reader back where they were on this page, now that it has
   * rendered and the document is its full height again.
   *
   * `behavior: 'instant'` overrides a `scroll-behavior: smooth` stylesheet.
   * Restoring a position is not a move the reader asked for, so it should not
   * animate. Nothing happens when the page has no saved offset — the browser
   * has already put a first-time visit where it belongs.
   */
  private _restoreScroll(key: string): void {
    const saved = this._scrollMemory.get(key);
    if (saved === undefined) return;
    window.scrollTo({ top: saved, left: 0, behavior: 'instant' });
  }

  /**
   * Scrolls to the element matching `hash` (e.g. '#welcome') by walking
   * the shadow DOM tree. Required because heading `id` attributes rendered
   * via Lit templates end up inside shadow roots that native fragment
   * navigation and `document.getElementById()` cannot reach.
   */
  private _scrollToHash(hash: string): void {
    const id = hash.startsWith('#') ? hash.slice(1) : hash;
    if (!id) return;
    const target = this._findDeep(document, id);
    if (target) target.scrollIntoView();
  }

  private _findDeep(root: Document | ShadowRoot | Element, id: string): Element | null {
    const sel = `#${CSS.escape(id)}`;
    const direct = root.querySelector(sel);
    if (direct) return direct;
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        const found = this._findDeep(el.shadowRoot, id);
        if (found) return found;
      }
    }
    return null;
  }
}

/**
 * Converts Litro's h3/path-to-regexp catch-all syntax to URLPattern syntax.
 * Only the catch-all modifier differs: `:param(.*)*` → `:param*`
 * All other patterns (`:param`, `:param?`) are URLPattern-compatible as-is.
 */
export function h3ToURLPattern(path: string): string {
  return path.replace(/:([^/]+)\(\.\*\)\*/g, ':$1*');
}

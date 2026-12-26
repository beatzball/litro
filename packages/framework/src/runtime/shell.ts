/**
 * shell.ts — HTML document shell builder
 *
 * Produces the full HTML document wrapping an SSR'd page component. The shell
 * is split into two parts — `head` and `foot` — so the streamed SSR content
 * can be piped between them:
 *
 *   response.write(shell.head)       // DOCTYPE, <head>, <body>, opening wrapper
 *   // ... stream SSR output ...     // Component HTML (DSD or plain, per adapter)
 *   response.write(shell.foot)       // closing wrapper, </body>, </html>
 *
 * Script loading order in <head> is CRITICAL for hydration correctness:
 *
 *   1. DSD polyfill (synchronous classic script, inline by default) — only when the adapter
 *      sets `needsDSDPolyfill: true` (Shadow DOM frameworks like Lit/FAST).
 *      Must run as the parser encounters <template shadowrootmode> elements.
 *      Omitted for light DOM adapters (Elena).
 *
 *   2. app.js (type="module" in the foot) — the Vite-built client bundle.
 *      The framework adapter's client entry is the first import, setting up
 *      any hydration patches before components are evaluated.
 *
 * The default app script path `/_litro/app.js` maps to `dist/client/app.js`
 * via the `publicAssets` entry in nitro.config.ts. In dev mode, pass
 * `appScriptUrl: '/_litro/app.ts'` so Vite's middleware (base: '/_litro/')
 * can transform the module on the fly (no pre-built bundle required).
 */

import {
  DSD_POLYFILL,
  SKIP_LINK_SCRIPT,
  DEV_CONTENT_RELOAD_SCRIPT,
  DEV_REFRESH_SCRIPT,
  scriptTag,
} from './shell-scripts.js';
import { DATA_FAILED_ATTRIBUTE, DEFAULT_TITLE, HANDLER_TITLE_ATTRIBUTE } from './page-data.js';

/**
 * A single skip link rendered at the top of the document body, inside the
 * shell's `<nav aria-label="Skip links">` landmark.
 */
export interface SkipLink {
  /** Visible text shown when the link is focused (e.g. "Skip to content"). */
  label: string;
  /** Fragment href (e.g. "#_litro_main"). Must start with "#". */
  href: string;
}

/**
 * Default skip links included in every Litro shell. Contains a single
 * "Skip to content" link targeting the `<litro-outlet>` wrapper.
 *
 * Sites can extend this with spread syntax:
 *   skipLinks: [...DEFAULT_SKIP_LINKS, { label: 'Skip to navigation', href: '#_litro_nav' }]
 *
 * Or replace it entirely:
 *   skipLinks: [{ label: 'Skip to main', href: '#main' }]
 */
export const DEFAULT_SKIP_LINKS: SkipLink[] = [
  { label: 'Skip to content', href: '#_litro_main' },
];

export interface ShellOptions {
  /** Document <title> text. Defaults to 'Litro'. */
  title?: string;
  /**
   * Title that the app's page handler gives a page without one. The client
   * router uses it for such a page. Only needed when it is not 'Litro'.
   */
  handlerTitle?: string;
  /** Raw HTML to inject into <head> (e.g. <meta> tags from routeMeta). */
  head?: string;
  /** Additional attributes to place on the <body> element. */
  bodyAttrs?: string;
  /**
   * JSON-serialized server data blob.
   * When provided, injected as <script type="application/json" id="__litro_data__">.
   * Used by I-5 (data fetching) so the client can read initial server data
   * without an extra round-trip.
   */
  serverDataJson?: string;
  /**
   * True when the page's fetcher ran, or should have, and its data is not in
   * `serverDataJson`. The client then fetches the data itself.
   */
  serverDataFailed?: boolean;
  /**
   * URL for the client-side app bundle `<script type="module">` tag.
   *
   * Production default: `/_litro/app.js` (served from dist/client/app.js via
   * the `publicAssets` Nitro config entry).
   *
   * Dev mode: pass `/_litro/app.ts` so Vite's middleware (base: '/_litro/')
   * serves and hot-reloads the entry module directly (no pre-built bundle).
   */
  appScriptUrl?: string;
  /**
   * When true, the page reloads after an edit: see `DEV_REFRESH_SCRIPT`.
   * `createPageHandler()` sets it only under `litro dev`.
   */
  devRefresh?: boolean;
  /**
   * URLs of module files to fetch early, as `<link rel="modulepreload">`
   * right before the app script tag. See runtime/preloads.ts.
   */
  preloadUrls?: string[];
  /**
   * When true, injects a polling script that checks /_litro/_litro-version.json
   * every 2.5s. Written by the Vite content plugin on each Markdown change;
   * served at /_litro/ by the existing publicAssets handler. When v changes the
   * browser calls location.reload(). Only injected in dev mode for apps that
   * use the content layer — apps without content skip this to avoid 404 noise.
   */
  contentDevPolling?: boolean;
  /**
   * Skip links rendered at the top of `<body>`, inside a
   * `<nav aria-label="Skip links">` landmark. Each link is visually hidden
   * until focused, allowing keyboard/screen reader users to jump to key
   * landmarks.
   *
   * An empty array emits no links and no wrapper.
   *
   * Defaults to `DEFAULT_SKIP_LINKS` (a single "Skip to content" link).
   * Links whose target doesn't exist on the current page are automatically
   * hidden via a MutationObserver (the "#_litro_main" link is always visible).
   */
  skipLinks?: SkipLink[];
  /**
   * Whether to include the Declarative Shadow DOM polyfill inline script.
   *
   * Defaults to true for backward compatibility. Set to false for light DOM
   * adapters (Elena) where no DSD templates are present in the SSR output.
   *
   * @default true
   */
  includeDSDPolyfill?: boolean;
  /**
   * Raw HTML emitted at end-of-body, immediately BEFORE the app-bundle
   * <script type="module"> tag — typically a synchronous classic
   * `<script>…</script>`.
   *
   * A synchronous script here runs after the page element and its (declarative
   * shadow DOM) content have been parsed but before the deferred module bundle
   * executes, giving pages a pre-hydration slot to fill server-unknowable
   * values (e.g. times in the user's local timezone) on first paint.
   *
   * Author-controlled raw HTML with the same trust model as `head` — no
   * framework escaping is applied.
   */
  bodyScript?: string;
  /**
   * Whether the framework's own scripts (the DSD polyfill, the skip-link
   * script and the dev content reload) are written inline.
   *
   * `false` writes each as a `<script src>` that names a content-hashed file
   * in `scriptFilesUrl`, so the page needs no `'unsafe-inline'` in its
   * `script-src`. The DSD polyfill stays a synchronous classic script; the
   * skip-link script gets `defer`. The files come from
   * `litroShellScriptsPlugin()` in the client build.
   *
   * `head` and `bodyScript` are the app's own HTML and are written as given.
   *
   * @default true
   */
  inlineScripts?: boolean;
  /**
   * URL of the directory that serves the script files when `inlineScripts`
   * is false, without a trailing slash.
   *
   * @default '/_litro/assets'
   */
  scriptFilesUrl?: string;
}

/**
 * Builds the HTML shell for a Lit page component.
 *
 * Returns a `{ head, foot }` pair so the caller can stream the SSR output
 * between the two halves:
 *
 *   response.write(shell.head);
 *   // stream SSR chunks
 *   response.write(shell.foot);
 *
 * @param _componentTag - The custom element tag name, e.g. 'page-home'. It
 *                        named the shell's closing HTML comment, which no
 *                        longer ships (see the note above `foot` below). The
 *                        parameter stays so callers do not have to change.
 * @param _ssrContent   - Reserved for future use (static build path). The
 *                        streaming path does not use this parameter — the SSR
 *                        output is piped between head and foot externally.
 * @param options       - Optional shell configuration (title, extra head, etc.)
 */
export function buildShell(
  _componentTag: string,
  _ssrContent: string,
  options?: ShellOptions,
): { head: string; foot: string } {
  const title = options?.title ?? DEFAULT_TITLE;
  // The title is raw HTML, and the router decodes its character references. The
  // `&` is escaped here so that reading the attribute does not decode them first.
  const handlerTitleAttr =
    options?.handlerTitle === undefined
      ? ''
      : ` ${HANDLER_TITLE_ATTRIBUTE}="${options.handlerTitle.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
  const extraHead = options?.head ?? '';
  const bodyAttrs = options?.bodyAttrs ? ` ${options.bodyAttrs}` : '';
  // Page data can hold any text, and three sequences change where a script
  // element ends. `</script` ends it early. After `<!--`, a `<script` makes the
  // parser skip the next `</script>`, so the element swallows the page (#328).
  // Writing their `<` as \u003c hides them from the HTML parser, and JSON.parse
  // gives back the same text. Other `<` stay as they are: escaping them all made
  // data that holds rendered HTML 43% larger. See NITRO-006.
  const safeJson = options?.serverDataJson?.replace(/<(?=!--|\/?script)/gi, '\\u003c') ?? '';
  const serverDataScript = options?.serverDataJson
    ? `\n  <script type="application/json" id="__litro_data__">${safeJson}</script>`
    : '';
  const appScriptUrl = options?.appScriptUrl ?? '/_litro/app.js';
  // Every framework script goes through scriptTag(), which writes it inline
  // or, with `inlineScripts: false`, as a `<script src>` (see shell-scripts.ts).
  const filesUrl =
    options?.inlineScripts === false ? (options.scriptFilesUrl ?? '/_litro/assets') : undefined;
  const devReloadScript = options?.contentDevPolling
    ? `\n  ${scriptTag(DEV_CONTENT_RELOAD_SCRIPT, { filesUrl })}`
    : '';

  const devRefreshScript = options?.devRefresh
    ? `\n  ${scriptTag(DEV_REFRESH_SCRIPT, { filesUrl })}`
    : '';

  // Skip links go inside a labeled navigation landmark.
  //
  // WHY A LANDMARK. Bare anchors at the top of <body> sit outside every
  // landmark, which is exactly what axe-core's `region` rule reports — and it
  // reported it on every page a Litro app served. The reader who navigates by
  // landmark is the reader most likely to want a skip link, so the links have
  // to be reachable that way.
  //
  // WHY <nav>. A skip link is in-page navigation, so `navigation` is the
  // correct role and the native element carries it without an ARIA attribute.
  //
  // WHY THE LABEL IS NOT OPTIONAL. Almost every Litro page already has a site
  // <nav>. Two unlabeled navigation landmarks are announced with the same
  // name, so a reader cannot tell which one to enter. `aria-label` names this
  // one. It is plural because the list can hold several links — a site adds
  // "Skip to navigation" or "Skip to search" to the default.
  //
  // WHY THE EMPTY CASE EMITS NOTHING. A site can pass `skipLinks: []`. An
  // empty landmark is announced and leads nowhere, which is worse than no
  // landmark, so there is no wrapper when there is nothing to wrap.
  //
  // The wrapper does not move anything: every `.skip-link` is taken out of
  // flow by the stylesheet above (absolute when idle, fixed when focused), so
  // the <nav> computes to zero height.
  const skipLinks = options?.skipLinks ?? DEFAULT_SKIP_LINKS;
  const skipLinkAnchors = skipLinks
    .map((link) => `\n<a class="skip-link" href="${link.href}">${link.label}</a>`)
    .join('');
  const skipLinksHtml = skipLinks.length
    ? `\n<nav class="skip-links" aria-label="Skip links">${skipLinkAnchors}\n</nav>`
    : '';

  // THE DSD POLYFILL is required for ~4% of browsers (pre-Firefox 119,
  // pre-Safari 16.4) that do not natively support Declarative Shadow DOM (the
  // shadowrootmode attribute).
  //
  // It must be a plain synchronous classic <script>: inline, or a
  // `<script src>` with no `defer`, `async` or `type="module"`. A deferred or
  // module script runs after the parser has already processed the DSD
  // templates, which is too late to upgrade them.
  //
  // The rationale is a TypeScript comment, not an HTML comment in the emitted
  // string: every byte here ships on every page of every Litro app.
  const includeDSD = options?.includeDSDPolyfill !== false;
  const dsdPolyfillBlock = includeDSD ? `\n  ${scriptTag(DSD_POLYFILL, { filesUrl })}` : '';

  // NO STYLE ATTRIBUTES. The outlet's `outline:none` lives in the shell's
  // <style> as `#_litro_main{outline:none}`, not in a `style="..."` attribute.
  // An attribute falls under CSP's `style-src-attr`, which no element hash can
  // allow, so it would force `'unsafe-hashes'` or `'unsafe-inline'` on every
  // app that wants a strict policy (issue 290). The <style> element has a
  // fixed body, so one hash covers it.
  const head = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>${dsdPolyfillBlock}${extraHead}${serverDataScript}${devReloadScript}${devRefreshScript}
  <style>.skip-link{position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden;z-index:999}.skip-link:focus{position:fixed;top:0.5rem;left:50%;transform:translateX(-50%);width:auto;height:auto;padding:0.5rem 1.5rem;background:#fff;color:#23262f;border:2px solid currentColor;border-radius:0.375rem;font-size:0.875rem;font-weight:600;z-index:999;box-shadow:0 2px 8px rgba(0,0,0,0.15)}.skip-link[hidden]{display:none}#_litro_main{outline:none}</style>
  ${scriptTag(SKIP_LINK_SCRIPT, { filesUrl, defer: true })}
</head>
<body${bodyAttrs}>${skipLinksHtml}
<litro-outlet id="_litro_main" tabindex="-1"${options?.serverDataFailed ? ` ${DATA_FAILED_ATTRIBUTE}` : ''}${handlerTitleAttr}>
`;

  // Per-page synchronous body script. Emitted BEFORE the app-bundle script so
  // it runs pre-hydration — after the page's DSD content is parsed, before the
  // deferred module bundle executes.
  const bodyScript = options?.bodyScript ?? '';

  // PRELOADS go here and not in <head>. In <head> they compete with the files
  // that block the first paint: with `inlineScripts: false`, the DSD polyfill
  // is one. The page's HTML is already parsed at this point, so the first
  // paint waits for nothing, and all the files are still asked for at once.
  const preloadLinks = (options?.preloadUrls ?? [])
    .map(url => `\n  <link rel="modulepreload" href="${url.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`)
    .join('');

  // THE APP BUNDLE is the framework adapter bootstrap plus the page components.
  // `/_litro/` maps to `dist/client/` (the Vite output) through `publicAssets`
  // in `nitro.config.ts`.
  //
  // The foot used to close with `<!-- /${componentTag} -->`, a name for whoever
  // read the served source. Nothing reads it, and it shipped on every page, so
  // the page component's name now lives only here and in the manifest.
  const foot = `</litro-outlet>
${bodyScript}${preloadLinks}
  <script type="module" src="${appScriptUrl}"></script>
</body>
</html>
`;

  return { head, foot };
}

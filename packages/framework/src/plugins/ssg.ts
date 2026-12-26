/**
 * Static site generation: which pages Nitro prerenders.
 *
 * Every page without parameters is prerendered. A page with parameters MAY
 * export `generateRoutes()` to name its paths:
 *
 *   export async function generateRoutes(): Promise<string[]> {
 *     return ['/blog/hello-world', '/blog/getting-started'];
 *   }
 *
 * Without that export, only the paths that another page links to are found, by
 * Nitro's link crawler (`crawlLinks`).
 *
 * How the list gets to Nitro is described in `runtime/prerender-routes.ts`. The
 * parts here run at build time:
 *
 * 1. `ssgPreset()` installs `staticSiteModule`.
 * 2. For the build Nitro prerenders with, `pagesPlugin` adds
 *    `prerenderPagesStatement()` to the page manifest. That code never ships.
 * 3. When prerendering is over, `pagesPlugin` calls `reportPrerenderRoutes()`.
 */

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Nitro } from 'nitro/types';
import type { LitroRoute } from '../types/route.js';
import type { PrerenderResult } from '../runtime/prerender-routes.js';

const STATIC_SITE = '__litroStaticSite';

/** Nitro module that marks the build as a static site. */
export function staticSiteModule(nitro: Nitro): void {
  (nitro.options as unknown as Record<string, unknown>)[STATIC_SITE] = true;
  // Nitro starts at `/` only when `prerender.routes` is empty. An app that lists
  // its RSS feed there would otherwise render no page, and the list of pages
  // comes with the first page.
  nitro.hooks.hook('prerender:routes', (routes: Set<string>) => {
    routes.add('/');
  });
}

/** The build and the prerenderer have the same `buildDir`. */
const resultFile = (nitro: Nitro): string => join(nitro.options.buildDir, 'litro-prerender.json');

function isStaticSite(nitro: Nitro): boolean {
  return (nitro.options as unknown as Record<string, unknown>)[STATIC_SITE] === true;
}

/**
 * Manifest code that hands the pages to `takePrerenderRoutes()`. Empty for any
 * build but the one Nitro prerenders a static site with.
 *
 * @param pages  In the order of the manifest's `_page<i>` imports.
 */
export function prerenderPagesStatement(
  nitro: Nitro,
  pages: { route: LitroRoute; file: string }[],
): string {
  if (nitro.options.preset !== 'nitro-prerender' || !isStaticSite(nitro)) return '';
  const entries = pages.map(({ route, file }, i) => {
    const hasParams = route.isDynamic || route.isCatchAll;
    const fields = `path: ${JSON.stringify(route.path)}, file: ${JSON.stringify(file)}`;
    return `  { ${fields}${hasParams ? `, module: _page${i}` : ''} },`;
  });
  // A file left by a build that stopped would hide that no page was rendered.
  rmSync(resultFile(nitro), { force: true });
  return (
    `\nglobalThis.__litro_prerender_pages__ = [\n${entries.join('\n')}\n];\n` +
    `globalThis.__litro_prerender_result_file__ = ${JSON.stringify(resultFile(nitro))};\n`
  );
}

/**
 * Stops the build when a page's `generateRoutes()` failed. Runs in the main
 * build, which Nitro starts after it has prerendered.
 */
export function reportPrerenderRoutes(nitro: Nitro): void {
  if (nitro.options.dev || nitro.options.preset === 'nitro-prerender' || !isStaticSite(nitro)) return;
  const file = resultFile(nitro);
  let result: PrerenderResult | undefined;
  if (existsSync(file)) {
    result = JSON.parse(readFileSync(file, 'utf-8')) as PrerenderResult;
    rmSync(file);
  }
  for (const warning of result?.warnings ?? []) console.warn(warning);
  if (result?.error) {
    throw new Error(`[litro:ssg] ${result.error.message}`, { cause: result.error.stack });
  }
  if (result === undefined) {
    nitro.logger.warn(
      '[litro:ssg] No page was rendered, so generateRoutes() did not run and pages are missing. ' +
      'Either a page file failed to load (see the error above), or `/` is not a page, or ' +
      '`prerender.ignore` excludes it.',
    );
  }
}

// ---------------------------------------------------------------------------
// Element registry
// ---------------------------------------------------------------------------

/**
 * Patches globalThis.customElements.define to be idempotent (skip if already
 * registered). Applied once after a loader imports a Lit page, which loads
 * @lit-labs/ssr-dom-shim as a side effect. Prevents "already been used with this
 * registry" errors when a second copy of the page registers the same elements.
 * Used by `litro mcp-app`.
 */
export function patchCustomElementsIdempotent(): void {
  type CE = Record<string, unknown> & {
    define: (name: string, ctor: unknown, options?: unknown) => void;
    get: (name: string) => unknown;
  };
  const ce = (globalThis as Record<string, unknown>).customElements as CE | undefined;
  if (!ce || ce.__litroIdempotent) return;
  const orig = ce.define.bind(ce);

  // FAST SSR's DOM shim allows re-registration (Map.set overwrites), but
  // Lit's @lit-labs/ssr-dom-shim throws on duplicate define(). Detect which
  // shim is active and only skip duplicates for Lit.
  const isFastShim = process.env.LITRO_ADAPTER === 'fast';

  ce.define = function (name, ctor, options) {
    if (ce.get(name)) {
      if (isFastShim) {
        // FAST SSR shim: re-define to let the copy that is
        // loaded last win.
        orig(name, ctor, options);
      }
      // Lit SSR shim: skip to avoid "already been used" error.
      return;
    }
    orig(name, ctor, options);
  };
  ce.__litroIdempotent = true;
}

/**
 * Does nothing. Kept because every app's `nitro.config.ts` calls it after
 * `pagesPlugin`, which now does this work.
 *
 * It used to load each page with jiti and add the paths to
 * `nitro.options.prerender.routes`, but Nitro had already read that list.
 */
export default async function ssgPlugin(_nitro: Nitro): Promise<void> {}

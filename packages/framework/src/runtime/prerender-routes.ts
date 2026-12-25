/**
 * Tells Nitro which pages to prerender in a static build.
 *
 * Nitro fixes its list of routes before any `build:before` hook runs, so a
 * plugin cannot add to it there. It does read one more source: the
 * `x-nitro-prerender` header of every response it prerenders. So the page
 * handler sends the whole list with the first page.
 *
 * The bundle Nitro prerenders with holds every page module, so
 * `generateRoutes()` runs in the same code that renders the pages.
 */

/** One entry per page file, written into the manifest by `plugins/ssg.ts`. */
export interface PrerenderPage {
  /** Route pattern, such as `/blog/:slug`. */
  path: string;
  /** Page file relative to the app root, for messages. */
  file: string;
  /** The page module. Only set when the path has parameters. */
  module?: Record<string, unknown>;
}

interface PrerenderGlobals {
  /** Set by the page manifest; removed by the first page that is rendered. */
  __litro_prerender_pages__?: PrerenderPage[];
  /** How it went, for `reportPrerenderRoutes()` in the same process. */
  __litro_prerender_result__?: 'done' | Error;
}

const store = globalThis as PrerenderGlobals;

async function routesOf(page: PrerenderPage): Promise<string[]> {
  if (!page.module) return [page.path];

  const { generateRoutes } = page.module;
  if (typeof generateRoutes !== 'function') {
    console.warn(
      `[litro:ssg] ${page.file} has no generateRoutes export, so only the ${page.path} pages ` +
      `that another page links to are in the static site.`,
    );
    return [];
  }

  let routes: unknown;
  try {
    routes = await generateRoutes();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`generateRoutes() in ${page.file} failed: ${reason}`, { cause: err });
  }
  if (!Array.isArray(routes) || routes.some((route) => typeof route !== 'string')) {
    throw new Error(`generateRoutes() in ${page.file} must return an array of path strings.`);
  }
  console.log(`[litro:ssg] ${page.path}: ${routes.length} from generateRoutes()`);
  return routes.map((route: string) => (route.startsWith('/') ? route : `/${route}`));
}

/**
 * Returns every path of the static site the first time it is called in a
 * prerender, and an empty list at any other time. It never throws: Nitro would
 * only log that one page failed, so the error is kept and stops the build later.
 */
export async function takePrerenderRoutes(): Promise<string[]> {
  const pages = store.__litro_prerender_pages__;
  if (!pages) return [];
  delete store.__litro_prerender_pages__;
  try {
    const routes = (await Promise.all(pages.map(routesOf))).flat();
    store.__litro_prerender_result__ = 'done';
    return [...new Set(routes)];
  } catch (err) {
    store.__litro_prerender_result__ = err as Error;
    return [];
  }
}

/** Reads and clears the outcome of the last prerender in this process. */
export function takePrerenderResult(): 'done' | Error | undefined {
  const result = store.__litro_prerender_result__;
  delete store.__litro_prerender_result__;
  return result;
}

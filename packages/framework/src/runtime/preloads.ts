/**
 * preloads.ts — `<link rel="modulepreload">` for the files a page needs first.
 *
 * The lists come from the client build (`plugins/client-preloads.ts`). The
 * generated page manifest assigns them to `globalThis[LITRO_PRELOADS_GLOBAL]`,
 * as it does the entry version (app-entry.ts). No lists (unit tests,
 * `litro dev`, no client bundle) means no links.
 */

/** The global the generated page manifest assigns the preload lists to. */
export const LITRO_PRELOADS_GLOBAL = '__litro_preloads__';

/** File names relative to the directory that holds `app.js`. */
export interface ClientPreloads {
  /** What every page loads after `app.js`. */
  entry: string[];
  /** What each page adds, by component tag. */
  pages: Record<string, string[]>;
}

/** Reads the lists the generated page manifest assigned, if any. */
export function getClientPreloads(): ClientPreloads | undefined {
  return (globalThis as Record<string, unknown>)[LITRO_PRELOADS_GLOBAL] as ClientPreloads | undefined;
}

/**
 * URLs to preload for one page, in the order the browser would ask for them.
 *
 * The browser resolves a chunk's name against the URL of the script that
 * imports it, so the URLs are built from the entry URL in use, a CDN one
 * included. A preload under any other URL would fetch the file twice. An
 * entry with another file name is not this build's `app.js`, so it gets none.
 */
export function pagePreloadUrls(
  componentTag: string,
  appScriptUrl: string,
  preloads: ClientPreloads | undefined = getClientPreloads(),
): string[] {
  if (!preloads) return [];
  const base = appScriptUrl.match(/^([^?#]*\/)app\.js(?:[?#]|$)/)?.[1];
  if (base === undefined) return [];
  return [...preloads.entry, ...(preloads.pages[componentTag] ?? [])].map(file => base + file);
}

/**
 * Nitro build-time plugin: page scanner and route generator
 *
 * This is a Nitro BUILD-TIME plugin (registered in nitro.config.ts under `plugins`).
 * It runs during `nitro:build:before` (and on dev reload) to:
 *
 *   1. Scan `pages/**\/*.{ts,tsx}` relative to the project root
 *   2. Convert each file path to a LitroRoute (via path-to-route utilities)
 *   3. Generate the `#litro/page-manifest` virtual module — consumed at runtime
 *      by the catch-all Nitro handler (server/routes/[...].ts)
 *   4. Write `routes.generated.ts` — consumed at build time by the
 *      Litro client bootstrap (app.ts → LitroRouter)
 *   5. In a static build, tell the prerenderer about every page (see ssg.ts)
 *
 * Virtual module strategy (from R-4 research):
 *   nitro.options.virtual['#litro/page-manifest'] is set to the generated
 *   module source string. Nitro handles the rest — the key is available as an
 *   importable module ID from any server-side file.
 *
 * Important: DO NOT register individual Nitro handlers per page.
 * The single catch-all handler in server/routes/[...].ts is the correct
 * pattern — it reads the manifest and dispatches to the right component.
 */

import type { Nitro } from 'nitro/types';
import { basename, resolve, join, relative } from 'pathe';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { fileToRoute, compareRoutes, assertUniqueComponentTags } from './path-to-route.js';
import { clientFilesWithFetchers } from './client-fetchers.js';
import { scanPageFiles } from './page-files.js';
import { readPageTitle, type PageTitle } from './page-title.js';
import { resolveAdapter } from '../adapter/resolve.js';
import { leaveFastImports } from './unused-adapter.js';
import { prerenderPagesStatement, reportPrerenderRoutes } from './ssg.js';
import { keepServerPrivate } from '../config/output-dirs.js';
import { computeAppVersion, resolveClientDir } from './app-version.js';
import {
  appSetsInlineScriptsFalse,
  missingShellScriptFiles,
  shellScriptFilesIn,
  shellScriptsStatement,
} from './shell-scripts.js';
import { clientPreloadsStatement, computeClientPreloads } from './client-preloads.js';
import { LITRO_APP_VERSION_GLOBAL } from '../runtime/app-entry.js';
import type { LitroRoute } from '../types/route.js';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Absolute path of the on-disk stub file. Relative import specifiers in the
 *  physical stub are computed relative to this location. */
const STUB_REL_PATH = join('server', 'stubs', 'page-manifest.ts');

/** Convert an absolute page path to a POSIX-style relative import specifier with
 *  a .js extension, computed from the directory that will contain the generated
 *  manifest file on disk. Relative specifiers with .js extensions are the ESM
 *  convention with bundler moduleResolution — they resolve to the .ts source
 *  at build time and typecheck without `allowImportingTsExtensions`. */
function toRelativeImportSpecifier(fromFile: string, toFile: string): string {
  const rel = relative(join(fromFile, '..'), toFile).replace(/\.tsx?$/, '.js');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/**
 * Generate the page-manifest source.
 *
 * Two variants are produced from the same data because the module is consumed
 * from two places with different path-resolution rules:
 *
 *   - `'virtual'` → string fed to Rollup via `nitro.options.virtual`.
 *     The virtual id has no real directory, so relative imports cannot be
 *     resolved. Absolute filesystem paths are used; Rollup + esbuild accept
 *     them directly. This source is never typechecked by the consumer.
 *
 *   - `'stub'` → string written to `<rootDir>/server/stubs/page-manifest.ts`.
 *     This file IS picked up by the consumer's `tsc --noEmit`, so it uses
 *     relative `.js` specifiers (no absolute paths, no `.ts` extensions) and
 *     leads with `// @ts-nocheck` so any remaining generator artifacts don't
 *     break strict typechecking.
 */
function generateManifestModule(
  routes: LitroRoute[],
  pageFiles: string[],
  rootDir: string,
  variant: 'virtual' | 'stub',
  preamble?: string,
  postamble?: string,
): string {
  const routesJson = JSON.stringify(routes, null, 2);

  const importSpecifier = (f: string): string => {
    if (variant === 'virtual') return f; // absolute path; resolvable by Rollup
    const stubPath = join(rootDir, STUB_REL_PATH);
    return toRelativeImportSpecifier(stubPath, f);
  };

  const imports = pageFiles
    .map((f, i) => `import * as _page${i} from ${JSON.stringify(importSpecifier(f))};`)
    .join('\n');

  // Registry keys are `route.filePath` (absolute) in both variants — the
  // catch-all handler looks up `pageModules[route.filePath]`, so the key
  // format is an internal framework contract shared across both sources.
  const registryEntries = pageFiles
    .map((f, i) => `  ${JSON.stringify(f)}: _page${i}`)
    .join(',\n');

  // NOTE: Both variants must be valid JavaScript (no TypeScript syntax) — the
  // virtual variant is fed directly to Rollup, and the stub lives in the
  // consumer's project where TS syntax would be surprising in generated code.
  // Adapter preamble: some frameworks (e.g. FAST, Elena) need initialization
  // imports to run before any component code is evaluated.
  const preambleBlock = preamble ? `${preamble}\n` : '';

  // `@ts-nocheck` only matters for the stub variant, but including it in both
  // keeps the two outputs byte-identical apart from the import specifiers.
  // That makes diffing the two variants during debugging trivial.
  // The stub variant gets a TS cast on `pageModules` so the catch-all handler's
  // `pageModules[route.filePath]` lookup typechecks (TS7053 otherwise — a
  // literal-key object has no string index signature). The virtual variant
  // stays as plain JS because it's fed directly to Rollup via
  // `nitro.options.virtual` and may not run through a TS transform.
  const pageModulesExport =
    variant === 'stub'
      ? `const _pageModules = {\n${registryEntries}\n};\nexport const pageModules: Record<string, Record<string, unknown>> = _pageModules;`
      : `export const pageModules = {\n${registryEntries}\n};`;

  return `// @ts-nocheck
// @generated by litro page scanner — do not edit
// This is the #litro/page-manifest virtual module.
// It is re-generated on every build and dev-reload.
${preambleBlock}${imports}

export const routes = ${routesJson};

// Module registry — maps filePath strings to bundled module objects.
// Allows the catch-all handler to access pageData without a .ts runtime import.
${pageModulesExport}

// Default export for backward compatibility with: import pages from '#litro/page-manifest'
export default routes;
${postamble ? `\n${postamble}` : ''}`;
}

/**
 * Generates the `routes.generated.ts` file consumed by the Litro client bootstrap.
 *
 * Each route entry uses an async `action()` callback to dynamically import
 * the page module, and sets `component` to the custom element tag name.
 *
 * Route shape (litro/runtime):
 *   { path: string, action?: () => Promise<void>, component?: string, title?: string }
 */
function generateClientRoutes(
  routes: LitroRoute[],
  rootDir: string,
  titles: Map<string, PageTitle>,
): string {
  // routes.generated.ts lives at <rootDir>/routes.generated.ts, so import
  // specifiers for pages are relative-to-file — i.e. `./pages/foo.js`. This
  // passes tsc --noEmit under strict + bundler moduleResolution, while still
  // resolving to the .ts source via Vite's bundler resolution at dev/build time.
  const clientFilePath = join(rootDir, 'routes.generated.ts');
  const routeLines = routes
    .map(route => {
      const importPath = toRelativeImportSpecifier(clientFilePath, route.filePath);
      const title = titles.get(route.filePath)?.title;

      return [
        `  {`,
        `    path: ${JSON.stringify(route.path)},`,
        `    action: async () => { await import(${JSON.stringify(importPath)}); },`,
        `    component: ${JSON.stringify(route.componentTag)},`,
        ...(title === undefined ? [] : [`    title: ${JSON.stringify(title)},`]),
        `  },`,
      ].join('\n');
    })
    .join('\n');

  return `// @ts-nocheck
// @generated by litro page scanner — do not edit
// This file is consumed by the Litro client bootstrap (app.ts).
// Re-generated on every build.

import type { Route } from '@beatzball/litro/runtime';

export const routes: Route[] = [
${routeLines}
];
`;
}

/**
 * Writes the client routes file to <rootDir>/routes.generated.ts.
 *
 * The file lives at the project root (not in dist/) so it:
 *   1. Is not deleted by Vite's `emptyOutDir` during production builds
 *   2. Can be imported by app.ts as a source file (Vite transforms it)
 *   3. Is freshly regenerated before every `vite build` via the CLI pre-scan step
 */
async function writeClientRoutes(rootDir: string, content: string): Promise<void> {
  const outPath = join(rootDir, 'routes.generated.ts');
  await writeIfChanged(outPath, content);
}

/** The title of every page, by file. See page-title.ts. */
async function readPageTitles(pageFiles: string[]): Promise<Map<string, PageTitle>> {
  return new Map(
    await Promise.all(pageFiles.map(async f => [f, await readPageTitle(f)] as const)),
  );
}

/** Write only when content differs. Generated files that live inside
 *  Nitro's watched serverDir (server/stubs/) re-trigger dev:reload when their
 *  mtime changes — an unconditional rewrite on every rescan turns any single
 *  reload into an infinite reload loop. */
async function writeIfChanged(absPath: string, content: string): Promise<void> {
  try {
    const existing = await readFile(absPath, 'utf-8');
    if (existing === content) return;
  } catch {
    // File does not exist yet — fall through to write.
  }
  await writeFile(absPath, content, 'utf-8');
}

/**
 * Turn the scanned page files into sorted routes, refusing a duplicate tag.
 *
 * Both scan paths (`scanAndWriteClientRoutes` for the CLI pre-scan and
 * `runScan` for the Nitro build:before hook and dev reload) go through here,
 * so the uniqueness check runs exactly once per scan and fires in `litro dev`,
 * `litro build` and the SSG path alike, before either generator emits a
 * `componentTag`. See assertUniqueComponentTags for the failure it prevents.
 */
function buildRoutes(pageFiles: string[], pagesDir: string, rootDir: string): LitroRoute[] {
  const routes = pageFiles
    .map(file => fileToRoute(file, pagesDir))
    .sort(compareRoutes);
  assertUniqueComponentTags(routes, rootDir);
  return routes;
}

/**
 * Standalone scanner: scans pages/, generates the client routes file.
 *
 * Exported so the CLI can call it before `vite build` to ensure fresh routes
 * are baked into the client bundle. Also called by the Nitro `build:before`
 * hook (via pagesPlugin) for the server-side manifest.
 */
export async function scanAndWriteClientRoutes(rootDir: string): Promise<void> {
  const pagesDir = resolve(rootDir, 'pages');
  let pageFiles: string[];
  try {
    pageFiles = await scanPageFiles(rootDir);
  } catch {
    return; // pages/ doesn't exist yet — silently skip
  }
  if (pageFiles.length === 0) return;

  const routes = buildRoutes(pageFiles, pagesDir, rootDir);

  const content = generateClientRoutes(routes, rootDir, await readPageTitles(pageFiles));
  await writeClientRoutes(rootDir, content);
}

/**
 * Writes the server-side page manifest to the physical stub file.
 *
 * This overrides the fallback stub so that @rollup/plugin-node-resolve (which
 * intercepts '#' imports via package.json "imports" before Nitro's virtual
 * module plugin runs) resolves the real generated routes instead of the empty
 * stub.
 *
 * The stub file path is `server/stubs/page-manifest.ts` relative to rootDir —
 * the same path that playground/package.json "imports" points to.
 */
async function writeServerManifest(rootDir: string, content: string): Promise<void> {
  const stubDir = resolve(rootDir, 'server', 'stubs');
  await mkdir(stubDir, { recursive: true });
  const stubPath = join(stubDir, 'page-manifest.ts');
  await writeIfChanged(stubPath, content);
}

// ---------------------------------------------------------------------------
// Main plugin export
// ---------------------------------------------------------------------------

/**
 * Nitro entry files that run as a server process of their own and trap
 * unhandled errors. Many hosting presets (heroku, render-com and others) use
 * one of these under their own name, so the preset name does not tell.
 */
const OWN_PROCESS = /[\\/](?:node-server|node-cluster|bun|deno-server)(?:\.m?js)?$/;

/**
 * The Litro page scanner plugin.
 *
 * Registered as a Nitro build-time plugin via `plugins` in nitro.config.ts:
 *
 *   import pagesPlugin from './plugins/pages';
 *   // or from '@beatzball/litro/plugins' once the package is built
 *
 *   export default defineConfig({
 *     plugins: ['./plugins/vite-dev.ts', pagesPlugin],
 *   });
 */
/**
 * Makes `modules` run before everything else on the server.
 *
 * The Nitro `polyfills` list puts them first in the entry. In a build that is
 * not enough: Nitro puts all code of one npm package in one file, and that file
 * imports its own dependencies first. The DOM shim of `@microsoft/fast-ssr`
 * then runs after `@microsoft/fast-element`, which needs it, and the server
 * does not start. So each of these modules also gets a file of its own.
 */
async function loadFirst(nitro: Nitro, modules: string[]): Promise<void> {
  if (modules.length === 0) return;
  nitro.options.polyfills.push(...modules);
  const names = modules.map(id => `/${basename(id)}`);
  nitro.hooks.hook('build:config', (_nitro, { rolldown }) => {
    for (const output of [rolldown?.output ?? []].flat()) {
      const splitting = output.codeSplitting;
      if (typeof splitting !== 'object') continue;
      splitting.groups = [
        {
          name: '_litro-shims',
          test: (id: string) => names.some(name => id.replace(/\\/g, '/').endsWith(name)),
          priority: 100,
        },
        ...(splitting.groups ?? []),
      ];
    }
  });
}

/**
 * The Litro page scanner plugin.
 *
 * Called directly from nitro.config.ts hooks['build:before'] so the scan
 * runs before rollup starts. This function:
 *   1. Runs the page scan immediately
 *   2. Registers a dev:reload hook for subsequent hot-reloads
 *
 * Note on Nitro 2.x hook names:
 *   Nitro 2.10 uses 'build:before' (not 'nitro:build:before') and 'dev:reload'
 *   (not 'nitro:dev:reload'). The hooks field in nitro.config.ts is registered
 *   before build:before fires, so plugins must be called directly from
 *   hooks['build:before'] rather than registering nested hooks.
 */
export default async function pagesPlugin(nitro: Nitro): Promise<void> {
  // Static builds: this hook runs again after Nitro has prerendered the site.
  reportPrerenderRoutes(nitro);
  // Never write the server bundle into the public folder — see output-dirs.ts.
  keepServerPrivate(nitro);

  // After an edit Nitro starts a new dev worker. By default it first closes the
  // old one, and that waits about 2.5 seconds for the WebSocket that every open
  // page holds (DEV_REFRESH_SCRIPT). With `drain`, new requests go to the new
  // worker at once. The page then reloads, which closes the socket. The time
  // limit is for a tab that does not reload.
  if (nitro.options.dev && nitro.options.devServer.drain === undefined) {
    nitro.options.devServer.drain = { timeout: 5_000 };
  }

  // Lets an action called in-process find the event: see runtime/current-event.ts.
  nitro.options.plugins.push(fileURLToPath(new URL('../runtime/remember-event.js', import.meta.url)));

  // Lets the server stop when its output is closed: see runtime/ignore-closed-output.ts.
  if (OWN_PROCESS.test(nitro.options.entry ?? '')) {
    nitro.options.plugins.push(fileURLToPath(new URL('../runtime/ignore-closed-output.js', import.meta.url)));
  }

  // ---------------------------------------------------------------------------
  // Client entry version — see plugins/app-version.ts and runtime/app-entry.ts
  // ---------------------------------------------------------------------------
  // Production builds only. `litro dev` serves the entry live (or, for an
  // older dev middleware, a leftover bundle the next `vite build` replaces),
  // and a hash there would also rewrite the manifest stub on every reload.
  // The directory Nitro actually serves at /_litro/, which sits under
  // LITRO_BASE_PATH when one is set.
  function servedClientDir(): string {
    return resolveClientDir(
      nitro.options.rootDir,
      (nitro.options.publicAssets ?? []) as Array<{ dir: string; baseURL?: string }>,
      process.env.LITRO_BASE_PATH ?? '',
    );
  }

  async function appVersionStatement(): Promise<string> {
    if (nitro.options.dev) return '';
    const clientDir = servedClientDir();
    // Vite copies its publicDir (default `<root>/public`) into the client
    // directory; those copies are not chunks.
    const result = await computeAppVersion(clientDir, {
      publicDir: resolve(nitro.options.rootDir, 'public'),
    });
    if (result.version === undefined) {
      if (result.reason === 'missing') {
        nitro.logger.warn(
          `[litro] No client entry at ${clientDir}/app.js, so the page loads the bare ` +
            '/_litro/app.js with no version. `litro build` runs `vite build` first; ' +
            "check that vite.config.ts's build.outDir is the directory nitro.config.ts " +
            'serves at /_litro/.',
        );
      } else {
        nitro.logger.warn(
          `[litro] ${result.importers.length} client chunk(s) import app.js by name ` +
            `(${result.importers.slice(0, 3).join(', ')}${result.importers.length > 3 ? ', ...' : ''}), ` +
            'so the page loads the bare /_litro/app.js with no version. ' +
            'Add litroEntryPlugin() from @beatzball/litro/vite to vite.config.ts.',
        );
      }
      return '';
    }
    nitro.logger.info(`[litro] Client entry version ${result.version}`);
    return `\nglobalThis[${JSON.stringify(LITRO_APP_VERSION_GLOBAL)}] = ${JSON.stringify(result.version)};\n`;
  }

  // Shell script files — see plugins/shell-scripts.ts. Production only, like
  // the version: `litro dev` keeps the shell's scripts inline.
  async function shellScriptsFlagStatement(): Promise<string> {
    if (nitro.options.dev) return '';
    const clientDir = servedClientDir();
    const found = shellScriptFilesIn(clientDir);
    if (found === 'partial') {
      nitro.logger.warn(
        `[litro] ${clientDir}/assets/ is missing ${missingShellScriptFiles(clientDir).join(', ')}, ` +
          'so a page handler with inlineScripts: false keeps the shell scripts inline. ' +
          'Rebuild the client (vite build) so litroShellScriptsPlugin() writes every file.',
      );
    } else if (found === 'none' && (await appSetsInlineScriptsFalse(nitro.options.serverDir || nitro.options.rootDir))) {
      nitro.logger.warn(
        '[litro] The server sets inlineScripts: false, but the client build has no shell ' +
          'script files, so the scripts stay inline and a strict script-src blocks them. ' +
          'Add litroShellScriptsPlugin() from @beatzball/litro/vite to vite.config.ts.',
      );
    }
    return shellScriptsStatement(clientDir);
  }

  // Files to preload per page — see plugins/client-preloads.ts. Production
  // only: `litro dev` has no chunks, Vite serves each module by its own URL.
  async function preloadsStatement(): Promise<string> {
    if (nitro.options.dev) return '';
    return clientPreloadsStatement(await computeClientPreloads(servedClientDir()));
  }

  // ---------------------------------------------------------------------------
  // Core scan function — called both at build time and on dev reload
  // ---------------------------------------------------------------------------
  const activeAdapter = await resolveAdapter();
  await loadFirst(nitro, activeAdapter.serverPolyfills?.() ?? []);
  if (activeAdapter.name !== 'fast') {
    nitro.hooks.hook('build:config', (_nitro, { rolldown }) => {
      if (rolldown) rolldown.plugins = [leaveFastImports(), rolldown.plugins];
    });
  }

  async function runScan(): Promise<void> {
    const rootDir = nitro.options.rootDir;
    const pagesDir = resolve(rootDir, 'pages');

    // 1. Scan page files
    let pageFiles: string[];
    try {
      pageFiles = await scanPageFiles(rootDir);
    } catch {
      // pages/ directory may not exist yet in a brand-new project — that's fine
      nitro.logger.info('[litro] No pages/ directory found; skipping page scan.');
      return;
    }

    // Resolve the adapter to get the manifest preamble/postamble (if any).
    // Some frameworks (e.g. FAST) need SSR init imports before component code.
    // Elena uses the preamble to install the customElements shim; it does not
    // currently need a postamble because component classes are captured into
    // the shim registry as a side effect of `.define()` during page module
    // evaluation.
    const adapter = await resolveAdapter();
    const preamble =
      (adapter.manifestPreamble?.() ?? '') +
      (await appVersionStatement()) +
      (await shellScriptsFlagStatement()) +
      (await preloadsStatement());

    if (pageFiles.length === 0) {
      nitro.logger.info('[litro] No page files found in pages/.');
      nitro.options.virtual['#litro/page-manifest'] = generateManifestModule(
        [], [], rootDir, 'virtual', preamble,
      );
      await writeServerManifest(
        rootDir,
        generateManifestModule([], [], rootDir, 'stub', preamble),
      );
      return;
    }

    // 2. Convert file paths to route definitions.
    // pagesDir is passed to fileToRoute() so it can strip the prefix when
    // computing relative route paths and component tag names. buildRoutes
    // throws if two files derive the same component tag.
    const routes = buildRoutes(pageFiles, pagesDir, rootDir);

    nitro.logger.info(
      `[litro] Scanned ${routes.length} page${routes.length === 1 ? '' : 's'}: ${routes
        .map(r => r.path)
        .join(', ')}`
    );

    // pageFiles is passed alongside routes so generateManifestModule can emit
    // static imports. The order matches so pageFiles[i] → routes[i].filePath
    // (both are sorted).
    const pageModuleVars = pageFiles.map((_, i) => `_page${i}`);
    const postamble = adapter.manifestPostamble?.(pageModuleVars) ?? '';
    // 3a. Set the virtual module — used by Rollup in production Nitro builds
    //     (no real directory, so absolute-path imports are required).
    nitro.options.virtual['#litro/page-manifest'] = generateManifestModule(
      routes, pageFiles, rootDir, 'virtual', preamble,
      postamble + prerenderPagesStatement(
        nitro,
        // In import order, which is not the order of `routes`.
        pageFiles.map(f => ({ file: relative(rootDir, f), route: routes.find(r => r.filePath === f)! })),
      ),
    );

    // 3b. Write the physical stub file — used by @rollup/plugin-node-resolve
    //     via playground package.json "imports" and picked up by the consumer's
    //     `tsc --noEmit`. Uses relative .js specifiers so it typechecks cleanly
    //     under strict + bundler moduleResolution.
    await writeServerManifest(
      rootDir,
      generateManifestModule(routes, pageFiles, rootDir, 'stub', preamble, postamble),
    );

    // 4. Write routes.generated.ts for the Litro client bootstrap
    try {
      const titles = await readPageTitles(pageFiles);
      const unreadable = pageFiles.filter(f => titles.get(f)?.unreadable);
      if (unreadable.length > 0) {
        nitro.logger.warn(
          `[litro] The title in routeMeta is not plain text in ${unreadable.map(f => relative(rootDir, f)).join(', ')}, ` +
            'so a client-side navigation to that page cannot set it. Write the title as a string in ' +
            'the page file, or return `seoTitle` from the page data.',
        );
      }
      const clientContent = generateClientRoutes(routes, rootDir, titles);
      await writeClientRoutes(rootDir, clientContent);
      nitro.logger.info('[litro] Wrote routes.generated.ts');
    } catch (err) {
      // Non-fatal: the client routes file is a build artifact consumed by Vite.
      // If Vite hasn't run yet there's no dist/client/ — that's okay in dev.
      nitro.logger.warn(
        `[litro] Could not write dist/client/routes.generated.ts: ${(err as Error).message}`
      );
    }
  }

  // Run the scan immediately — this function is called from build:before, so
  // the manifest will be ready before rollup processes the server routes.
  await runScan();

  // Server code in the client build — see plugins/client-fetchers.ts.
  if (!nitro.options.dev) {
    const files = await clientFilesWithFetchers(
      servedClientDir(),
      resolve(nitro.options.rootDir, 'public'),
    );
    if (files.length > 0) {
      nitro.logger.warn(
        `[litro] The client build contains definePageData() fetchers, so their source is public: ` +
          `${files.slice(0, 3).join(', ')}${files.length > 3 ? ', ...' : ''}. Build with \`litro build\`, ` +
          'or add litroEntryPlugin() from @beatzball/litro/vite to vite.config.ts.',
      );
    }
  }

  // Re-scan on dev file changes (Nitro 2.x hook name: 'dev:reload').
  //
  // A scan that throws here must not reach the process. `litro dev` installs
  // an uncaughtException guard that exits on anything but ECONNRESET and
  // EPIPE, so one bad file name (`pages/[id].html.ts`, a duplicate component
  // tag) would take the whole dev server down. Log it and keep the last good
  // manifest; the next reload after the file is fixed scans again. The
  // initial scan above stays a hard failure, so `litro build` still stops.
  nitro.hooks.hook('dev:reload', async () => {
    nitro.logger.info('[litro] Dev reload — rescanning pages...');
    try {
      await runScan();
    } catch (err) {
      nitro.logger.error(
        `[litro] Page scan failed; still serving the last good routes. ${(err as Error).message}`,
      );
    }
  });
}

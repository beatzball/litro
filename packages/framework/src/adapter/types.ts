/**
 * adapter/types.ts — Framework adapter interface
 *
 * Defines the contract between Litro's infrastructure (SSR pipeline, shell
 * builder, CLI, Vite/Nitro config) and a concrete web component framework
 * (Lit, FAST, Elena).
 *
 * The adapter is selected per-project via the `adapter` field in
 * LitroConfig. Each adapter provides:
 *   - SSR rendering: turn a custom element tag + server data into an HTML stream
 *   - Shell customization: hydration scripts, DSD polyfill toggle
 *   - Build config: Vite plugins, Nitro externals / esbuild options
 *   - Component registration: how page modules are registered on the server
 *
 * Users write native framework classes (LitElement, FASTElement, Elena mixin)
 * — the adapter does NOT define a component authoring API.
 */

import type { NitroConfig } from 'nitro/types';
import type { Plugin as VitePlugin } from 'vite';

/** Supported adapter names. */
export type AdapterName = 'lit' | 'fast' | 'elena';

/**
 * Minimal page manifest entry used by adapter.registerComponents().
 * Mirrors the shape of a page manifest entry without depending on the full
 * LitroRoute type (which carries build-time metadata the adapter doesn't need).
 */
export interface PageManifestEntry {
  /** Custom element tag name, e.g. 'page-home'. */
  tag: string;
  /** Pre-imported module for this page (from #litro/page-manifest). */
  module: Record<string, unknown>;
}

export interface FrameworkAdapter {
  /** Framework identifier. */
  readonly name: AdapterName;

  /**
   * Render a page component to an async HTML stream.
   *
   * The adapter instantiates the custom element identified by `tag`, optionally
   * binds `serverData` as a property, and runs the framework's SSR engine.
   *
   * The returned iterable yields HTML string chunks — DSD-wrapped for Shadow DOM
   * frameworks (Lit, FAST) or plain HTML for light DOM frameworks (Elena).
   *
   * @param tag        - Custom element tag name, e.g. 'page-home'.
   * @param serverData - Result of definePageData() for this route, or undefined.
   * @returns Async iterable of HTML string chunks.
   */
  renderPage(tag: string, serverData: unknown): AsyncIterable<string>;

  /**
   * Raw HTML to inject into <head> for hydration and framework bootstrap.
   *
   * Called once per HTML response by create-page-handler.ts, which passes the
   * result to the shell as part of `head`. All three adapters return '' today:
   * Lit's hydrate support is the first import in the client bundle, FAST's
   * runtime is in the bundle too, and Elena needs nothing.
   *
   * Do not return an inline `<script>` here. An app served with
   * `script-src 'self'` (`inlineScripts: false`, issue 290) blocks it, and no
   * file form exists for it. A script the framework needs belongs in
   * `SHELL_SCRIPTS` (runtime/shell-scripts.ts). The guard in
   * runtime/__tests__/shell-scripts.test.ts renders every adapter's result and
   * fails on any inline script, event handler or `javascript:` URL (BUILD-011).
   *
   * The app bundle `<script type="module">` is handled separately by shell.ts —
   * this method only returns framework-specific head content.
   */
  getHeadScripts(options: { isDev: boolean; basePath: string }): string;

  /**
   * Whether the HTML shell should include the DSD polyfill inline script.
   *
   * true for Shadow DOM frameworks (Lit, FAST) whose SSR output contains
   * <template shadowrootmode="open"> elements. false for light DOM
   * frameworks (Elena) that render plain HTML.
   */
  readonly needsDSDPolyfill: boolean;

  /**
   * Path to the client entry module that bootstraps the framework runtime.
   *
   * This module is imported as the app entry point by Vite's client build.
   * It must set up hydration support (if needed), import the router, and
   * register the framework's Outlet/Link/Page custom elements.
   *
   * Example: './src/adapter/lit/client.ts' (resolved relative to framework package)
   */
  readonly clientEntryModule: string;

  /**
   * Vite plugin(s) the adapter requires in the client build.
   *
   * Merged into the project's vite.config.ts plugins array. Return an empty
   * array if no special Vite plugins are needed (Lit, for example, needs none).
   */
  vitePlugins(): VitePlugin[];

  /**
   * Additional Nitro config the adapter needs merged into the project's
   * nitro.config.ts.
   *
   * Common uses:
   *   - externals.inline for SSR packages (e.g. '@lit-labs/ssr')
   *   - esbuild.options for decorator/class field settings
   *
   * Return an empty object if no Nitro config overrides are needed.
   */
  nitroConfig(): Partial<NitroConfig>;

  /**
   * JavaScript import statement(s) to prepend to the generated
   * `#litro/page-manifest` virtual module.
   *
   * The manifest statically imports all page modules, which in turn import
   * the framework library. Some frameworks (e.g. FAST) require initialization
   * code to run BEFORE the framework is first imported (DOM shims, SSR
   * patching). This preamble is injected at the very top of the manifest so
   * it is evaluated first in the Rollup bundle.
   *
   * It is also where an adapter registers the framework's own custom
   * elements on the server. `<litro-link>` renders its `<a href>` from
   * `render()`, so an unregistered element gives SSR output with no anchor
   * in it. Every adapter imports its own link module here; the manifest is
   * the one module guaranteed to reach the server bundle.
   *
   * Write each side-effect import as a namespace import assigned to
   * `globalThis` — Rollup deletes a bare one (BUILD-002).
   *
   * Return an empty string if no preamble is needed.
   */
  manifestPreamble?(): string;

  /**
   * Modules (absolute path, or package id the app can resolve) that must run before anything else on the server.
   *
   * The preamble cannot promise that. Rolldown writes the imports of external
   * packages at the top of the bundle, in the order in which the modules that
   * use them run. The pages run before the manifest that imports them, so the
   * packages of the pages load before the packages of the preamble. Nitro loads
   * its `polyfills` list first in every build, dev included, so the page scanner
   * adds these modules to it.
   */
  serverPolyfills?(): string[];

  /**
   * JavaScript code to append AFTER the page module imports and exports
   * in the generated `#litro/page-manifest` virtual module.
   *
   * Unlike the preamble (which is hoisted with imports), the postamble runs
   * as top-level inline code AFTER all imports have been evaluated. This is
   * the right place for code that needs access to the imported page modules.
   *
   * The function receives the variable names of the imported page modules
   * (e.g. ['_page0', '_page1']) so the generated code can reference them.
   *
   * Return undefined or an empty string if no postamble is needed.
   */
  manifestPostamble?(pageModuleVars: string[]): string;
}

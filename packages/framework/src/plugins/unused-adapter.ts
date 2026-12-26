/**
 * Rolldown plugin for an app that does not use the FAST adapter.
 *
 * `resolveAdapter()` can load every adapter, so each one is in the server
 * build. The FAST adapter imports `@microsoft/fast-element`, which only a FAST
 * app has, and the bundler printed two long warnings about it in every other
 * app. The import never runs there, so it stays as it is. Any other import
 * that does not resolve still gets its warning.
 */
import type { Plugin } from 'rolldown';

const FAST_ADAPTER = /\/adapter\/fast\/index\.[jt]s$/;

export function leaveFastImports(): Plugin {
  return {
    name: 'litro:unused-fast-adapter',
    resolveId(source, importer) {
      if (source !== '@microsoft/fast-element') return null;
      if (!importer || !FAST_ADAPTER.test(importer.replace(/\\/g, '/'))) return null;
      return { id: source, external: true };
    },
  };
}

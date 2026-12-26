/**
 * Is this a development server?
 *
 * `litro dev` sets `LITRO_DEV=true` (`packages/framework/src/cli/index.ts`), and
 * the page handler reads the same variable. A dev server listens on localhost
 * only, so it is the one case that can be local by default.
 *
 * Nitro v3 sets nothing a package in `node_modules` can read: it replaces
 * `import.meta.dev` in bundled files only. So `nitro dev` without the Litro CLI
 * counts as a deployment, which is the safe answer.
 *
 * NODE_ENV is deliberately not read. "Not production means local" would open a
 * deployment that forgot to set it.
 */
export function isDevServer(env: Record<string, string | undefined> = process.env): boolean {
  return env.LITRO_DEV === 'true';
}

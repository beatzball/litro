/**
 * Decides where a build lands, once Nitro knows the deployment target.
 *
 * `ssrPreset()` and `ssgPreset()` give every app one output folder:
 * `dist/server` or `dist/static`. They run before Nitro resolves the target,
 * which can come from `NITRO_PRESET`, `SERVER_PRESET`, a function argument or
 * a `preset` key in the app's config. For some targets that folder is wrong:
 *
 * - Vercel reads `.vercel/output/` and Netlify reads
 *   `.netlify/v1/functions/`, so a server in `dist/server` is not
 *   deployed.
 * - Netlify publishes `dist/`, so a server in `dist/server` is public.
 * - `nitro dev` empties its output folder on start, so it deleted the last
 *   build.
 *
 * Nitro modules run after the target is known and before Nitro empties the
 * output folders, so the presets correct the folders in a module.
 */

import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Nitro, NitroConfig } from 'nitro/types';

type OutputDirs = NonNullable<NitroConfig['output']>;
type OutputKey = 'dir' | 'serverDir' | 'publicDir';
const OUTPUT_KEYS: readonly OutputKey[] = ['dir', 'serverDir', 'publicDir'];

/** Nitro's own defaults, for a target that does not set every folder. */
const NITRO_OUTPUT: Record<OutputKey, string> = {
  dir: '{{ rootDir }}/.output',
  serverDir: '{{ output.dir }}/server',
  publicDir: '{{ output.dir }}/public',
};

/** Hosts that read a build from folders of their own. */
const HOST_OWNS_OUTPUT = /^(vercel|netlify)(-|$)/;

/** True when `child` is `parent` or is somewhere below it. */
export function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

interface ConfigLayer {
  config?: { _meta?: { name?: string }; output?: OutputDirs } | null;
}

function configLayers(nitro: Nitro): ConfigLayer[] | undefined {
  return (nitro.options as { _c12?: { layers?: ConfigLayer[] } })._c12?.layers;
}

/**
 * The `output` the app's config sets, and the one the target sets. Nitro keeps
 * every config layer: the app's first, then the target and what it extends.
 */
function outputLayers(nitro: Nitro): { app: OutputDirs; target: OutputDirs } {
  const layers = configLayers(nitro) ?? [];
  const firstTarget = layers.findIndex((layer) => layer.config?._meta?.name);
  const split = firstTarget === -1 ? layers.length : firstTarget;
  const merge = (part: ConfigLayer[]) =>
    // Earlier layers win, so they are assigned last.
    Object.assign({}, ...part.map((layer) => layer.config?.output ?? {}).reverse()) as OutputDirs;
  return { app: merge(layers.slice(0, split)), target: merge(layers.slice(split)) };
}

/** Resolves the folders the way Nitro does when no config overrides them. */
function resolveOutput(nitro: Nitro, target: OutputDirs): Record<OutputKey, string> {
  const { rootDir, buildDir, baseURL } = nitro.options;
  const values: Record<string, string> = { rootDir, buildDir, baseURL };
  const out = {} as Record<OutputKey, string>;
  // `dir` is first: the other two are usually written in terms of it.
  for (const key of OUTPUT_KEYS) {
    const template = target[key] ?? NITRO_OUTPUT[key];
    out[key] = resolve(
      rootDir,
      template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match: string, name: string) => values[name] ?? match),
    );
    values[`output.${key}`] = out[key];
  }
  return out;
}

/**
 * Where a client build waits. The name has a hash of the full path, because the
 * path from the app can start with `../`, and would lead out of this folder.
 */
function stagingDir(rootDir: string, from: string): string {
  const hash = createHash('sha256').update(from).digest('hex').slice(0, 12);
  return join(rootDir, 'node_modules', '.litro', 'assets', `${basename(from)}-${hash}`);
}

/** Moves a folder, also to another disk. */
function moveDir(from: string, to: string): void {
  // Moving a relative link would break it. Copy what it points to, and leave
  // the link for Nitro to delete.
  if (lstatSync(from).isSymbolicLink()) {
    cpSync(realpathSync(from), to, { recursive: true, verbatimSymlinks: true });
    return;
  }
  try {
    renameSync(from, to);
  } catch (error) {
    // `node_modules` can be a volume of its own, for example in a container.
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/** Folders moved in this process. The prerenderer loads the config a second time. */
const STAGED = Symbol.for('litro.stagedAssets');

function stagedAssets(): Map<string, string> {
  const store = globalThis as { [STAGED]?: Map<string, string> };
  return (store[STAGED] ??= new Map());
}

/**
 * Moves asset folders that Nitro is about to delete out of the way.
 *
 * `litro build` runs Vite first, into `dist/client`. Netlify's public folder is
 * `dist`, and Nitro empties it before it copies the assets, so the client build
 * was gone from the deploy. The move is to `node_modules/.litro/`, and the
 * `publicAssets` entry follows, so no app has to change its config.
 */
function stageAssets(nitro: Nitro): void {
  const { output, publicAssets, rootDir, preset } = nitro.options;
  const staged = stagedAssets();
  for (const asset of publicAssets) {
    const from = asset.dir;
    const known = staged.get(from);
    if (known && !existsSync(from)) {
      asset.dir = known;
      continue;
    }
    // The prerenderer never empties a folder.
    if (preset === 'nitro-prerender') continue;
    if (!isInside(output.dir, from) && !isInside(output.publicDir, from)) continue;

    const to = stagingDir(rootDir, from);
    if (existsSync(from)) {
      rmSync(to, { recursive: true, force: true });
      mkdirSync(dirname(to), { recursive: true });
      moveDir(from, to);
    } else if (!existsSync(to)) {
      continue;
    }
    // When only `to` exists, `nitro build` ran again without a new client build.
    staged.set(from, to);
    asset.dir = to;
  }
}

/**
 * The Nitro module that `ssrPreset()` and `ssgPreset()` install.
 *
 * @param defaults  The `output` that the same preset function returns. When the
 *                  app's config holds anything else, the app chose its own
 *                  folders and they stay as they are.
 * @param mode      A static site keeps `dist/static` on every host.
 */
export function outputDirsModule(defaults: OutputDirs, mode: 'server' | 'static') {
  return function litroOutputDirs(nitro: Nitro): void {
    const { app, target } = outputLayers(nitro);
    const untouched = OUTPUT_KEYS.every((key) => app[key] === defaults[key]);
    const hostOwnsOutput = mode === 'server' && HOST_OWNS_OUTPUT.test(nitro.options.preset);
    if (untouched && (nitro.options.dev || hostOwnsOutput)) {
      Object.assign(nitro.options.output, resolveOutput(nitro, target));
    }
    if (!nitro.options.dev) stageAssets(nitro);
  };
}

/**
 * The folder the host publishes. With a `baseURL` of `/shop/`, Nitro's public
 * folder for Netlify is `dist/shop`, but Netlify publishes `dist`.
 */
function publishedDir(nitro: Nitro): string {
  const { output, baseURL } = nitro.options;
  const { app, target } = outputLayers(nitro);
  const template = app.publicDir ?? target.publicDir ?? NITRO_OUTPUT.publicDir;
  // A path that does not name the base path is the published folder itself.
  if (configLayers(nitro) && !template.includes('baseURL')) return output.publicDir;

  const base = (baseURL ?? '').split('/').filter(Boolean);
  const parent = resolve(output.publicDir, ...base.map(() => '..'));
  return relative(parent, output.publicDir) === join(...base) ? parent : output.publicDir;
}

/**
 * Moves the server bundle when it would land inside the public folder.
 *
 * The last line of defense, called by the pages plugin in every app: it also
 * covers an app that replaced the presets' `modules`, one that sets its own
 * `output`, and a static site built for a server target.
 */
export function keepServerPrivate(nitro: Nitro): void {
  const { output, buildDir, rootDir, dev, preset } = nitro.options;
  if (dev || nitro.options.static) return;
  const published = publishedDir(nitro);
  // Cloudflare Pages runs `_worker.js` at the root and never serves it.
  if (relative(published, output.serverDir) === '_worker.js') return;
  if (!isInside(published, output.serverDir)) {
    // A static site for a server target that has its own server folder. Nitro
    // writes only its build notes to `dir`, which nobody should download.
    if (output.dir && isInside(published, output.dir)) output.dir = join(buildDir, 'output');
    return;
  }

  const from = relative(rootDir, output.serverDir);
  // `dir` moves too: some targets write their function entry to `<dir>/server`
  // instead of to `serverDir`.
  if (isInside(published, output.dir)) output.dir = join(buildDir, 'output');
  output.serverDir = join(buildDir, 'output', 'server');
  nitro.logger.warn(
    `[litro] The "${preset}" target would write the server bundle to ${from}, inside the ` +
    `public folder, where anyone could download it. It goes to ` +
    `${relative(rootDir, output.serverDir)} instead. A static site does not need it. To deploy ` +
    `the server, use ssrPreset() in nitro.config.ts, do not set \`output\`, and if the file ` +
    `sets \`modules\`, keep the ones ssrPreset() returns.`,
  );
}

/**
 * Keeps the server half of a page out of the client build.
 *
 * `strip-server-code.ts` says what is removed and why. This plugin decides
 * which modules it applies to, and hands the bundler the shorter source.
 *
 * How it reaches every app
 * ────────────────────────
 * `litro build` passes the plugin to Vite itself (`cli/vite-build.ts`), so an
 * app gets it with the package, whatever its `vite.config.ts` lists.
 * `litroEntryPlugin()` carries the same hooks for an app that runs
 * `vite build` by hand. When both are present the first one does the work.
 *
 * Why a `load` hook
 * ─────────────────
 * What `load` returns is, for the bundler, the original source. A source map
 * then holds the stripped page. After a `transform`, the map would still
 * carry the file as it is on disk, fetcher included.
 *
 * Build only
 * ──────────
 * `litro dev` serves the project's files as they are: Vite's dev server gives
 * any file under the project root to anyone who can reach it, so removing the
 * fetcher from one response would protect nothing.
 */

import { readFile, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, normalize, relative } from 'pathe';
import type { Plugin, ResolvedConfig } from 'vite';
import { scanPageFiles } from '../plugins/page-files.js';
import type { SyntaxNode } from './free-names.js';
import { fetcherCalls, loadEffects, mentionsRegistry, ownNames, registersElement, unwrap } from './load-effects.js';
import {
  importedCalls,
  parseSource,
  SERVER_EXPORTS,
  ServerCodeInBrowserError,
  stripServerCode,
  type RemovedImport,
} from './strip-server-code.js';

export const SERVER_EXPORTS_PLUGIN = 'litro:server-exports';

const SCRIPT_ID = /\.[cm]?[jt]sx?(?:\?|$)/;
/** Queries that ask for the file itself and not for its module. */
const FILE_QUERY = /[?&](?:raw|url|inline|worker|sharedworker)(?:[&=]|$)/;
const STYLE_ID = /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss|sss)$/;
/** Files of one package that are searched for an element, at most. */
const PACKAGE_FILE_LIMIT = 500;

/** The parts of the plugin context this file uses. */
interface Context {
  resolve(source: string, importer?: string): Promise<{ id: string; external?: unknown } | null>;
  warn(message: string): void;
  error(message: string): never;
}

const inNodeModules = (file: string): boolean => file.includes('/node_modules/');

async function realFile(file: string): Promise<string> {
  return normalize(await realpath(file).catch(() => file));
}

/** Absolute path of an app module, or null for a package or a virtual module. */
async function appModule(ctx: Context, source: string, importer: string): Promise<string | null> {
  const resolved = await ctx.resolve(source, importer);
  if (!resolved || resolved.external || resolved.id.startsWith('\0')) return null;
  const file = normalize(resolved.id.split('?')[0]!);
  return SCRIPT_ID.test(file) && existsSync(file) ? file : null;
}

/** The folder of the package that holds the file: `/x/node_modules/ui/`. */
function packageFolder(file: string): string | null {
  return file.match(/^.*\/node_modules\/(?:@[^/]+\/)?[^/]+\//)?.[0] ?? null;
}

const staticSources = (program: SyntaxNode): Array<{ source: string; bare: boolean }> =>
  (program.body as SyntaxNode[])
    .filter(s => s.source && s.importKind !== 'type' && s.exportKind !== 'type')
    .map(s => ({ source: s.source.value, bare: s.type === 'ImportDeclaration' && s.specifiers.length === 0 }));

async function parseFile(file: string): Promise<{ code: string; program: SyntaxNode } | null> {
  try {
    const code = await readFile(file, 'utf-8');
    return { code, program: parseSource(code, file) };
  } catch {
    return null; // not a script after all: nothing to find in it
  }
}

/** True when loading the package's entry file registers a custom element. */
async function packageRegistersElement(ctx: Context, entry: string): Promise<boolean> {
  const folder = packageFolder(entry)!;
  const seen = new Set([entry]);
  for (const file of seen) {
    const parsed = await parseFile(file);
    if (!parsed) continue;
    if (/\bdefine\b|customElement/i.test(parsed.code) && registersElement(parsed.program.body, true)) return true;
    for (const { source } of staticSources(parsed.program)) {
      const target = await appModule(ctx, source, file);
      if (target?.startsWith(folder) && seen.size < PACKAGE_FILE_LIMIT) seen.add(target);
    }
  }
  return false;
}

/** A module that must stay although the import that led to it is gone. */
interface KeptModule {
  file: string;
  /** The import in the page that led to it. */
  via: RemovedImport;
  /** Not worth a warning: the page asked for it, or it is Litro's own. */
  expected: boolean;
}

interface Behind {
  kept: KeptModule[];
  /** `file:line call()` for code that ran on load in the modules left out. */
  effects: Array<{ file: string; text: string }>;
}

/**
 * Looks behind the imports that a page lost.
 *
 * `import { formatDate } from '../components/index.js'` may be there for a
 * fetcher and also register every element in that folder. The page still
 * renders those elements, so each module that registers one stays imported,
 * by itself and without the module that led to it. So does a style sheet.
 * Everything else is left out, and what it did on load is reported.
 */
async function lookBehind(
  ctx: Context,
  imports: RemovedImport[],
  importer: string,
  isPage: (file: string) => boolean,
  shown: (file: string) => string,
  packages: Map<string, Promise<boolean>>,
): Promise<Behind> {
  const out: Behind = { kept: [], effects: [] };
  const seen = new Set<string>();
  const queue = imports.map(via => ({ source: via.source, importer, bare: false, via, litro: false }));
  for (const next of queue) {
    const { via } = next;
    const litro = next.litro || isLitro(next.source);
    const expected = litro || via.reExport;
    if (next.bare && STYLE_ID.test(next.source)) {
      const style = await ctx.resolve(next.source, next.importer);
      if (style && !style.external) out.kept.push({ file: normalize(style.id.split('?')[0]!), via, expected });
      continue;
    }
    const file = await appModule(ctx, next.source, next.importer);
    // The router loads the other pages itself.
    if (!file || seen.has(file) || isPage(file)) continue;
    seen.add(file);
    if (inNodeModules(file)) {
      if (!packages.has(file)) packages.set(file, packageRegistersElement(ctx, file));
      if (await packages.get(file)) out.kept.push({ file, via, expected });
      continue;
    }
    const parsed = await parseFile(file);
    if (!parsed) continue;
    const { code, program } = parsed;
    if (registersElement(program.body) || mentionsRegistry(program.body)) {
      out.kept.push({ file, via, expected });
      continue;
    }
    for (const effect of litro ? [] : loadEffects(program.body, ownNames(program))) {
      out.effects.push({ file, text: `${shown(file)}:${lineOf(code, effect.offset)} ${effect.text}` });
    }
    for (const s of staticSources(program)) queue.push({ ...s, importer: file, via, litro });
  }
  return out;
}

const lineOf = (code: string, offset: number): number => code.slice(0, offset).split('\n').length;

/**
 * The modules that a page, or a module behind a page, takes its page exports
 * from, each with the names in it that are server code.
 *
 * `export { default, generateRoutes } from '../src/home.js'` makes that module
 * part of the page. `export * from` does the same.
 */
function pageSources(program: SyntaxNode, isServerName: (name: string) => boolean): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (source: string, names: Iterable<string>): void => {
    out.set(source, new Set([...(out.get(source) ?? []), ...names]));
  };
  const nameOf = (n: SyntaxNode): string => n.name ?? n.value;
  /** One name that the page exports as `exported` and the module as `local`. */
  const follow = (source: string, local: string, exported: string): void => {
    if (exported === 'default') add(source, SERVER_EXPORTS);
    // Browser code may read `routeMeta`, but only under that name.
    else if (isServerName(exported) && (exported !== 'routeMeta' || local === exported)) add(source, [local]);
  };

  const imported = new Map<string, { source: string; name: string }>();
  for (const s of program.body as SyntaxNode[]) {
    if (s.type === 'ImportDeclaration' && s.importKind !== 'type') {
      for (const spec of s.specifiers as SyntaxNode[]) {
        if (spec.type === 'ImportNamespaceSpecifier') continue;
        const name = spec.type === 'ImportDefaultSpecifier' ? 'default' : nameOf(spec.imported);
        imported.set(spec.local.name, { source: s.source.value, name });
      }
    }
  }
  for (const s of program.body as SyntaxNode[]) {
    if (s.exportKind === 'type') continue;
    if (s.type === 'ExportAllDeclaration' && !s.exported) add(s.source.value, SERVER_EXPORTS);
    if (s.type === 'ExportDefaultDeclaration' && s.declaration.type === 'Identifier') {
      const from = imported.get(s.declaration.name);
      if (from) follow(from.source, from.name, 'default');
    }
    if (s.type !== 'ExportNamedDeclaration' || s.declaration) continue;
    for (const spec of s.specifiers as SyntaxNode[]) {
      if (spec.exportKind === 'type') continue;
      const local = nameOf(spec.local);
      const from = s.source ? { source: s.source.value as string, name: local } : imported.get(local);
      if (from) follow(from.source, from.name, nameOf(spec.exported));
    }
  }
  return out;
}

/**
 * True when the module exports `definePageData` as `name`.
 *
 * An app may give it a name of its own: `export { definePageData as loader }`,
 * or `export const loader = definePageData`. The search goes through the app's
 * modules only, and `trail` ends it when two modules re-export each other.
 */
async function exportsDefiner(ctx: Context, file: string, name: string, trail = new Set<string>()): Promise<boolean> {
  const step = `${name} ${file}`;
  if (trail.has(step) || inNodeModules(file)) return false;
  trail.add(step);
  const parsed = await parseFile(file);
  if (!parsed) return false;
  const body = parsed.program.body as SyntaxNode[];
  const nameOf = (n: SyntaxNode): string => n.name ?? n.value;
  const from = async (source: string, original: string): Promise<boolean> => {
    if (original === 'definePageData') return true;
    const target = await appModule(ctx, source, file);
    return target !== null && exportsDefiner(ctx, target, original, trail);
  };
  /** What a name of this module stands for. */
  const local = async (id: string, seen = new Set<string>()): Promise<boolean> => {
    if (seen.has(id)) return false;
    seen.add(id);
    for (const s of body) {
      if (s.type === 'ImportDeclaration' && s.importKind !== 'type') {
        const spec = (s.specifiers as SyntaxNode[]).find(x => x.local.name === id);
        if (spec?.type === 'ImportSpecifier') return from(s.source.value, nameOf(spec.imported));
        if (spec?.type === 'ImportDefaultSpecifier') return from(s.source.value, 'default');
      }
      const decl = s.declaration ?? s;
      if (decl.type !== 'VariableDeclaration') continue;
      const init = unwrap((decl.declarations as SyntaxNode[]).find(d => d.id.name === id)?.init);
      if (init?.type === 'Identifier') return local(init.name, seen);
      if (init?.type === 'MemberExpression' && !init.computed) return init.property.name === 'definePageData';
    }
    return false;
  };

  for (const s of body) {
    if (s.exportKind === 'type') continue;
    if (s.type === 'ExportDefaultDeclaration' && name === 'default') {
      const value = unwrap(s.declaration);
      return value?.type === 'Identifier' && local(value.name);
    }
    if (s.type !== 'ExportNamedDeclaration') continue;
    if (s.declaration?.type === 'VariableDeclaration') {
      if ((s.declaration.declarations as SyntaxNode[]).some(d => d.id.name === name)) return local(name);
      continue;
    }
    const spec = (s.specifiers as SyntaxNode[]).find(x => nameOf(x.exported) === name);
    if (spec) return s.source ? from(s.source.value, nameOf(spec.local)) : local(nameOf(spec.local));
  }
  for (const s of body) {
    if (s.type === 'ExportAllDeclaration' && !s.exported && s.exportKind !== 'type' && (await from(s.source.value, name))) {
      return true;
    }
  }
  return false;
}

/** Names that a module takes from others, by import or by re-export. */
function importedNames(code: string): Array<{ name: string; source: string }> {
  const out: Array<{ name: string; source: string }> = [];
  const program = parseSource(code, 'module.js');
  for (const s of program.body as SyntaxNode[]) {
    if (!s.source || !s.specifiers) continue;
    for (const spec of s.specifiers as SyntaxNode[]) {
      if (spec.type === 'ImportNamespaceSpecifier') {
        for (const name of membersOf(spec.local.name, program)) out.push({ name, source: s.source.value });
        continue;
      }
      if (spec.type === 'ImportDefaultSpecifier') continue;
      const from = s.type === 'ImportDeclaration' ? spec.imported : spec.local;
      if (from) out.push({ name: from.name ?? from.value, source: s.source.value });
    }
  }
  return out;
}

/** Every `name.member` in the code. */
function membersOf(name: string, node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) for (const n of node) membersOf(name, n, out);
  else if (typeof node === 'object' && node !== null) {
    const n = node as SyntaxNode;
    if (n.type === 'MemberExpression' && n.object.name === name && !n.computed) out.push(n.property.name);
    for (const key in n) if (typeof n[key] === 'object') membersOf(name, n[key], out);
  }
  return out;
}

/** True when an import specifier can name the file. The graph has no pairs. */
function sameModule(source: string, file: string): boolean {
  const stem = (path: string): string => path.split('/').pop()!.replace(/\.[cm]?[jt]sx?$/, '');
  return stem(source) === stem(file) || stem(file) === 'index';
}

/** Lines in the list of code that is left out. */
const LISTED = 12;

/** Litro's own modules are in every client build anyway. */
const isLitro = (source: string): boolean => /^@beatzball\/litro(?:-router)?(?:\/|$)/.test(source);

/** How the page imports a module that stays. */
function specifierOf({ file, via }: KeptModule, page: string): string {
  // A package by its name. Anything else relative to the page, because a
  // source map would publish an absolute path.
  if (inNodeModules(file) && !via.source.startsWith('.')) return via.source;
  const rel = relative(dirname(page), file);
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/** The plugin that owns a build, when more than one copy is configured. */
const owners = new WeakMap<ResolvedConfig, object>();

export function litroServerExportsPlugin(): Plugin {
  const self = {};
  let config: ResolvedConfig;
  let active = false;
  let pages = new Set<string>();
  /** Modules that a page re-exports → the names in them that are server code. */
  const behindPages = new Map<string, Set<string>>();
  /** File → the exported names it lost, and those it still has. */
  const removed = new Map<string, { gone: string[]; left: string[] }>();
  /** Code that ran on load and is gone → the file it was in, if not a page's own. */
  const leftOut = new Map<string, string | null>();
  const packages = new Map<string, Promise<boolean>>();
  /** `name file` → whether that export is `definePageData`. */
  const aliases = new Map<string, Promise<boolean>>();

  const shown = (file: string): string => {
    const rel = relative(config.root, file);
    return rel.startsWith('..') ? file : rel;
  };

  /** `loader` and `litro.loader`: calls in the file that stand for `definePageData`. */
  const definersIn = async (ctx: Context, source: string, file: string): Promise<Set<string>> => {
    const found = new Set<string>();
    let program: SyntaxNode;
    try {
      program = parseSource(source, file);
    } catch {
      return found; // the bundler, or `stripServerCode`, reports it
    }
    for (const call of importedCalls(program)) {
      if (found.has(call.callee)) continue;
      const target = await appModule(ctx, call.source, file);
      if (!target || inNodeModules(target)) continue;
      const key = `${call.name} ${target}`;
      if (!aliases.has(key)) aliases.set(key, exportsDefiner(ctx, target, call.name));
      if (await aliases.get(key)) found.add(call.callee);
    }
    return found;
  };

  return {
    name: SERVER_EXPORTS_PLUGIN,
    apply: 'build',

    configResolved(resolved) {
      config = resolved;
      if (!owners.has(resolved)) owners.set(resolved, self);
      active = owners.get(resolved) === self && !resolved.build.ssr;
    },

    async buildStart() {
      if (!active) return;
      const ctx = this as unknown as Context;
      for (const map of [removed, behindPages, leftOut, packages, aliases]) map.clear();
      pages = new Set(await Promise.all((await scanPageFiles(config.root)).map(realFile)));
      const queue = [...pages];
      for (const file of queue) {
        const parsed = await parseFile(file);
        if (!parsed) continue; // `load` reports it
        const names = behindPages.get(file);
        for (const [source, found] of pageSources(parsed.program, n => (names ?? SERVER_EXPORTS).has(n))) {
          const target = await appModule(ctx, source, file);
          if (!target || pages.has(target) || inNodeModules(target)) continue;
          const known = behindPages.get(target) ?? new Set();
          const before = known.size;
          for (const name of found) known.add(name);
          behindPages.set(target, known);
          if (known.size > before) queue.push(target);
        }
      }
    },

    load: {
      order: 'pre',
      filter: { id: SCRIPT_ID },
      async handler(id) {
        // The filter is for speed. Vite 5 does not know it and sends every id.
        if (!active || id.startsWith('\0') || !SCRIPT_ID.test(id) || FILE_QUERY.test(id)) return null;
        const file = normalize(id.split('?')[0]!);
        const isPage = pages.has(file);
        if (!isPage && inNodeModules(file)) return null;

        const ctx = this as unknown as Context;
        let source: string;
        try {
          source = await readFile(file, 'utf-8');
        } catch {
          return null; // another plugin's virtual module
        }
        const serverNames = behindPages.get(file);
        source = source.replace(/^\uFEFF/, '');
        const definers = await definersIn(ctx, source, file);
        if (!isPage && !serverNames && definers.size === 0 && !source.includes('definePageData')) return null;

        let result;
        try {
          result = stripServerCode(source, { filename: shown(file), isPage, serverNames, definers });
        } catch (error) {
          if (error instanceof ServerCodeInBrowserError) return ctx.error(`[litro] ${error.message}`);
          return ctx.error(`[litro] ${shown(file)}: could not read the file. ${(error as Error).message}`);
        }
        if (!result) return null;

        for (const warning of result.warnings) ctx.warn(`[litro] ${warning}`);
        removed.set(file, { gone: result.removedExports, left: result.keptExports });
        for (const e of result.removedEffects) leftOut.set(`${shown(file)}:${lineOf(source, e.offset)} ${e.text}`, null);

        const behind = await lookBehind(ctx, result.removedImports, file, f => pages.has(f), shown, packages);
        for (const e of behind.effects) leftOut.set(e.text, e.file);
        const direct = new Set<string | null>();
        if (behind.kept.some(k => !k.expected)) {
          const gone = new Set(result.removedImports.map(r => r.source));
          for (const s of staticSources(parseSource(source, file))) {
            if (!gone.has(s.source)) direct.add((await ctx.resolve(s.source, file))?.id.split('?')[0] ?? null);
          }
        }
        const kept = behind.kept.filter(k => !k.expected && !direct.has(k.file)).map(k => shown(k.file));
        if (kept.length > 0) {
          ctx.warn(
            `[litro] ${shown(file)}: only server code uses the import that leads to ${kept.join(', ')}, but loading it ` +
              `registers an element or adds a style sheet. So it stays in the browser build, with everything it ` +
              `imports, and anyone can read it there. If the page needs it, import it directly (import './x.js'). If ` +
              `it is server code, move the registration or the style sheet to a module of its own.`,
          );
        }

        // Each kept module takes the place of the import that led to it, so
        // the modules still run in the same order and no line number changes.
        let code = result.code;
        for (const via of [...result.removedImports].sort((a, b) => b.at - a.at)) {
          const text = behind.kept
            .filter(k => k.via === via)
            .map(k => `import ${JSON.stringify(specifierOf(k, file))};`)
            .join('');
          code = code.slice(0, via.at) + text + code.slice(via.at);
        }
        return { code, map: null };
      },
    },

    buildEnd(error) {
      if (!active || error) return;
      const ctx = this as unknown as Context & {
        getModuleIds(): Iterable<string>;
        getModuleInfo(id: string): { code: string | null; importedIds: readonly string[] } | null;
      };
      // Without this the bundler says only that the name is not exported.
      for (const id of ctx.getModuleIds()) {
        const info = ctx.getModuleInfo(id);
        if (!info?.code || !info.importedIds.some(i => removed.has(normalize(i)))) continue;
        for (const { name, source } of importedNames(info.code)) {
          for (const file of info.importedIds.map(i => normalize(i))) {
            const names = removed.get(file);
            if (!names || !sameModule(source, file)) continue;
            // After an `export * from`, a name that is not there may be one of its names.
            if (!names.gone.includes(name) && !(names.gone.includes('*') && !names.left.includes(name))) continue;
            ctx.error(
              `[litro] ${shown(normalize(id))} imports "${name}" from ${shown(file)}, but the browser build ` +
                `removes it there, because the browser part of that file does not use it. Move "${name}" to a module ` +
                `of its own and import it from both.`,
            );
          }
        }
      }

      // A module that other browser code imports still runs.
      const present = new Set([...ctx.getModuleIds()].map(id => normalize(id.split('?')[0]!)));
      const texts = [...leftOut].filter(([, file]) => file === null || !present.has(file)).map(([text]) => text);
      if (texts.length > 0) {
        ctx.warn(
          `[litro] The browser build leaves out this code that runs on load, because only server code uses it:\n` +
            texts.slice(0, LISTED).map(t => `  ${t}\n`).join('') +
            (texts.length > LISTED ? `  and ${texts.length - LISTED} more\n` : '') +
            `If the browser needs one of them, put it in a module and import that in the page with import './x.js'.`,
        );
      }
    },

    generateBundle(_options, bundle) {
      if (!active) return;
      // A last look at what was written. The analysis cannot see a fetcher
      // that sits inside an object, a class or a function. The definition of
      // `definePageData` may be there without one, so this looks for calls.
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const [id, { code }] of Object.entries(chunk.modules)) {
          if (!code?.includes('definePageData') || fetcherCalls(parseSource(code, 'module.js')).length === 0) continue;
          this.error(
            `[litro] ${shown(normalize(id.split('?')[0]!))} calls definePageData() in a place that Litro cannot remove from ` +
              `the browser build, so the source of the fetcher would be public. Export the result from the page as ` +
              `\`pageData\`, or set it to a top-level constant.`,
          );
        }
      }
    },
  };
}

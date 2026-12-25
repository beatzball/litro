/**
 * client-preloads.ts — which client files each page needs first.
 *
 * A page load used to be a chain: the HTML names `app.js`, `app.js` names the
 * next chunk, that one names the router, and the router names the page's
 * chunks. The browser learned each name only after the file before it had
 * arrived. The server knows the route, so the page shell can name them all.
 *
 * Like the entry version (app-version.ts), the lists are read from the built
 * files: `litro build` runs `vite build` before `nitro build`. Nothing has to
 * be set in `vite.config.ts`, and no extra file is published.
 *
 * What is listed
 * ──────────────
 * - What the entry imports statically, and what it always loads at startup:
 *   for a Lit app that is `void import('./app-main.js')` (BUILD-009).
 * - The router. `<litro-outlet>` loads it with an `import()` in a lifecycle
 *   method, on every page.
 * - What the matched page's own `import()` in the route table reaches.
 *
 * Any other `import()` is left out. The app may never run it.
 *
 * A preload fetches a module and does not run it, so the order in which
 * modules are evaluated does not change.
 */

import { readFile } from 'node:fs/promises';
import { init, parse as lexModule } from 'es-module-lexer';
import { dirname, join } from 'pathe';
import { parseAst } from 'vite';
import { LITRO_PRELOADS_GLOBAL, type ClientPreloads } from '../runtime/preloads.js';

const ENTRY = 'app.js';
/** The export that tells the router's chunk apart. A namespace keeps its names. */
const ROUTER_EXPORT = 'LitroRouter';

interface AstNode {
  type: string;
  // Read by name across many node types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

const isNode = (v: unknown): v is AstNode =>
  typeof v === 'object' && v !== null && typeof (v as AstNode).type === 'string';

/** The text of a string literal. A minifier may write it as a template. */
function stringValue(node: AstNode | undefined): string | undefined {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return undefined;
}

/** Calls `visit` for the node and everything below it until it returns true. */
function walk(node: unknown, visit: (n: AstNode) => boolean | void): void {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
    return;
  }
  if (!isNode(node) || visit(node)) return;
  for (const key in node) if (typeof node[key] === 'object') walk(node[key], visit);
}

function importsBelow(node: unknown): string[] {
  const found: string[] = [];
  walk(node, n => {
    if (n.type !== 'ImportExpression') return;
    const source = stringValue(n.source);
    if (source !== undefined) found.push(source);
  });
  return found;
}

/**
 * `import()` calls that run whenever the module does: a statement of its own,
 * bare or inside the bundler's preload helper, `e(() => import('./x.js'), [])`.
 */
export function startupImports(program: AstNode): string[] {
  const found: string[] = [];
  const read = (expression: AstNode): void => {
    let node = expression;
    while (node.type === 'UnaryExpression' || node.type === 'AwaitExpression' || node.type === 'ParenthesizedExpression') {
      node = node.argument ?? node.expression;
    }
    if (node.type === 'SequenceExpression') {
      node.expressions.forEach(read);
    } else if (node.type === 'ImportExpression') {
      found.push(...importsBelow(node));
    } else if (node.type === 'CallExpression') {
      const callee = node.callee;
      if (callee.type === 'MemberExpression') read(callee.object); // import('./x.js').then(...)
      else if (callee.type === 'Identifier' && node.arguments[0]?.type === 'ArrowFunctionExpression') {
        const body = node.arguments[0].body;
        if (body.type !== 'BlockStatement') read(body);
      }
    }
  };
  for (const s of program.body as AstNode[]) if (s.type === 'ExpressionStatement') read(s.expression);
  return found;
}

/**
 * The route table that `plugins/pages.ts` writes, found in a built chunk by
 * its shape: `{ path, action, component }`. No minifier renames those keys.
 * Returns component tag → what its action imports.
 */
export function routeImports(program: AstNode): Map<string, string[]> {
  const routes = new Map<string, string[]>();
  walk(program, n => {
    if (n.type !== 'ObjectExpression') return;
    const field = (name: string): AstNode | undefined =>
      n.properties.find((p: AstNode) => p.type === 'Property' && !p.computed && (p.key.name ?? p.key.value) === name)?.value;
    const component = stringValue(field('component'));
    const action = field('action');
    if (component === undefined || stringValue(field('path')) === undefined || !action) return;
    const imports = importsBelow(action);
    if (imports.length > 0) routes.set(component, imports);
    return true;
  });
  return routes;
}

/**
 * Reads the preload lists from a finished client build. Every name is a path
 * relative to `clientDir`. Returns null when there is nothing to list, or
 * when a file in the chain cannot be read.
 */
export async function computeClientPreloads(clientDir: string): Promise<ClientPreloads | null> {
  await init;
  const sources = new Map<string, string>();
  const read = async (file: string): Promise<string> => {
    let code = sources.get(file);
    if (code === undefined) {
      code = await readFile(join(clientDir, file), 'utf-8');
      sources.set(file, code);
    }
    return code;
  };
  const target = (from: string, specifier: string): string | null => {
    if (!/^\.\.?\//.test(specifier)) return null; // another origin, or an import map
    const file = join(dirname(from), specifier.split(/[?#]/)[0]!);
    return file.startsWith('../') || !/\.m?js$/.test(file) ? null : file;
  };
  /** The file and everything it imports statically, itself first. */
  const closure = async (file: string, into: Set<string>): Promise<Set<string>> => {
    if (into.has(file)) return into;
    into.add(file);
    const code = await read(file);
    for (const i of lexModule(code, file)[0]) {
      const next = i.d === -1 && i.n !== undefined ? target(file, i.n) : null;
      if (next) await closure(next, into);
    }
    return into;
  };

  try {
    const entry = await closure(ENTRY, new Set());
    for (const specifier of startupImports(parseAst(await read(ENTRY)) as unknown as AstNode)) {
      const file = target(ENTRY, specifier);
      if (file) await closure(file, entry);
    }

    for (const file of [...entry]) {
      const code = await read(file);
      if (!code.includes(ROUTER_EXPORT)) continue;
      for (const specifier of importsBelow(parseAst(code))) {
        const chunk = target(file, specifier);
        if (!chunk || entry.has(chunk)) continue;
        // Most of these imports are not the router. One that cannot be read
        // is no reason to give up the lists.
        const text = await read(chunk).catch(() => '');
        if (lexModule(text, chunk)[1].some(e => e.n === ROUTER_EXPORT)) await closure(chunk, entry);
      }
    }

    const pages: Record<string, string[]> = {};
    for (const file of [...entry]) {
      const code = await read(file);
      if (!/\bcomponent\b/.test(code) || !/\baction\b/.test(code)) continue;
      for (const [tag, specifiers] of routeImports(parseAst(code) as unknown as AstNode)) {
        const own = new Set<string>();
        for (const s of specifiers) {
          const chunk = target(file, s);
          if (chunk) await closure(chunk, own);
        }
        pages[tag] = [...own].filter(f => !entry.has(f));
      }
    }
    // The shell's own <script> loads the entry, under its versioned URL.
    entry.delete(ENTRY);
    if (entry.size === 0 && Object.keys(pages).length === 0) return null;
    return { entry: [...entry], pages };
  } catch {
    return null;
  }
}

/** The page manifest statement for the lists. '' for none. */
export function clientPreloadsStatement(preloads: ClientPreloads | null): string {
  if (!preloads) return '';
  return `\nglobalThis[${JSON.stringify(LITRO_PRELOADS_GLOBAL)}] = ${JSON.stringify(preloads)};\n`;
}

/**
 * Removes a page's server-only code from the source the browser build reads.
 *
 * A page file holds two programs. The component runs in the browser. The
 * `pageData` fetcher, `generateRoutes()` and `routeMeta` run on the server.
 * The router loads the page with a dynamic `import()`, and a bundler keeps
 * every export of a module that is imported that way, so without this step
 * the server half ships as well, with everything it imports.
 *
 * This module is the analysis: source text in, source text out. It has no
 * bundler in it. `server-exports.ts` is the Vite plugin that applies it.
 *
 * What is removed
 * ───────────────
 * 1. Every export of a page but the default one, in every form: a declaration,
 *    a specifier (`export { x as pageData }`), a re-export from another
 *    module. The router reads only the default export. An export that the
 *    component itself uses stays, and so does one that registers an element.
 * 2. Any top-level constant set to a `definePageData(...)` call, under any
 *    name and in any app module, because a fetcher is server code wherever
 *    it is written.
 * 3. Top-level code that ONLY the removed code used: helpers, constants,
 *    imports.
 *
 * What is kept
 * ────────────
 * Everything the component can reach, and everything that runs for its side
 * effects: bare imports, `customElements.define(...)`, decorated classes. A
 * helper that both halves use is browser code.
 *
 * When the browser half reads the server half
 * ───────────────────────────────────────────
 * - `routeMeta` stays. It is the page's title and head tags, which are in the
 *   HTML already, and reading `routeMeta.title` in a component is reasonable.
 * - `pageData`, `generateRoutes` and any `definePageData()` constant stop the
 *   build. Keeping them would publish the fetcher. Dropping them would leave
 *   a component that throws in the browser.
 *
 * Removed text is blanked and its line breaks stay, so every line that is
 * left keeps its number. The result is handed to the bundler as the ORIGINAL
 * source, so a source map cannot hold the removed code either.
 */

import { parseAst } from 'vite';
import { freeNames, patternNames, type SyntaxNode } from './free-names.js';
import { loadEffects, ownNames, registersElement, unwrap, type LoadEffect } from './load-effects.js';

/** Page exports that only the server reads. */
export const SERVER_EXPORTS: ReadonlySet<string> = new Set(['pageData', 'generateRoutes', 'routeMeta']);

/** The one server export that browser code may read. */
const READABLE_IN_BROWSER = 'routeMeta';

export interface StripOptions {
  /** File name, for the parser's language choice and for messages. */
  filename: string;
  /** True for a file under `pages/`: the browser needs its default export only. */
  isPage: boolean;
  /**
   * For a module that a page re-exports: the names in it that are server
   * code. Its other exports stay, because browser code may import them. In
   * any other module only `definePageData()` constants are server code: an
   * unrelated module may have its own export called `routeMeta`.
   */
  serverNames?: ReadonlySet<string>;
  /**
   * Calls that stand for `definePageData` although the module imports it under
   * a name of the app's own: `loader`, or `litro.loader`.
   */
  definers?: ReadonlySet<string>;
}

export interface RemovedImport {
  source: string;
  /** Where the statement was, as an offset in the new code. */
  at: number;
  /** True when a page only passed it on: `export { Card } from './card.js'`. */
  reExport: boolean;
}

export interface StripResult {
  code: string;
  /** Imports and re-exports that are gone completely. */
  removedImports: RemovedImport[];
  /** Exported names that are gone. `*` stands for an `export * from`. */
  removedExports: string[];
  /** Exported names that are left. */
  keptExports: string[];
  /** Removed code that would have run when the module loads. */
  removedEffects: LoadEffect[];
  /** Things the author should know. Each is one sentence. */
  warnings: string[];
}

/** An error the author has to fix. Its message is complete. */
export class ServerCodeInBrowserError extends Error {}

/** One top-level thing that can be kept or removed on its own. */
interface Unit {
  /** Module-level names it declares. */
  names: string[];
  /** Module-level names it reads. */
  refs: Map<string, number>;
  /** Names it is exported under. */
  exportedAs: string[];
  /** The browser needs it whatever else is kept. */
  root: boolean;
  /** Set when it must be kept only if this name is kept. */
  onlyWith?: string;
  /** Server code by definition. */
  server: boolean;
  /** An export of a page that the router does not read. */
  extra: boolean;
  /** A statement that runs, not a declaration. */
  isStatement: boolean;
  isImport: boolean;
  /** The statement it belongs to, and its slot in that statement's list. */
  statement: SyntaxNode;
  item?: SyntaxNode;
}

const nameOf = (n: SyntaxNode): string => n.name ?? n.value;

/** The variable at the start of `a.b.c()`, `a.b = 1` or `await a.b()`. */
function receiver(expression: SyntaxNode | null | undefined): { name: string; method: string } | null {
  let node = unwrap(expression);
  if (node?.type === 'AwaitExpression' || (node?.type === 'UnaryExpression' && node.operator === 'void')) {
    node = unwrap(node.argument);
  }
  if (node?.type === 'ChainExpression') node = unwrap(node.expression);
  if (node?.type === 'CallExpression') node = unwrap(node.callee);
  else if (node?.type === 'AssignmentExpression') node = unwrap(node.left);
  else return null;
  if (node?.type !== 'MemberExpression') return null;
  const method = node.computed ? '' : nameOf(node.property);
  while (node && (node.type === 'MemberExpression' || node.type === 'CallExpression')) {
    node = unwrap(node.type === 'MemberExpression' ? node.object : node.callee);
  }
  return node?.type === 'Identifier' ? { name: node.name, method } : null;
}

/** True when running the initializer can do nothing but make a value. */
function isInert(init: SyntaxNode | null | undefined): boolean {
  const node = unwrap(init);
  if (!node) return true;
  switch (node.type) {
    case 'Literal':
    case 'Identifier':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      return true;
    case 'TemplateLiteral':
      return node.expressions.every(isInert);
    case 'UnaryExpression':
      return isInert(node.argument);
    case 'BinaryExpression':
      return isInert(node.left) && isInert(node.right);
    case 'ArrayExpression':
      return node.elements.every((e: SyntaxNode | null) => e?.type !== 'SpreadElement' && isInert(e));
    case 'ObjectExpression':
      return node.properties.every((p: SyntaxNode) => p.type === 'Property' && !p.computed && isInert(p.value));
    default:
      return false;
  }
}

function lang(filename: string): 'ts' | 'tsx' | 'js' | 'jsx' {
  const ext = filename.match(/\.([cm]?[jt]sx?)$/)?.[1] ?? 'ts';
  if (ext === 'tsx') return 'tsx';
  // JSX syntax is legal in a plain .js file that a page re-exports.
  return ext.endsWith('ts') ? 'ts' : 'jsx';
}

/** Parses TypeScript or JavaScript source. Throws on a syntax error. */
export function parseSource(code: string, filename: string): SyntaxNode {
  return parseAst(code, { lang: lang(filename), sourceType: 'module' }, filename) as unknown as SyntaxNode;
}

/** `file:line` of an offset. */
function at(code: string, offset: number, filename: string): string {
  return `${filename}:${code.slice(0, offset).split('\n').length}`;
}

/**
 * Imported functions that a top-level constant is set to a call of, with the
 * module and the name they come from. One of them may be `definePageData`
 * under another name, which only the other module can tell.
 */
export function importedCalls(program: SyntaxNode): Array<{ callee: string; source: string; name: string }> {
  const imported = new Map<string, { source: string; name: string | null }>();
  for (const s of program.body as SyntaxNode[]) {
    if (s.type !== 'ImportDeclaration' || s.importKind === 'type') continue;
    for (const spec of s.specifiers as SyntaxNode[]) {
      const name =
        spec.type === 'ImportNamespaceSpecifier' ? null : spec.type === 'ImportDefaultSpecifier' ? 'default' : nameOf(spec.imported);
      imported.set(spec.local.name, { source: s.source.value, name });
    }
  }
  const out: Array<{ callee: string; source: string; name: string }> = [];
  for (const s of program.body as SyntaxNode[]) {
    const decl = s.declaration ?? s;
    if (decl.type !== 'VariableDeclaration') continue;
    for (const d of decl.declarations as SyntaxNode[]) {
      const call = unwrap(d.init);
      const callee = call?.type === 'CallExpression' ? calleeName(call) : null;
      const from = callee && imported.get(callee.split('.')[0]!);
      if (!from) continue;
      const member = callee.split('.')[1];
      if (from.name === null && member) out.push({ callee, source: from.source, name: member });
      if (from.name !== null && !member) out.push({ callee, source: from.source, name: from.name });
    }
  }
  return out;
}

/** `loader` or `litro.loader`; null for any other callee. */
function calleeName(call: SyntaxNode): string | null {
  const callee = unwrap(call.callee);
  if (callee?.type === 'Identifier') return callee.name;
  const object = callee?.type === 'MemberExpression' && !callee.computed ? unwrap(callee.object) : null;
  return object?.type === 'Identifier' ? `${object.name}.${callee!.property.name}` : null;
}

/**
 * Splits the module into units, in source order.
 */
function readUnits(program: SyntaxNode, { isPage, serverNames, definers: known }: StripOptions): Unit[] {
  const units: Unit[] = [];
  const add = (statement: SyntaxNode, u: Partial<Unit>): void => {
    units.push({
      names: [],
      refs: new Map(),
      exportedAs: [],
      root: false,
      server: false,
      extra: isPage && !u.server && (u.exportedAs ?? []).length > 0 && !u.exportedAs!.includes('default'),
      isStatement: false,
      isImport: false,
      statement,
      ...u,
    });
  };

  // Local names of `definePageData`, and of an import that may hold it.
  const definers = new Set<string>(known);
  const holders = new Set<string>();
  for (const s of program.body as SyntaxNode[]) {
    if (s.type === 'ImportDeclaration') {
      for (const spec of s.specifiers) {
        if (spec.type === 'ImportSpecifier' && nameOf(spec.imported) === 'definePageData') definers.add(spec.local.name);
        else holders.add(spec.local.name);
      }
    }
    // `const loader = definePageData;`
    const decl = s.declaration ?? s;
    if (decl.type !== 'VariableDeclaration') continue;
    for (const d of decl.declarations as SyntaxNode[]) {
      const init = unwrap(d.init);
      if (d.id.type === 'Identifier' && init?.type === 'Identifier' && definers.has(init.name)) definers.add(d.id.name);
    }
  }
  const isFetcher = (init: SyntaxNode | null | undefined): boolean => {
    const call = unwrap(init);
    const callee = call?.type === 'CallExpression' ? calleeName(call) : null;
    if (!callee) return false;
    const [object, member] = callee.split('.');
    return definers.has(callee) || (member === 'definePageData' && holders.has(object!));
  };
  const isServerName = (name: string): boolean => (isPage ? SERVER_EXPORTS : serverNames)?.has(name) ?? false;

  const addDeclaration = (statement: SyntaxNode, decl: SyntaxNode, exported: boolean): void => {
    if (decl.type === 'VariableDeclaration') {
      if (decl.declare) return;
      for (const d of decl.declarations as SyntaxNode[]) {
        const names = patternNames(d.id);
        const refs = freeNames(d.init);
        for (const [n, o] of freeNames(d.id)) if (!names.includes(n)) refs.set(n, o);
        const call = receiver(d.init);
        add(statement, {
          item: d,
          names,
          refs,
          exportedAs: exported ? names : [],
          server: isFetcher(d.init) || (exported && names.some(isServerName)),
          // `const off = db.on(...)`, never read: it is there for its effect.
          root: !isInert(d.init),
          onlyWith: call?.name,
        });
      }
      return;
    }
    if (decl.type === 'FunctionDeclaration' || decl.type === 'TSDeclareFunction') {
      if (decl.declare) return;
      const name = decl.id.name;
      add(statement, {
        names: [name],
        refs: decl.type === 'FunctionDeclaration' ? freeNames(decl) : new Map(),
        exportedAs: exported ? [name] : [],
        server: exported && isServerName(name),
      });
      return;
    }
    if (decl.type === 'ClassDeclaration') {
      if (decl.declare) return;
      const name = decl.id.name;
      add(statement, {
        names: [name],
        refs: freeNames(decl),
        exportedAs: exported ? [name] : [],
        server: exported && isServerName(name),
        // A decorator registers the element; a static block runs.
        root:
          decl.decorators?.length > 0 ||
          decl.body.body.some((m: SyntaxNode) => m.type === 'StaticBlock') ||
          registersElement(decl),
      });
      return;
    }
    if (decl.type === 'TSEnumDeclaration' || decl.type === 'TSModuleDeclaration') {
      if (decl.declare || !decl.id?.name) return;
      add(statement, {
        names: [decl.id.name],
        refs: freeNames(decl),
        exportedAs: exported ? [decl.id.name] : [],
        root: decl.type === 'TSModuleDeclaration',
      });
    }
    // Interfaces and type aliases have no runtime code.
  };

  for (const s of program.body as SyntaxNode[]) {
    switch (s.type) {
      case 'ImportDeclaration':
        if (s.importKind === 'type') break;
        add(s, {
          isImport: true,
          names: s.specifiers.filter((x: SyntaxNode) => x.importKind !== 'type').map((x: SyntaxNode) => x.local.name),
          root: s.specifiers.length === 0,
        });
        break;
      case 'ExportDefaultDeclaration':
        add(s, {
          names: s.declaration.id ? [s.declaration.id.name] : [],
          refs: freeNames(s.declaration),
          exportedAs: ['default'],
          root: true,
        });
        break;
      case 'ExportNamedDeclaration':
        if (s.exportKind === 'type') break;
        if (s.declaration) {
          addDeclaration(s, s.declaration, true);
          break;
        }
        for (const spec of s.specifiers as SyntaxNode[]) {
          if (spec.exportKind === 'type') continue;
          const exported = nameOf(spec.exported);
          add(s, {
            item: spec,
            refs: s.source ? new Map() : new Map([[nameOf(spec.local), spec.start]]),
            exportedAs: [exported],
            server: isServerName(exported) || (!!s.source && isServerName(nameOf(spec.local))),
            root: exported === 'default' || (!!s.source && !isPage),
          });
        }
        break;
      case 'ExportAllDeclaration':
        if (s.exportKind === 'type') break;
        add(s, { root: !isPage, exportedAs: [s.exported ? nameOf(s.exported) : '*'] });
        break;
      case 'VariableDeclaration':
      case 'FunctionDeclaration':
      case 'TSDeclareFunction':
      case 'ClassDeclaration':
      case 'TSEnumDeclaration':
      case 'TSModuleDeclaration':
        addDeclaration(s, s, false);
        break;
      case 'TSImportEqualsDeclaration':
        if (s.importKind !== 'type') add(s, { names: [s.id.name], refs: freeNames(s) });
        break;
      case 'TSInterfaceDeclaration':
      case 'TSTypeAliasDeclaration':
      case 'EmptyStatement':
        break;
      default: {
        // A statement that runs. `db.on(...)` on a constant of this module
        // matters only while something else needs `db`.
        const call = s.type === 'ExpressionStatement' ? receiver(s.expression) : null;
        add(s, {
          refs: freeNames(s),
          root: true,
          isStatement: true,
          onlyWith: call && call.method !== 'define' && call.method !== 'compose' ? call.name : undefined,
        });
      }
    }
  }
  return units;
}

/**
 * Returns the browser's version of a module, or `null` when the module holds
 * no server code.
 */
export function stripServerCode(code: string, options: StripOptions): StripResult | null {
  const { filename } = options;
  const program = parseSource(code, filename);
  const units = readUnits(program, options);
  if (!options.serverNames && !units.some(u => u.server || u.extra)) return null;

  const declaredBy = new Map<string, Unit[]>();
  for (const u of units) {
    for (const n of u.names) {
      const list = declaredBy.get(n);
      if (list) list.push(u); // function overloads
      else declaredBy.set(n, [u]);
    }
  }
  const reach = (from: Iterable<Unit>, into: Set<Unit>): Set<Unit> => {
    const stack = [...from];
    while (stack.length > 0) {
      const u = stack.pop()!;
      if (into.has(u)) continue;
      into.add(u);
      for (const name of u.refs.keys()) stack.push(...(declaredBy.get(name) ?? []));
    }
    return into;
  };

  /** Everything the server half can reach. Only this can be removed. */
  const usedByServer = reach(units.filter(u => u.server || u.extra), new Set());

  // An element that registers itself stays, even when a fetcher reads it: a
  // decorated class, or `export const Card = FASTElement.define(...)`.
  const mayBeElement = (u: Unit): boolean =>
    u.root &&
    ((u.statement.declaration ?? u.statement).type === 'ClassDeclaration' ||
      (u.item?.type === 'VariableDeclarator' && registersElement(u.item.init)));
  const specifierOfServerCode = (u: Unit): boolean =>
    u.item?.type === 'ExportSpecifier' &&
    [...u.refs.keys()].some(n => (declaredBy.get(n) ?? []).some(d => usedByServer.has(d) && !mayBeElement(d)));

  const isRoot = (u: Unit): boolean => {
    if (u.server) return false;
    if (u.isImport || u.isStatement) return u.root;
    if (u.item?.type === 'ExportSpecifier' && !u.root) return !u.extra && !specifierOfServerCode(u);
    if (usedByServer.has(u)) return mayBeElement(u);
    return u.root || u.exportedAs.length > 0;
  };
  // Dropped with its receiver, when that is a constant of this module that
  // only server code reads. An imported object is shared with other modules,
  // so a call on it always stays.
  const waitsFor = (u: Unit): Unit | undefined => {
    if (!u.onlyWith || u.exportedAs.length > 0) return undefined;
    const target = declaredBy.get(u.onlyWith)?.[0];
    if (!target || target.isImport || target.item?.type !== 'VariableDeclarator') return undefined;
    return usedByServer.has(target) ? target : undefined;
  };

  const roots = units.filter(isRoot);
  const live = reach(roots.filter(u => !waitsFor(u)), new Set());
  for (let grew = true; grew; ) {
    grew = false;
    for (const u of roots) {
      const target = waitsFor(u);
      if (target && live.has(target) && !live.has(u)) {
        reach([u], live);
        grew = true;
      }
    }
  }
  // `export { format }` in a page stays while the component uses `format`.
  for (const u of units) {
    if (!u.extra || u.item?.type !== 'ExportSpecifier' || u.statement.source) continue;
    const targets = [...u.refs.keys()].flatMap(n => declaredBy.get(n) ?? []);
    if (targets.length > 0 && targets.every(t => live.has(t))) live.add(u);
  }

  // The browser half reads the server half.
  const warnings: string[] = [];
  for (const u of units) {
    if (!u.server || !live.has(u)) continue;
    const name = u.exportedAs[0] ?? u.names[0]!;
    const reader = units.find(r => live.has(r) && r !== u && u.names.some(n => r.refs.has(n)));
    const offset = reader ? reader.refs.get(u.names.find(n => reader.refs.has(n))!)! : u.statement.start;
    if (u.exportedAs.every(n => n === READABLE_IN_BROWSER) && u.exportedAs.length > 0) continue;
    throw new ServerCodeInBrowserError(
      `${at(code, offset, filename)}: browser code reads "${name}", which is server-only. ` +
        `Its source would be public. ` +
        (name === 'generateRoutes'
          ? 'Call it only from the server.'
          : 'In a component, read the result from `this.serverData` or `getServerData()`. ') +
        (u.names.length > 1 ? 'If the code needs another name from the same declaration, declare the two apart.' : ''),
    );
  }

  // Remove the server half, and dead code that would now read a missing name.
  const cut = new Set(units.filter(u => !live.has(u) && (u.server || usedByServer.has(u))));
  const cutNames = new Set([...cut].flatMap(u => u.names));
  for (let grew = true; grew; ) {
    grew = false;
    for (const u of units) {
      if (cut.has(u) || live.has(u)) continue;
      if ([...u.refs.keys()].some(n => cutNames.has(n))) {
        cut.add(u);
        for (const n of u.names) cutNames.add(n);
        grew = true;
      }
    }
  }

  // Server code that ships only because code on the top level runs with it:
  // `setup(db);`, or `const unused = setup(db)`.
  const runsAlone = (u: Unit): boolean =>
    u.isStatement
      ? !mentionsClass(u, declaredBy)
      : u.item?.type === 'VariableDeclarator' && u.exportedAs.length === 0;
  const withoutThose = reach(roots.filter(u => !runsAlone(u)), new Set());
  for (const u of units) {
    if (!runsAlone(u) || !live.has(u) || withoutThose.has(u)) continue;
    for (const [name, offset] of u.refs) {
      const target = declaredBy.get(name)?.[0];
      if (!target || target === u || !usedByServer.has(target) || withoutThose.has(target)) continue;
      warnings.push(
        `${at(code, offset, filename)}: this top-level code keeps "${name}" in the browser bundle, and ` +
          `otherwise only server code uses it. If it is server code, move it into the function that needs it, ` +
          `or into a module that only server code imports.`,
      );
    }
  }

  if (options.serverNames) warnings.push(...keptForOthers(code, filename, units, live, reach));

  if (cut.size === 0 && warnings.length === 0) return null;
  const own = ownNames(program);
  const usedByFetchers = reach(units.filter(u => u.server || (u.extra && u.names.length > 0)), new Set());
  return {
    ...blank(code, program, units, cut, usedByFetchers),
    removedExports: [...cut].flatMap(u => u.exportedAs),
    keptExports: units.filter(u => !cut.has(u)).flatMap(u => u.exportedAs),
    removedEffects: [...cut]
      .filter(u => !u.isImport && !u.server)
      .flatMap(u => loadEffects(u.isStatement ? u.statement : (u.item?.init ?? classOf(u)), own))
      .sort((a, b) => a.offset - b.offset),
    warnings,
  };
}

/** The class that a unit declares, if it declares one. */
function classOf(u: Unit): SyntaxNode | null {
  const node = u.statement.declaration ?? u.statement;
  return node.type === 'ClassDeclaration' ? node : null;
}

/**
 * Exports of a module behind a page that keep code nothing else there needs.
 * Another browser module may import them, so they cannot be removed.
 */
function keptForOthers(
  code: string,
  filename: string,
  units: Unit[],
  live: Set<Unit>,
  reach: (from: Iterable<Unit>, into: Set<Unit>) => Set<Unit>,
): string[] {
  const needed = reach(
    units.filter(u => live.has(u) && (u.exportedAs.includes('default') || (u.exportedAs.length === 0 && u.root))),
    new Set(),
  );
  const out: string[] = [];
  for (const u of units) {
    if (!live.has(u) || needed.has(u) || u.names.length === 0 || u.exportedAs.length === 0) continue;
    const alone = [...reach([u], new Set())].filter(d => !needed.has(d));
    if (!alone.some(d => d.isImport || (d.item?.type === 'VariableDeclarator' && !isInert(d.item.init)))) continue;
    out.push(
      `${at(code, u.statement.start, filename)}: a page uses this module, so the export "${u.exportedAs[0]}" and what it ` +
        `needs can be in the browser build. If it is server code, move it into a module that only server code imports.`,
    );
  }
  return out;
}

/** `customElements.define('my-el', MyEl)` and the like are browser code. */
function mentionsClass(u: Unit, declaredBy: Map<string, Unit[]>): boolean {
  return [...u.refs.keys()].some(n => {
    const s = declaredBy.get(n)?.[0]?.statement;
    return (s?.declaration ?? s)?.type === 'ClassDeclaration';
  });
}

/** Replaces the removed units with nothing but their line breaks. */
function blank(
  code: string,
  program: SyntaxNode,
  units: Unit[],
  cut: Set<Unit>,
  usedByFetchers: Set<Unit>,
): Pick<StripResult, 'code' | 'removedImports'> {
  const edits: Array<{ start: number; end: number; text: string; statement?: SyntaxNode }> = [];
  const breaks = (start: number, end: number): string => code.slice(start, end).replace(/[^\n]+/g, '');

  const byStatement = new Map<SyntaxNode, Unit[]>();
  for (const u of units) {
    const list = byStatement.get(u.statement);
    if (list) list.push(u);
    else byStatement.set(u.statement, [u]);
  }

  const comments = commentRanges(code, program);
  for (const [statement, own] of byStatement) {
    const removed = own.filter(u => cut.has(u));
    if (removed.length === 0) continue;

    const list: SyntaxNode[] | undefined =
      statement.specifiers?.length > 0 && statement.type === 'ExportNamedDeclaration'
        ? statement.specifiers
        : (statement.declaration ?? statement).declarations;
    const removedItems = new Set(removed.map(u => u.item));
    const keptItems = (list ?? []).filter(i => !removedItems.has(i));

    if (keptItems.length > 0 && list) {
      // `export { Page as default, data as pageData }`, or `const a = 1, b = 2`.
      const start = list[0]!.start;
      const end = list[list.length - 1]!.end;
      edits.push({
        start,
        end,
        text: keptItems.map(i => code.slice(i.start, i.end)).join(', ') +
          breaks(start, end).slice(keptItems.reduce((n, i) => n + breaks(i.start, i.end).length, 0)),
      });
      continue;
    }
    // Its comments go with it: they describe the server code, and a source
    // map would show them.
    let start = statement.start;
    for (let i = comments.length - 1; i >= 0; i--) {
      const c = comments[i]!;
      if (c.end > start) continue;
      const between = code.slice(c.end, start);
      if (between.trim() !== '' || (between.match(/\n/g)?.length ?? 0) > 1) break;
      const line = code.slice(code.lastIndexOf('\n', c.start - 1) + 1, c.start);
      if (line.trim() !== '') break; // trailing comment of the line before
      start = c.start;
    }
    let end = statement.end;
    const trailing = comments.find(c => c.start >= end && /^[ \t]*$/.test(code.slice(end, c.start)));
    if (trailing) end = trailing.end;
    edits.push({ start, end, text: breaks(start, end), statement });
  }

  const keptSources = new Set(units.filter(u => !cut.has(u)).map(u => u.statement.source?.value));
  const removedImports: RemovedImport[] = [];
  let out = '';
  let from = 0;
  for (const e of edits.sort((a, b) => a.start - b.start)) {
    out += code.slice(from, e.start);
    const source = e.statement?.source?.value as string | undefined;
    if (source !== undefined && !keptSources.has(source) && !removedImports.some(r => r.source === source)) {
      const reExport = !units.some(u => u.statement.source?.value === source && usedByFetchers.has(u));
      removedImports.push({ source, at: out.length, reExport });
    }
    out += e.text;
    from = e.end;
  }
  return { code: out + code.slice(from), removedImports };
}

/** Comments that stand between top-level statements. */
function commentRanges(code: string, program: SyntaxNode): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let from = 0;
  const scan = (start: number, end: number): void => {
    const re = /\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
    const text = code.slice(start, end);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      out.push({ start: start + m.index, end: start + m.index + m[0].length });
    }
  };
  for (const s of program.body as SyntaxNode[]) {
    if (s.start > from) scan(from, s.start);
    from = s.end;
  }
  scan(from, code.length);
  return out;
}

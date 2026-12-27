/**
 * Finds calls of `definePageData` that go by another name.
 *
 * An app may give the function a name of its own, in one module or across
 * several: `export { definePageData as loader }`, `const load = litro.definePageData`,
 * `export const api = { load: definePageData }`. Its fetchers are server code
 * all the same. This follows a called name through the app's modules to the
 * thing it stands for. It does not run code: a function that RETURNS
 * `definePageData` is not seen through.
 *
 * Each module is read and parsed once per build, because an app can import
 * many names from one large index file.
 */

import { freeNames, type SyntaxNode } from './free-names.js';
import { unwrap } from './load-effects.js';

const TARGET = 'definePageData';

/** How the search reaches other modules. The plugin supplies it. */
export interface ModuleAccess {
  /** The app module that an import names; null for a package or anything else. */
  resolve(source: string, importer: string): Promise<string | null>;
  parse(file: string): Promise<SyntaxNode | null>;
}

/** What an expression stands for. */
type Meaning =
  | { kind: 'target' }
  | { kind: 'module'; file: string }
  | { kind: 'value'; module: Module; node: SyntaxNode };

/** A name of a module: from an import, or set to (a property of) an expression. */
type Binding =
  | { source: string; name: string | null }
  | { init: SyntaxNode; key?: string };

interface Module {
  file: string;
  bindings: Map<string, Binding>;
  exports: Map<string, Binding>;
  /** Sources of `export * from`. */
  stars: string[];
  edges: Map<string, Promise<string | null>>;
}

const nameOf = (n: SyntaxNode): string => n.name ?? n.value;
const keyOf = (n: SyntaxNode, computed: boolean): string | null =>
  !computed ? nameOf(n) : n.type === 'Literal' && typeof n.value === 'string' ? n.value : null;

function describe(file: string, program: SyntaxNode): Module {
  const bindings = new Map<string, Binding>();
  const exports = new Map<string, Binding>();
  const stars: string[] = [];
  for (const s of program.body as SyntaxNode[]) {
    if (s.importKind === 'type' || s.exportKind === 'type') continue;
    if (s.type === 'ImportDeclaration') {
      for (const spec of s.specifiers as SyntaxNode[]) {
        if (spec.importKind === 'type') continue;
        const name =
          spec.type === 'ImportNamespaceSpecifier' ? null : spec.type === 'ImportDefaultSpecifier' ? 'default' : nameOf(spec.imported);
        bindings.set(spec.local.name, { source: s.source.value, name });
      }
    } else if (s.type === 'ExportAllDeclaration') {
      if (s.exported) exports.set(nameOf(s.exported), { source: s.source.value, name: null });
      else stars.push(s.source.value);
    } else if (s.type === 'ExportDefaultDeclaration') {
      exports.set('default', { init: s.declaration });
    } else if (s.type === 'ExportNamedDeclaration' && !s.declaration) {
      for (const spec of s.specifiers as SyntaxNode[]) {
        if (spec.exportKind === 'type') continue;
        const name = nameOf(spec.local);
        exports.set(nameOf(spec.exported), s.source ? { source: s.source.value, name } : { init: spec.local });
      }
    }
    const decl = s.declaration ?? s;
    const names: string[] = [];
    if (decl.type === 'VariableDeclaration') {
      for (const d of decl.declarations as SyntaxNode[]) {
        if (!d.init) continue;
        if (d.id.type === 'Identifier') {
          bindings.set(d.id.name, { init: d.init });
          names.push(d.id.name);
        } else if (d.id.type === 'ObjectPattern') {
          // `const { definePageData: load } = litro`
          for (const p of d.id.properties as SyntaxNode[]) {
            const target = p.value?.type === 'AssignmentPattern' ? p.value.left : p.value;
            const key = p.type === 'Property' ? keyOf(p.key, p.computed) : null;
            if (key === null || target?.type !== 'Identifier') continue;
            bindings.set(target.name, { init: d.init, key });
            names.push(target.name);
          }
        }
      }
    } else if (s.declaration && s.type === 'ExportNamedDeclaration' && decl.id?.name) {
      exports.set(decl.id.name, { init: decl });
    }
    if (s.type === 'ExportNamedDeclaration') for (const n of names) exports.set(n, bindings.get(n)!);
  }
  return { file, bindings, exports, stars, edges: new Map() };
}

/** The variable at the start of `a.b.c`. */
function rootName(expression: SyntaxNode | null | undefined): string | null {
  let node = unwrap(expression);
  while (node?.type === 'MemberExpression') node = unwrap(node.object);
  return node?.type === 'Identifier' ? node.name : null;
}

/** `definePageData(...)`, `litro.definePageData(...)`, or a call of `import { definePageData as x }`. */
function byItsName(module: Module, call: SyntaxNode): boolean {
  const callee = unwrap(call.callee)!;
  if (callee.type === 'MemberExpression') return keyOf(callee.property, callee.computed) === TARGET;
  const binding = module.bindings.get(callee.name);
  return !!binding && 'name' in binding && binding.name === TARGET;
}

/** A fetcher is a function, or a name that may hold one. */
const mayBeFetcher = (arg: SyntaxNode | null | undefined): boolean =>
  !!arg && !/^(?:Literal|TemplateLiteral|ObjectExpression|ArrayExpression|ClassExpression)$/.test(arg.type);

export class FetcherAliases {
  private modules = new Map<string, Promise<Module | null>>();
  /** `file name` → what that export is. Finished searches only. */
  private known = new Map<string, Meaning | null>();

  constructor(private access: ModuleAccess) {}

  /**
   * Offsets of the calls in the module that make a fetcher under another name.
   * A call that says `definePageData` itself needs no search and is left out.
   */
  async callsIn(file: string, program: SyntaxNode): Promise<Set<number>> {
    const module = describe(file, program);
    const found = new Set<number>();
    for (const statement of program.body as SyntaxNode[]) {
      const calls: SyntaxNode[] = [];
      collectCalls(statement, calls);
      if (calls.length === 0) continue;
      let free: Map<string, number> | undefined;
      for (const call of calls) {
        const root = rootName(call.callee);
        if (!root || !module.bindings.has(root) || byItsName(module, call) || !mayBeFetcher(unwrap(call.arguments[0]))) continue;
        // A parameter or a local variable can have the same name.
        free ??= freeNames(statement.declaration ?? statement);
        if (!free.has(root)) continue;
        if ((await this.meaning(module, call.callee, new Set()))?.kind === 'target') found.add(call.start);
      }
    }
    return found;
  }

  private load(file: string): Promise<Module | null> {
    let module = this.modules.get(file);
    if (!module) {
      module = this.access.parse(file).then(program => program && describe(file, program));
      this.modules.set(file, module);
    }
    return module;
  }

  private resolve(module: Module, source: string): Promise<string | null> {
    let target = module.edges.get(source);
    if (!target) module.edges.set(source, (target = this.access.resolve(source, module.file)));
    return target;
  }

  /** `trail` ends the search when names or modules refer to each other. */
  private async meaning(module: Module, expression: SyntaxNode, trail: Set<unknown>): Promise<Meaning | null> {
    const node = unwrap(expression);
    if (!node) return null;
    if (node.type === 'Identifier') {
      const binding = module.bindings.get(node.name);
      return binding ? this.bound(module, binding, trail) : null;
    }
    if (node.type === 'MemberExpression') {
      const key = keyOf(node.property, node.computed);
      return key === null ? null : this.member(module, node.object, key, trail);
    }
    return { kind: 'value', module, node };
  }

  private async bound(module: Module, binding: Binding, trail: Set<unknown>): Promise<Meaning | null> {
    if (trail.has(binding)) return null;
    trail.add(binding);
    if ('init' in binding) {
      return binding.key === undefined
        ? this.meaning(module, binding.init, trail)
        : this.member(module, binding.init, binding.key, trail);
    }
    if (binding.name === TARGET) return { kind: 'target' };
    const file = await this.resolve(module, binding.source);
    if (!file) return null;
    return binding.name === null ? { kind: 'module', file } : this.exported(file, binding.name, trail);
  }

  private async member(module: Module, object: SyntaxNode, key: string, trail: Set<unknown>): Promise<Meaning | null> {
    if (key === TARGET) return { kind: 'target' };
    const owner = await this.meaning(module, object, trail);
    if (owner?.kind === 'module') return this.exported(owner.file, key, trail);
    if (owner?.kind !== 'value' || owner.node.type !== 'ObjectExpression') return null;
    for (const p of [...(owner.node.properties as SyntaxNode[])].reverse()) {
      if (p.type === 'SpreadElement') {
        const spread = await this.member(owner.module, p.argument, key, new Set(trail));
        if (spread) return spread;
      } else if (keyOf(p.key, p.computed) === key) return this.meaning(owner.module, p.value, trail);
    }
    return null;
  }

  private async exported(file: string, name: string, trail: Set<unknown>): Promise<Meaning | null> {
    const id = `${file} ${name}`;
    if (this.known.has(id)) return this.known.get(id)!;
    if (trail.has(id)) return null;
    const first = trail.size === 0 || ![...trail].some(t => typeof t === 'string');
    trail.add(id);
    const module = await this.load(file);
    if (!module) return null;
    let found: Meaning | null = null;
    const own = module.exports.get(name);
    if (own) found = await this.bound(module, own, trail);
    else if (name !== 'default') {
      for (const source of module.stars) {
        // `export * from '@beatzball/litro'` passes the function on by its own name.
        const target = await this.resolve(module, source);
        if (target) found = await this.exported(target, name, trail);
        if (found) break;
      }
    }
    // Inside a circle an answer can depend on where the search began.
    if (first || found) this.known.set(id, found);
    return found;
  }
}

function collectCalls(node: unknown, out: SyntaxNode[]): void {
  if (Array.isArray(node)) {
    for (const n of node) collectCalls(n, out);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const n = node as SyntaxNode;
  if (n.type === 'CallExpression') out.push(n);
  for (const key in n) if (typeof n[key] === 'object') collectCalls(n[key], out);
}

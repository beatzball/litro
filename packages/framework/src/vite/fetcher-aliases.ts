/**
 * Finds calls of `definePageData` that go by another name.
 *
 * An app may give the function a name of its own, in one module or across
 * several: `export { definePageData as loader }`, `const load = litro.definePageData`,
 * `export const api = { load: definePageData }`. Its fetchers are server code
 * all the same. This follows a called name through the app's modules to the
 * thing it stands for. It does not run code, so it cannot follow every form.
 * `givesAnotherName` finds the place where the other name begins, whatever
 * happens to it after that, and the build prints a warning for it.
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

/** The calls that `strip-server-code.ts` knows by itself: `definePageData(...)` and `litro.definePageData(...)`. */
function byItsName(module: Module, call: SyntaxNode): boolean {
  const callee = unwrap(call.callee)!;
  if (callee.type === 'MemberExpression') {
    const object = unwrap(callee.object);
    const holder = object?.type === 'Identifier' ? module.bindings.get(object.name) : undefined;
    return !callee.computed && callee.property.name === TARGET && !!holder && 'source' in holder;
  }
  const binding = module.bindings.get(callee.name);
  return !!binding && 'name' in binding && binding.name === TARGET;
}

/** A fetcher is a function, or a name that may hold one. */
const mayBeFetcher = (arg: SyntaxNode | null | undefined): boolean =>
  !!arg && !/^(?:Literal|TemplateLiteral|ObjectExpression|ArrayExpression|ClassExpression)$/.test(arg.type);

export class FetcherAliases {
  private modules = new Map<string, Promise<Module | null>>();
  /** Object literal → property → what it is. Objects can spread each other many times. */
  private properties = new Map<SyntaxNode, Map<string, Meaning | null>>();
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
    const scopes = new Map<SyntaxNode, Map<string, number>>();
    const free = (scope: SyntaxNode): Map<string, number> => {
      if (!scopes.has(scope)) scopes.set(scope, freeNames(scope));
      return scopes.get(scope)!;
    };
    for (const statement of program.body as SyntaxNode[]) {
      const calls: Array<{ call: SyntaxNode; inside: SyntaxNode[] }> = [];
      collectCalls(statement, [statement.declaration ?? statement], calls);
      for (const { call, inside } of calls) {
        const root = rootName(call.callee);
        if (!root || !module.bindings.has(root) || byItsName(module, call) || !mayBeFetcher(unwrap(call.arguments[0]))) continue;
        // A parameter or a local variable can have the same name.
        if (!inside.every(scope => free(scope).has(root))) continue;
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
    let known = this.properties.get(owner.node);
    if (!known) this.properties.set(owner.node, (known = new Map()));
    if (!known.has(key)) known.set(key, await this.property(owner.module, owner.node, key, trail));
    return known.get(key)!;
  }

  private async property(module: Module, object: SyntaxNode, key: string, trail: Set<unknown>): Promise<Meaning | null> {
    for (const p of [...(object.properties as SyntaxNode[])].reverse()) {
      if (p.type === 'SpreadElement') {
        const spread = await this.member(module, p.argument, key, new Set(trail));
        if (spread) return spread;
      } else if (keyOf(p.key, p.computed) === key) return this.meaning(module, p.value, trail);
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

/** Every call, with the functions it sits in. */
function collectCalls(
  node: unknown,
  inside: SyntaxNode[],
  out: Array<{ call: SyntaxNode; inside: SyntaxNode[] }>,
): void {
  if (Array.isArray(node)) {
    for (const n of node) collectCalls(n, inside, out);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const n = node as SyntaxNode;
  if (n.type === 'CallExpression') out.push({ call: n, inside });
  const next = /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(n.type) ? [...inside, n] : inside;
  for (const key in n) if (typeof n[key] === 'object') collectCalls(n[key], next, out);
}

/**
 * Offset of the first place where the module uses `definePageData` for
 * something other than calling it, or passing it on under the same name.
 * There it can get another name.
 */
export function givesAnotherName(program: SyntaxNode): number | null {
  const names = new Set([TARGET]);
  for (const s of program.body as SyntaxNode[]) {
    if (s.type !== 'ImportDeclaration') continue;
    for (const spec of s.specifiers as SyntaxNode[]) {
      if (spec.type === 'ImportSpecifier' && nameOf(spec.imported) === TARGET) names.add(spec.local.name);
    }
  }
  const is = (n: SyntaxNode | null | undefined): boolean => n?.type === 'Identifier' && names.has(n.name);
  let found: number | null = null;
  const visit = (node: unknown): void => {
    if (found !== null || typeof node !== 'object' || node === null) return;
    if (Array.isArray(node)) return node.forEach(visit);
    const n = node as SyntaxNode;
    if (typeof n.type !== 'string') return; // `{ pattern, flags }` of a regular expression
    const use = (hit: boolean): void => {
      if (hit) found = n.start;
    };
    switch (n.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
        return;
      case 'ExportSpecifier': {
        const local = nameOf(n.local);
        return use(n.exportKind !== 'type' && names.has(local) && nameOf(n.exported) !== TARGET);
      }
      case 'ExportNamedDeclaration':
        if (n.exportKind === 'type') return;
        if (n.source) {
          return use((n.specifiers as SyntaxNode[]).some(
            x => x.exportKind !== 'type' && nameOf(x.local) === TARGET && nameOf(x.exported) !== TARGET,
          ));
        }
        break;
      case 'Identifier':
        return use(is(n));
      case 'MemberExpression':
        visit(n.object);
        if (keyOf(n.property, n.computed) === TARGET) return use(true);
        if (n.computed) visit(n.property);
        return;
      case 'Property':
        // `{ definePageData }`, in an object or a pattern, keeps the name.
        if (n.computed) visit(n.key);
        if (keyOf(n.key, n.computed) === TARGET && is(n.value) && n.value.name === TARGET) return;
        if (n.value?.type === 'AssignmentPattern') visit(n.value.right);
        return keyOf(n.key, n.computed) === TARGET ? use(true) : visit(n.value);
      case 'CallExpression': {
        const callee = unwrap(n.callee);
        if (callee?.type === 'MemberExpression') {
          visit(callee.object);
          if (callee.computed && keyOf(callee.property, true) !== TARGET) visit(callee.property);
        } else if (!is(callee)) visit(callee);
        return visit(n.arguments);
      }
      case 'FunctionDeclaration':
      case 'VariableDeclarator':
        // A function of the app's own that has the name.
        for (const key in n) if (key !== 'id' || !is(n.id)) visit(n[key]);
        return;
    }
    if (/^(?:PropertyDefinition|MethodDefinition|AccessorProperty|LabeledStatement)$/.test(n.type)) {
      visit(n.decorators);
      return n.type === 'LabeledStatement' ? visit(n.body) : visit(n.value);
    }
    if (n.type.startsWith('TS') && unwrap(n) === n) return;
    for (const key in n) if (typeof n[key] === 'object' && key !== 'typeAnnotation') visit(n[key]);
  };
  visit(program.body);
  return found;
}

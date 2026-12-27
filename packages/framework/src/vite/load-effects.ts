/**
 * What a piece of code does at the moment its module loads.
 *
 * The client build drops code that only the server half of a page used. Two
 * things in that code may still matter to the browser: a custom element that
 * registers itself, and a call that changes something outside the module.
 * The functions here find both. Code inside a function body does not run on
 * load, so the walk stays out of it.
 */

import { patternNames, type SyntaxNode } from './free-names.js';

const isNode = (v: unknown): v is SyntaxNode =>
  typeof v === 'object' && v !== null && typeof (v as SyntaxNode).type === 'string';

const isFunction = (n: SyntaxNode): boolean =>
  n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';

/** The expression inside parentheses and TypeScript casts. */
export function unwrap(n: SyntaxNode | null | undefined): SyntaxNode | null | undefined {
  let node = n;
  while (
    node &&
    /^(?:TS(?:As|Satisfies|NonNull|Instantiation)Expression|TSTypeAssertion|ParenthesizedExpression|ChainExpression)$/.test(
      node.type,
    )
  ) {
    node = node.expression;
  }
  return node;
}

/** Calls `visit` for every node that runs when `root` is evaluated. */
function walkExecuted(root: unknown, visit: (n: SyntaxNode) => void): void {
  if (Array.isArray(root)) {
    for (const n of root) walkExecuted(n, visit);
    return;
  }
  if (!isNode(root)) return;
  const n = root;
  if (isFunction(n)) return;
  if (n.type.startsWith('TS') && unwrap(n) === n && n.type !== 'TSEnumDeclaration' && n.type !== 'TSModuleDeclaration' &&
    n.type !== 'TSModuleBlock' && n.type !== 'TSEnumBody' && n.type !== 'TSEnumMember') {
    return;
  }
  visit(n);
  if (n.type === 'PropertyDefinition' || n.type === 'AccessorProperty' || n.type === 'MethodDefinition') {
    walkExecuted(n.decorators, visit);
    if (n.computed) walkExecuted(n.key, visit);
    if (n.static && n.type !== 'MethodDefinition') walkExecuted(n.value, visit);
    return;
  }
  if (n.type === 'CallExpression') {
    // `(() => { ... })()` runs its body here.
    const callee = unwrap(n.callee);
    if (callee && isFunction(callee)) walkExecuted(callee.body, visit);
  }
  for (const key in n) {
    if (typeof n[key] === 'object') walkExecuted(n[key], visit);
  }
}

/** The names of `a.b().c`, from the left: `['a', 'b', 'c']`. */
function path(expression: SyntaxNode | null | undefined): string[] {
  const node = unwrap(expression);
  if (node?.type === 'Identifier') return [node.name];
  if (node?.type === 'ThisExpression') return ['this'];
  if (node?.type === 'CallExpression' || node?.type === 'NewExpression') return path(node.callee);
  if (node?.type === 'MemberExpression') {
    return [...path(node.object), node.computed ? '[]' : (node.property.name ?? '')];
  }
  return [''];
}

/** `x-card`: a custom element name has a hyphen. */
const ELEMENT_NAME = /^[a-z][a-z0-9._]*-[a-z0-9._-]*$/;
const isElementName = (n: SyntaxNode | null | undefined): boolean =>
  n?.type === 'Literal' && typeof n.value === 'string' && ELEMENT_NAME.test(n.value);
const isClassLike = (n: SyntaxNode | null | undefined): boolean =>
  n?.type === 'ClassExpression' || (n?.type === 'Identifier' && /^[A-Z]/.test(n.name));

/** What a FAST or Elena element definition can hold. */
const DEFINITION_KEYS = new Set([
  'name', 'template', 'styles', 'attributes', 'shadowOptions', 'elementOptions', 'registry', 'templateOptions',
  'lifecycleCallbacks', 'render',
  'props', 'events', 'tagName',
]);

/**
 * `{ name: 'x-card', template }`. A name that is not plain text may be one.
 * `{ ...base, template }` may get its name from `base`, but `{ ...base, table }`
 * is something else.
 */
function isElementDefinition(n: SyntaxNode): boolean {
  const properties = n.properties as SyntaxNode[];
  const onlyKnown = properties.every(
    p => p.type === 'SpreadElement' || (!p.computed && DEFINITION_KEYS.has(p.key.name ?? p.key.value)),
  );
  return properties.some(p => {
    if (p.type === 'SpreadElement') return onlyKnown;
    if (p.computed || (p.key.name ?? p.key.value) !== 'name') return false;
    const value = unwrap(p.value);
    return value?.type !== 'Literal' || isElementName(value);
  });
}

/**
 * True for a call that registers a custom element. A model definition such as
 * `sequelize.define('user', { ... })` in a server module is not one.
 *
 * A module that registers an element stays in the browser build, where anyone
 * can read it, so a call that only looks like a registration must not count:
 * `container.register('user-service', UserService)`, `bus.on('post-saved', Handler)`.
 * Without `inPackage` a helper counts only when it is called by its own name.
 * The source of an npm package is public already, so there any helper counts.
 * `plainClasses` are the module's classes that extend nothing: no element is one.
 */
function isRegistration(call: SyntaxNode, inPackage: boolean, plainClasses: ReadonlySet<string>): boolean {
  const names = path(call.callee);
  const method = names[names.length - 1]!;
  const args = (call.arguments as SyntaxNode[]).map(a => unwrap(a));
  // `@customElement('x-card')`, also as a compiler writes it out.
  if (/customElement$/i.test(method)) return true;
  if (method === 'define') {
    if (names.includes('customElements')) return true;
    if (names.length === 1) return isElementName(args[0]);
    // FAST and Elena: `Card.define()`, `Card.define({ name, template })`,
    // `FASTElement.define(Card, ...)`, `FASTElement.compose(...).define()`.
    if (names.includes('compose')) return true;
    if (!/^[A-Z]/.test(names[0]!)) return false;
    if (args[0]?.type === 'ObjectExpression') return isElementDefinition(args[0]);
    return args.length === 0 || isClassLike(args[0]) || isElementName(args[0]);
  }
  // `register('x-card', Card)`: a helper that calls `define`.
  return (
    (inPackage || names.length === 1) &&
    args.some(isElementName) &&
    args.some(a => isClassLike(a) && !(a!.type === 'ClassExpression' ? !a!.superClass : plainClasses.has(a!.name)))
  );
}

/** True when evaluating the code registers a custom element. */
export function registersElement(code: SyntaxNode | SyntaxNode[] | null | undefined, inPackage = false): boolean {
  const plainClasses = new Set<string>();
  for (const s of Array.isArray(code) ? code : []) {
    const decl = s.declaration ?? s;
    if (decl.type === 'ClassDeclaration' && decl.id && !decl.superClass) plainClasses.add(decl.id.name);
  }
  let found = false;
  walkExecuted(code, n => {
    if (n.type === 'CallExpression' && isRegistration(n, inPackage, plainClasses)) found = true;
    // `@define` with no argument list
    if (n.type === 'Decorator' && /^(?:customElement|define)$/i.test(path(n.expression).pop()!)) found = true;
  });
  return found;
}

/** True when the code names `customElements` anywhere, function bodies included. */
export function mentionsRegistry(code: unknown): boolean {
  if (Array.isArray(code)) return code.some(mentionsRegistry);
  if (!isNode(code)) return false;
  if (code.type === 'Identifier' && code.name === 'customElements') return true;
  for (const key in code) if (typeof code[key] === 'object' && mentionsRegistry(code[key])) return true;
  return false;
}

/** Globals and modules whose functions only make a value. */
const VALUE_ONLY = new Set([
  'Number', 'String', 'Boolean', 'BigInt', 'Symbol', 'Object', 'Array', 'Math', 'JSON', 'Date', 'Promise', 'RegExp',
  'Intl', 'URL', 'Buffer', 'Uint8Array', 'parseInt', 'parseFloat', 'structuredClone', 'encodeURIComponent',
  'decodeURIComponent', 'fileURLToPath', 'pathToFileURL', 'path', 'definePageData',
]);
/** Methods that read a value and change nothing. */
const READ_ONLY = new Set([
  'map', 'filter', 'find', 'some', 'every', 'reduce', 'flatMap', 'flat', 'join', 'split', 'replace', 'replaceAll',
  'trim', 'slice', 'concat', 'includes', 'indexOf', 'startsWith', 'endsWith', 'toString', 'toLowerCase',
  'toUpperCase', 'padStart', 'padEnd', 'match', 'test', 'get', 'has', 'keys', 'values', 'entries',
]);

export interface LoadEffect {
  offset: number;
  /** The call or the assignment, without its arguments: they may be secret. */
  text: string;
}

/**
 * Calls that run on load, and assignments to something outside the module.
 * `new X()` is left out: it makes an object, and nothing reads that object
 * once the code is gone.
 */
export function loadEffects(code: SyntaxNode | SyntaxNode[] | null | undefined, ownNames: Set<string>): LoadEffect[] {
  const out: LoadEffect[] = [];
  walkExecuted(code, n => {
    if (n.type === 'CallExpression') {
      const callee = unwrap(n.callee);
      if (!callee || isFunction(callee)) return;
      const names = path(callee);
      if (VALUE_ONLY.has(names[0]!) || (names.length > 1 && READ_ONLY.has(names[names.length - 1]!))) return;
      out.push({ offset: n.start, text: `${names.filter(Boolean).join('.')}()` });
    } else if (n.type === 'AssignmentExpression') {
      const target = unwrap(n.left);
      if (target?.type !== 'MemberExpression') return;
      const names = path(target);
      if (!ownNames.has(names[0]!)) out.push({ offset: n.start, text: `${names.join('.')} = ...` });
    }
  });
  return out;
}

/** Names that the top level of a module declares. Imports are not its own. */
export function ownNames(program: SyntaxNode): Set<string> {
  const names = new Set<string>();
  for (const s of program.body as SyntaxNode[]) {
    const decl = s.declaration ?? s;
    if (decl.type === 'VariableDeclaration') {
      for (const d of decl.declarations) for (const n of patternNames(d.id)) names.add(n);
    } else if (/Declaration$/.test(decl.type) && decl.id?.name) names.add(decl.id.name);
  }
  return names;
}

/** `definePageData(...)` calls anywhere in the code, function bodies included. */
export function fetcherCalls(code: unknown, out: number[] = []): number[] {
  if (Array.isArray(code)) {
    for (const n of code) fetcherCalls(n, out);
    return out;
  }
  if (!isNode(code)) return out;
  if (code.type === 'CallExpression') {
    const callee = unwrap(code.callee);
    const name = callee?.type === 'Identifier' ? callee.name : callee?.type === 'MemberExpression' ? callee.property.name : '';
    // A bundler adds `$1` when two modules use the name.
    if (/^definePageData(?:\$\d+)?$/.test(name ?? '')) out.push(code.start);
  }
  for (const key in code) if (typeof code[key] === 'object') fetcherCalls(code[key], out);
  return out;
}

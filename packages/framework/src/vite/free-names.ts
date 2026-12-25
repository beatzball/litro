/**
 * Free names of a syntax node: the names it reads from an enclosing scope.
 *
 * `strip-server-code.ts` decides from these names which top-level code of a
 * page the browser still needs. Matching on spelling alone is not enough: a
 * page often has a local `const posts` next to a module-level `posts` helper,
 * and treating the two as one would ship the helper. So this walk knows
 * scopes. It works on TypeScript source, and skips everything that exists
 * only in the type system.
 */

/** A syntax node (ESTree, plus TypeScript nodes). */
export interface SyntaxNode {
  type: string;
  start: number;
  end: number;
  // The walk reads fields by name across about a hundred node types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

type Scope = { names: Set<string>; parent: Scope | null };

/** TypeScript nodes that wrap a runtime expression. All others are types. */
const TS_EXPRESSION_WRAPPERS = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'TSExportAssignment',
]);

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

function isNode(value: unknown): value is SyntaxNode {
  return typeof value === 'object' && value !== null && typeof (value as SyntaxNode).type === 'string';
}

/** Names that a binding pattern declares. */
export function patternNames(pattern: SyntaxNode | null | undefined, out: string[] = []): string[] {
  if (!pattern) return out;
  switch (pattern.type) {
    case 'Identifier':
      out.push(pattern.name);
      break;
    case 'ObjectPattern':
      for (const p of pattern.properties) patternNames(p.type === 'RestElement' ? p.argument : p.value, out);
      break;
    case 'ArrayPattern':
      for (const e of pattern.elements) patternNames(e, out);
      break;
    case 'AssignmentPattern':
      patternNames(pattern.left, out);
      break;
    case 'RestElement':
      patternNames(pattern.argument, out);
      break;
    case 'TSParameterProperty':
      patternNames(pattern.parameter, out);
      break;
  }
  return out;
}

/** Names that the statements of one block declare in that block. */
function blockNames(statements: SyntaxNode[], out: Set<string>): void {
  for (const s of statements) {
    if (s.type === 'VariableDeclaration') {
      for (const d of s.declarations) for (const n of patternNames(d.id)) out.add(n);
    } else if (
      (s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration' || s.type === 'TSEnumDeclaration') &&
      s.id
    ) {
      out.add(s.id.name);
    }
  }
}

/** Names declared with `var` anywhere in a function body, nested blocks included. */
function hoistedNames(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const n of node) hoistedNames(n, out);
    return;
  }
  if (!isNode(node)) return;
  if (FUNCTION_TYPES.has(node.type) || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return;
  if (node.type === 'VariableDeclaration' && node.kind === 'var') {
    for (const d of node.declarations) for (const n of patternNames(d.id)) out.add(n);
  }
  for (const key in node) {
    if (typeof node[key] === 'object') hoistedNames(node[key], out);
  }
}

/**
 * Returns the free names of `node`, each with the offset of its first use.
 */
export function freeNames(node: SyntaxNode | null | undefined): Map<string, number> {
  const out = new Map<string, number>();

  const read = (name: string, at: number, scope: Scope | null): void => {
    for (let s = scope; s; s = s.parent) if (s.names.has(name)) return;
    if (!out.has(name)) out.set(name, at);
  };

  const child = (parent: Scope | null, names: Iterable<string> = []): Scope => ({
    names: new Set(names),
    parent,
  });

  const walkAll = (nodes: unknown, scope: Scope | null): void => {
    if (Array.isArray(nodes)) for (const n of nodes) walk(n, scope);
  };

  /** Every child field, for a node with no special scope or key rules. */
  const walkFields = (n: SyntaxNode, scope: Scope | null): void => {
    for (const key in n) {
      const value = n[key];
      if (Array.isArray(value)) walkAll(value, scope);
      else if (isNode(value)) walk(value, scope);
    }
  };

  const walkFunction = (n: SyntaxNode, scope: Scope | null): void => {
    const inner = child(scope, ['arguments']);
    if (n.type === 'FunctionExpression' && n.id) inner.names.add(n.id.name);
    for (const p of n.params) for (const name of patternNames(p)) inner.names.add(name);
    walkAll(n.params, inner);
    if (!n.body) return;
    if (n.body.type !== 'BlockStatement') {
      walk(n.body, inner);
      return;
    }
    const body = child(inner);
    hoistedNames(n.body.body, body.names);
    blockNames(n.body.body, body.names);
    walkAll(n.body.body, body);
  };

  const walkBlock = (statements: SyntaxNode[], scope: Scope | null): void => {
    const inner = child(scope);
    blockNames(statements, inner.names);
    walkAll(statements, inner);
  };

  const walk = (n: unknown, scope: Scope | null): void => {
    if (!isNode(n)) return;

    if (n.type.startsWith('TS')) {
      if (TS_EXPRESSION_WRAPPERS.has(n.type)) walk(n.expression, scope);
      else if (n.type === 'TSParameterProperty') {
        walkAll(n.decorators, scope);
        walk(n.parameter, scope);
      } else if (n.type === 'TSEnumDeclaration') {
        const members: SyntaxNode[] = n.body?.members ?? n.members ?? [];
        // A member can read an earlier member by its bare name.
        const inner = child(scope, members.map(m => m.id?.name ?? m.id?.value).filter(Boolean));
        for (const m of members) walk(m.initializer, inner);
      } else if (n.type === 'TSModuleDeclaration' && n.body) {
        // A namespace has runtime code. Its exports are its own names.
        const body: SyntaxNode[] = n.body.body ?? [];
        const plain = body.map(s => (s.type === 'ExportNamedDeclaration' && s.declaration ? s.declaration : s));
        walkBlock(Array.isArray(plain) ? plain : [], scope);
      } else if (n.type === 'TSImportEqualsDeclaration' && isNode(n.moduleReference)) {
        let ref: SyntaxNode = n.moduleReference;
        while (ref.type === 'TSQualifiedName') ref = ref.left;
        if (ref.type === 'Identifier') read(ref.name, ref.start, scope);
      }
      return;
    }

    switch (n.type) {
      case 'Identifier':
        // A parameter carries its type annotation; that is a TS node and
        // never read here. Decorators on a parameter are runtime code.
        read(n.name, n.start, scope);
        walkAll(n.decorators, scope);
        return;
      case 'MemberExpression':
        walk(n.object, scope);
        if (n.computed) walk(n.property, scope);
        return;
      case 'Property':
        if (n.computed) walk(n.key, scope);
        walk(n.value, scope);
        return;
      case 'MethodDefinition':
      case 'PropertyDefinition':
      case 'AccessorProperty':
        walkAll(n.decorators, scope);
        if (n.computed) walk(n.key, scope);
        walk(n.value, scope);
        return;
      case 'LabeledStatement':
        walk(n.body, scope);
        return;
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
        return;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        walkFunction(n, scope);
        return;
      case 'ClassDeclaration':
      case 'ClassExpression': {
        walkAll(n.decorators, scope);
        const inner = child(scope, n.id ? [n.id.name] : []);
        walk(n.superClass, inner);
        walkAll(n.body.body, inner);
        return;
      }
      case 'BlockStatement':
        walkBlock(n.body, scope);
        return;
      case 'StaticBlock': {
        const inner = child(scope);
        hoistedNames(n.body, inner.names);
        blockNames(n.body, inner.names);
        walkAll(n.body, inner);
        return;
      }
      case 'SwitchStatement': {
        walk(n.discriminant, scope);
        const inner = child(scope);
        for (const c of n.cases) blockNames(c.consequent, inner.names);
        walkAll(n.cases, inner);
        return;
      }
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        const inner = child(scope);
        const head = n.type === 'ForStatement' ? n.init : n.left;
        if (head?.type === 'VariableDeclaration') blockNames([head], inner.names);
        walkFields(n, inner);
        return;
      }
      case 'CatchClause':
        walkFields(n, child(scope, patternNames(n.param)));
        return;
      case 'JSXIdentifier':
        // Reached only as an element name: a lower-case tag is not a variable.
        if (/^[A-Z_$]/.test(n.name)) read(n.name, n.start, scope);
        return;
      case 'JSXMemberExpression': {
        let object = n.object;
        while (object.type === 'JSXMemberExpression') object = object.object;
        read(object.name, object.start, scope);
        return;
      }
      case 'JSXNamespacedName':
        return;
      case 'JSXAttribute':
        walk(n.value, scope);
        return;
      default:
        walkFields(n, scope);
    }
  };

  walk(node, null);
  return out;
}

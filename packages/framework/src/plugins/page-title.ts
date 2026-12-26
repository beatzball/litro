/**
 * Reads the `<title>` of a page from its source, for the client routes.
 *
 * The router sets `document.title` on a client-side navigation. `routeMeta` is
 * not in the browser bundle (BUILD-012), so the title goes into
 * `routes.generated.ts` instead. The page is parsed and never run: this step
 * runs before the client build, and a page may import server code.
 */

import { readFile } from 'node:fs/promises';
import type { SyntaxNode } from '../vite/free-names.js';
import { unwrap } from '../vite/load-effects.js';
import { parseSource } from '../vite/strip-server-code.js';

export interface PageTitle {
  /** The title, when the page has one and the source shows its value. */
  title?: string;
  /** True when the page has a title that only running the code can tell. */
  unreadable?: boolean;
}

const nameOf = (n: SyntaxNode): string => n.name ?? n.value;

/** The text of an expression made of strings and constants of this file. */
function textOf(
  expression: SyntaxNode | null | undefined,
  constants: Map<string, SyntaxNode>,
  seen: ReadonlySet<string> = new Set(),
): string | undefined {
  const node = unwrap(expression);
  if (node?.type === 'Literal') return typeof node.value === 'string' ? node.value : undefined;
  if (node?.type === 'Identifier') {
    if (seen.has(node.name)) return undefined;
    return textOf(constants.get(node.name), constants, new Set([...seen, node.name]));
  }
  if (node?.type === 'BinaryExpression' && node.operator === '+') {
    const left = textOf(node.left, constants, seen);
    const right = textOf(node.right, constants, seen);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (node?.type === 'TemplateLiteral') {
    let text = '';
    for (const [i, quasi] of (node.quasis as SyntaxNode[]).entries()) {
      text += quasi.value.cooked;
      if (i === node.expressions.length) break;
      const part = textOf(node.expressions[i], constants, seen);
      if (part === undefined) return undefined;
      text += part;
    }
    return text;
  }
  return undefined;
}

export function titleInSource(code: string, filename: string): PageTitle {
  if (!code.includes('routeMeta')) return {};
  let program: SyntaxNode;
  try {
    program = parseSource(code, filename);
  } catch {
    return {}; // The build itself reports a syntax error, with its place.
  }

  const constants = new Map<string, SyntaxNode>();
  let meta: SyntaxNode | undefined;
  let exported = false;
  for (const s of program.body as SyntaxNode[]) {
    if (s.type === 'ExportNamedDeclaration' && s.exportKind !== 'type') {
      for (const spec of s.specifiers as SyntaxNode[]) {
        if (nameOf(spec.exported) !== 'routeMeta') continue;
        exported = true;
        if (!s.source) meta = spec.local;
      }
    }
    const declaration = s.type === 'ExportNamedDeclaration' ? s.declaration : s;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const d of declaration.declarations as SyntaxNode[]) {
      if (d.id.type !== 'Identifier') continue;
      if (declaration.kind === 'const' && d.init) constants.set(d.id.name, d.init);
      if (s !== declaration && d.id.name === 'routeMeta') {
        exported = true;
        meta = d.init;
      }
    }
  }
  if (!exported) return {};

  let object = unwrap(meta);
  if (object?.type === 'Identifier') object = unwrap(constants.get(object.name));
  if (object?.type !== 'ObjectExpression') return { unreadable: true };

  let result: PageTitle = {};
  for (const p of object.properties as SyntaxNode[]) {
    // `...shared` may hold a title. A `title` after it wins.
    if (p.type === 'SpreadElement') result = { unreadable: true };
    else if (!p.computed && nameOf(p.key) === 'title') {
      const title = textOf(p.value, constants);
      result = title === undefined ? { unreadable: true } : { title };
    }
  }
  return result;
}

export async function readPageTitle(file: string): Promise<PageTitle> {
  return titleInSource(await readFile(file, 'utf-8').catch(() => ''), file);
}

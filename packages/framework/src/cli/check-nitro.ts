/**
 * Finds an app that is still written for Nitro v2, before a command runs.
 *
 * Litro 0.20 runs on Nitro v3. That is another npm package (`nitro`, not
 * `nitropack`) with other import paths, so an app that did not follow the
 * upgrade guide fails deep in the bundler with a message about a missing
 * module. This check names the files and the guide instead.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'pathe';
import type { SyntaxNode } from '../vite/free-names.js';
import { parseSource } from '../vite/strip-server-code.js';

export const NITRO_V3_GUIDE = 'https://litro.dev/docs/upgrading-to-nitro-v3';

const CONFIG = /^nitro\.config\.[cm]?[jt]s$/;
const SOURCE = /\.[cm]?[jt]sx?$/;

async function sources(root: string): Promise<string[]> {
  const files = (await readdir(root)).filter(name => CONFIG.test(name));
  for (const dir of ['server', 'pages']) {
    const names = await readdir(join(root, dir), { recursive: true }).catch(() => [] as string[]);
    for (const name of names) {
      const file = `${dir}/${name.replace(/\\/g, '/')}`;
      // The scanners write server/stubs/ again on every run.
      if (SOURCE.test(file) && !file.startsWith('server/stubs/')) files.push(file);
    }
  }
  return files;
}

/** The modules that a file imports, from its syntax and not its text: a comment may name one too. */
function importsOf(code: string, file: string): Set<string> {
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (typeof value !== 'object' || value === null) return;
    const node = value as SyntaxNode;
    const isRequire = node.type === 'CallExpression' && node.callee.name === 'require';
    const source = isRequire ? node.arguments[0] : /^(Import|Export)/.test(node.type ?? '') ? node.source : undefined;
    if (typeof source?.value === 'string') found.add(source.value);
    Object.values(node).forEach(visit);
  };
  try {
    visit(parseSource(code, file));
  } catch {
    // The build itself reports a syntax error, with its place.
  }
  return found;
}

export interface NitroV2Use {
  /** Set for an app that cannot run: stop with this message. */
  error?: string;
  /** Set for an app that may run: `h3` can be a dependency of its own. */
  warning?: string;
}

export async function checkNitro(root: string): Promise<NitroV2Use> {
  const nitropack: string[] = [];
  const h3: string[] = [];
  for (const file of await sources(root)) {
    const code = await readFile(join(root, file), 'utf8');
    if (!/nitropack|h3/.test(code)) continue;
    const imports = [...importsOf(code, file)];
    if (imports.some(id => id === 'nitropack' || id.startsWith('nitropack/'))) nitropack.push(file);
    else if (imports.includes('h3')) h3.push(file);
  }

  if (existsSync(join(root, 'package.json'))) {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (deps.nitropack && !deps.nitro) nitropack.push('package.json');
  }

  const list = (files: string[]): string => files.map(file => `  ${file}\n`).join('');
  const h3Files = h3.length > 0
    ? `These files import from "h3". Import from "nitro/h3" instead, or an event from Nitro may not work in them:\n${list(h3)}`
    : '';
  const guide = `Follow the upgrade guide: ${NITRO_V3_GUIDE}`;
  if (nitropack.length > 0) {
    return {
      error:
        `This version of Litro runs on Nitro v3, and this app still uses Nitro v2 ("nitropack"):\n` +
        list(nitropack) + h3Files + guide,
    };
  }
  return h3Files ? { warning: h3Files + guide } : {};
}

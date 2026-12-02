/**
 * The static file server behind `litro preview` for an SSG build.
 *
 * It serves files from one directory (`dist/static/`) and nothing else:
 *
 * - The request path is decoded once. A malformed escape is a 400.
 * - A path with a NUL byte, a path that resolves outside the directory, and a
 *   file whose real path (after symbolic links) is outside the directory all
 *   get the same 404 as a missing file.
 * - Clean URLs resolve in order: `path`, `path.html`, `path/index.html`.
 *
 * It listens on 127.0.0.1 unless `--host` is given, and then on 0.0.0.0.
 */

import { createReadStream, realpathSync, statSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** The address `litro preview` listens on without `--host`. */
export const LOOPBACK_HOST = '127.0.0.1';
/** The address `litro preview --host` listens on. */
export const ALL_INTERFACES_HOST = '0.0.0.0';

/** Loopback unless the user asked to expose the server with `--host`. */
export function previewHost(exposed: boolean): string {
  return exposed ? ALL_INTERFACES_HOST : LOOPBACK_HOST;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.mjs':  'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml':  'text/xml; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.woff2':'font/woff2',
  '.woff': 'font/woff',
};

/** True when `p` is `root` itself or a path below it. */
function isInside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

type Lookup =
  | { status: 200; file: string; type: string }
  | { status: 400 }
  | { status: 404 };

/**
 * Map a request URL to a file in `root`. `realRoot` is `root` with its
 * symbolic links resolved, computed with the same function used on each
 * candidate so the two compare like for like.
 */
function lookup(root: string, realRoot: string, requestUrl: string): Lookup {
  const pathPart = requestUrl.split(/[?#]/, 1)[0];
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    return { status: 400 };
  }
  if (decoded.includes('\0')) return { status: 404 };

  // join() normalizes `..` lexically; anything that lands outside root is
  // refused before the file system is touched.
  const base = join(root, decoded);
  if (!isInside(root, base)) return { status: 404 };

  const candidates = [base, join(root, decoded + '.html'), join(root, decoded, 'index.html')];
  for (const candidate of candidates) {
    if (!isInside(root, candidate)) return { status: 404 };
    let isFile: boolean;
    try {
      isFile = statSync(candidate).isFile();
    } catch {
      continue;
    }
    if (!isFile) continue;
    let real: string;
    try {
      real = realpathSync(candidate);
    } catch {
      continue;
    }
    // A symbolic link that leads out of the directory is refused.
    if (!isInside(realRoot, real)) return { status: 404 };
    return { status: 200, file: real, type: MIME[extname(candidate)] ?? 'application/octet-stream' };
  }
  return { status: 404 };
}

function sendFile(res: ServerResponse, status: number, file: string, type: string): void {
  res.writeHead(status, { 'content-type': type });
  createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res);
}

/** A server that serves `staticDir` and nothing outside it. Not yet listening. */
export function createStaticPreviewServer(staticDir: string): Server {
  const root = resolve(staticDir);
  const realRoot = realpathSync(root);

  return createServer((req, res) => {
    let found: Lookup;
    try {
      found = lookup(root, realRoot, req.url ?? '/');
    } catch {
      found = { status: 404 };
    }
    if (found.status === 200) {
      sendFile(res, 200, found.file, found.type);
      return;
    }
    if (found.status === 400) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }
    const notFound = lookup(root, realRoot, '/404.html');
    if (notFound.status === 200) {
      sendFile(res, 404, notFound.file, 'text/html; charset=utf-8');
    } else {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  });
}

/**
 * Start the static preview server. Resolves once it is listening, with the
 * address it really listens on (`port: 0` picks a free port).
 */
export function startStaticPreview(options: {
  staticDir: string;
  port: number;
  exposed: boolean;
}): Promise<{ server: Server; url: string }> {
  const server = createStaticPreviewServer(options.staticDir);
  const host = previewHost(options.exposed);
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(options.port, host, () => {
      server.off('error', reject);
      const { port } = server.address() as AddressInfo;
      resolvePromise({ server, url: `http://${host}:${port}` });
    });
  });
}

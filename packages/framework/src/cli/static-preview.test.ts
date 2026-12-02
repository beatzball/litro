import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createStaticPreviewServer,
  previewHost,
  startStaticPreview,
} from './static-preview.js';

// Fixture: a site whose dist/static/ sits next to files that must never be
// served. Every file outside dist/static/ holds a SECRET marker.
//
//   <tmp>/outside-secret.txt
//   <tmp>/outside-dir/inner.txt
//   <tmp>/site/dist/secret.txt
//   <tmp>/site/dist/index.html
//   <tmp>/site/dist/static.html             (shares the directory's name)
//   <tmp>/site/dist/static-other/secret.txt (shares the directory's prefix)
//   <tmp>/site/dist/static/...              (the site)
let tmp: string;
let staticDir: string;
const SECRET = 'SECRET-MARKER';
const NOT_FOUND_PAGE = 'custom not found page';

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'litro-static-preview-'));
  const dist = join(tmp, 'site', 'dist');
  staticDir = join(dist, 'static');
  mkdirSync(join(staticDir, 'docs'), { recursive: true });
  mkdirSync(join(tmp, 'outside-dir'));
  mkdirSync(join(dist, 'static-other'));

  writeFileSync(join(tmp, 'outside-secret.txt'), `${SECRET} outside-secret`);
  writeFileSync(join(tmp, 'outside-dir', 'inner.txt'), `${SECRET} outside-dir`);
  writeFileSync(join(dist, 'secret.txt'), `${SECRET} dist`);
  writeFileSync(join(dist, 'index.html'), `${SECRET} dist-index`);
  writeFileSync(join(dist, 'static.html'), `${SECRET} sibling-html`);
  writeFileSync(join(dist, 'static-other', 'secret.txt'), `${SECRET} prefix-sibling`);

  writeFileSync(join(staticDir, 'index.html'), '<h1>home</h1>');
  writeFileSync(join(staticDir, 'about.html'), '<h1>about</h1>');
  writeFileSync(join(staticDir, 'a b.html'), '<h1>space</h1>');
  writeFileSync(join(staticDir, 'docs', 'index.html'), '<h1>docs</h1>');
  writeFileSync(join(staticDir, 'style.css'), 'body{color:red}');
  writeFileSync(join(staticDir, '404.html'), NOT_FOUND_PAGE);
  // A link that stays inside dist/static/ is fine; links that leave are not.
  symlinkSync('about.html', join(staticDir, 'inside-link.html'));
  symlinkSync(join('..', '..', '..', 'outside-secret.txt'), join(staticDir, 'leak.txt'));
  symlinkSync(join('..', '..', '..', 'outside-dir'), join(staticDir, 'leakdir'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

async function listen(server: Server, host = '127.0.0.1'): Promise<number> {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, host, r));
  return (server.address() as AddressInfo).port;
}

/**
 * Send the request line exactly as written, the way `curl --path-as-is` does.
 * No client-side normalization of `..` or of escapes.
 */
function rawGet(port: number, path: string, host = '127.0.0.1'): Promise<{ status: number; head: string; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host }, () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => (data += chunk));
    socket.on('end', () => {
      const split = data.indexOf('\r\n\r\n');
      resolve({
        status: Number(data.split(' ', 2)[1]),
        head: data.slice(0, split),
        body: data.slice(split + 4),
      });
    });
    socket.on('error', reject);
  });
}

/**
 * The planted control: a server with the same clean-URL lookup but no
 * confinement (decode, join, read). Every request in `escapes` must leak a
 * secret here, which proves the request really leaves dist/static/ and that
 * a 404 from the real server is the fix at work, not a fixture mistake.
 */
function unconfinedServer(root: string): Server {
  return createServer((req, res) => {
    const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
    for (const p of [join(root, url), join(root, url + '.html'), join(root, url, 'index.html')]) {
      try {
        const body = readFileSync(p);
        res.writeHead(200);
        res.end(body);
        return;
      } catch {
        // try the next candidate
      }
    }
    res.writeHead(404);
    res.end();
  });
}

// Requests that leave dist/static/. Raw `..` first, then percent-encoded forms.
const escapes = [
  '/../secret.txt',
  '/../../../outside-secret.txt',
  '/docs/../../secret.txt',
  '/..',
  '/../static',
  '/../static-other/secret.txt',
  '/%2e%2e/secret.txt',
  '/%2E%2E/%2E%2E/%2E%2E/outside-secret.txt',
  '/..%2fsecret.txt',
  '/%2e%2e%2f%2e%2e%2f%2e%2e%2foutside-secret.txt',
  '/docs/..%2f..%2fsecret.txt',
];

// Symbolic links inside dist/static/ that point outside it.
const symlinkEscapes = ['/leak.txt', '/leakdir/inner.txt'];

describe('static preview: control (no confinement)', () => {
  it.each([...escapes, ...symlinkEscapes])('an unconfined server leaks a secret for %s', async (path) => {
    const port = await listen(unconfinedServer(staticDir));
    const res = await rawGet(port, path);
    expect(res.status).toBe(200);
    expect(res.body).toContain(SECRET);
  });
});

describe('static preview: paths stay inside dist/static', () => {
  it.each(escapes)('refuses %s with the ordinary 404', async (path) => {
    const port = await listen(createStaticPreviewServer(staticDir));
    const res = await rawGet(port, path);
    expect(res.status).toBe(404);
    expect(res.body).not.toContain(SECRET);
    // The same answer as a missing file: nothing says why.
    expect(res.body).toContain(NOT_FOUND_PAGE);
  });

  it.each(symlinkEscapes)('refuses %s, a symbolic link that leads outside', async (path) => {
    const port = await listen(createStaticPreviewServer(staticDir));
    const res = await rawGet(port, path);
    expect(res.status).toBe(404);
    expect(res.body).not.toContain(SECRET);
    expect(res.body).toContain(NOT_FOUND_PAGE);
  });

  it.each([
    '/%252e%252e/secret.txt', // decoded once, this is a name, not `..`
    '/..%5csecret.txt',       // a backslash is a separator on Windows only
    '/index.html%00.png',     // NUL byte
  ])('refuses %s', async (path) => {
    const port = await listen(createStaticPreviewServer(staticDir));
    const res = await rawGet(port, path);
    expect(res.status).toBe(404);
    expect(res.body).not.toContain(SECRET);
  });

  it.each(['/%E0%A4%A', '/%zz', '/abc%'])('answers a malformed escape (%s) with 400', async (path) => {
    const port = await listen(createStaticPreviewServer(staticDir));
    const res = await rawGet(port, path);
    expect(res.status).toBe(400);
    expect(res.body).not.toContain(SECRET);
  });

  it('answers 404 with plain text when there is no 404.html', async () => {
    const bare = join(tmp, 'bare-static');
    mkdirSync(bare);
    const port = await listen(createStaticPreviewServer(bare));
    const res = await rawGet(port, '/../site/dist/secret.txt');
    expect(res.status).toBe(404);
    expect(res.body).toContain('Not found');
    expect(res.body).not.toContain(SECRET);
  });
});

describe('static preview: real files are still served', () => {
  it.each([
    ['/', '<h1>home</h1>'],
    ['/index.html', '<h1>home</h1>'],
    ['/about', '<h1>about</h1>'],
    ['/about.html', '<h1>about</h1>'],
    ['/about?ref=nav', '<h1>about</h1>'],
    ['/docs', '<h1>docs</h1>'],
    ['/docs/', '<h1>docs</h1>'],
    ['/docs/../about', '<h1>about</h1>'], // `..` that stays inside is fine
    ['/a%20b', '<h1>space</h1>'],
    ['/inside-link.html', '<h1>about</h1>'], // a link that stays inside
  ])('serves %s', async (path, expected) => {
    const port = await listen(createStaticPreviewServer(staticDir));
    const res = await rawGet(port, path);
    expect(res.status).toBe(200);
    expect(res.body).toContain(expected);
    expect(res.head.toLowerCase()).toContain('content-type: text/html; charset=utf-8');
  });

  it('sends the MIME type for the extension', async () => {
    const port = await listen(createStaticPreviewServer(staticDir));
    const res = await rawGet(port, '/style.css');
    expect(res.status).toBe(200);
    expect(res.body).toContain('body{color:red}');
    expect(res.head.toLowerCase()).toContain('content-type: text/css; charset=utf-8');
  });

  it('serves the custom 404 page for a missing file', async () => {
    const port = await listen(createStaticPreviewServer(staticDir));
    const res = await rawGet(port, '/missing');
    expect(res.status).toBe(404);
    expect(res.body).toContain(NOT_FOUND_PAGE);
  });
});

/** An address of this machine that is not loopback, if it has one. */
function nonLoopbackAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return undefined;
}

function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.setTimeout(1000);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => { socket.destroy(); resolve(false); });
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
  });
}

describe('static preview: listen address', () => {
  it('previewHost is loopback without --host and every interface with it', () => {
    expect(previewHost(false)).toBe('127.0.0.1');
    expect(previewHost(true)).toBe('0.0.0.0');
  });

  it('without --host, listens on 127.0.0.1 and says so', async () => {
    const { server, url } = await startStaticPreview({ staticDir, port: 0, exposed: false });
    servers.push(server);
    const { address, port } = server.address() as AddressInfo;
    expect(address).toBe('127.0.0.1');
    expect(url).toBe(`http://127.0.0.1:${port}`);
    expect((await rawGet(port, '/')).status).toBe(200);
  });

  it('with --host, listens on 0.0.0.0 and says so', async () => {
    const { server, url } = await startStaticPreview({ staticDir, port: 0, exposed: true });
    servers.push(server);
    const { address, port } = server.address() as AddressInfo;
    expect(address).toBe('0.0.0.0');
    expect(url).toBe(`http://0.0.0.0:${port}`);
  });

  const lan = nonLoopbackAddress();

  // Control: with --host the server IS reachable on this address, so a refused
  // connection below is the loopback bind, not a firewall or a bad address.
  it.skipIf(!lan)('control: with --host, it is reachable on a non-loopback address', async () => {
    const { server } = await startStaticPreview({ staticDir, port: 0, exposed: true });
    servers.push(server);
    const { port } = server.address() as AddressInfo;
    expect(await canConnect(lan!, port)).toBe(true);
  });

  it.skipIf(!lan)('without --host, it is not reachable on a non-loopback address', async () => {
    const { server } = await startStaticPreview({ staticDir, port: 0, exposed: false });
    servers.push(server);
    const { port } = server.address() as AddressInfo;
    expect(await canConnect('127.0.0.1', port)).toBe(true);
    expect(await canConnect(lan!, port)).toBe(false);
  });
});

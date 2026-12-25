/**
 * Runtime HTTP handler for POST /__litro/action/:id.
 *
 * Consumed by the generated stub server/stubs/action-handler.ts, which passes
 * in the actionModules array from #litro/action-manifest. The registry maps
 * hashActionId(relPath, exportName) -> exported function, enumerated at
 * runtime via Object.keys — no build-time export parsing on the server side.
 *
 * Security gates (see spec section 5):
 *   1. Require the x-litro-action custom header (cross-origin form posts
 *      cannot set custom headers — closes classic CSRF without tokens).
 *   2. Reject cross-site Sec-Fetch-Site values when the header is present.
 *   3. Reject Origin/Host mismatches when Origin is present.
 * Stacks are only included in error payloads when process.dev is true.
 */
import {
  defineEventHandler,
  getRouterParam,
  getRequestHeader,
  readRawBody,
  setResponseStatus,
  setResponseHeader,
  type H3Event,
} from 'h3';
import { hashActionId } from './hash.js';
import {
  serializeValue,
  deserializeValue,
  createStreamEncoder,
  isAsyncIterable,
} from './serialize.js';
import { ACTION_CONFIG, runAction, type ActionConfig } from './define.js';
import { LitroActionError, type ActionErrorPayload } from './error.js';
import { isFormContentType, handleFormMode } from './form.js';

export interface ActionModuleEntry {
  /** Project-root-relative module path, posix, extension-stripped —
   *  the same value normalizeActionPath() produces. */
  relPath: string;
  /** The imported module namespace object. */
  module: Record<string, unknown>;
}

type AnyFn = (...args: unknown[]) => unknown;

function isDev(): boolean {
  return (process as unknown as { dev?: boolean }).dev === true;
}

function toErrorPayload(err: unknown): ActionErrorPayload {
  if (err instanceof LitroActionError) {
    return {
      name: err.name,
      message: err.message,
      status: err.status,
      issues: err.issues,
      ...(isDev() ? { stack: err.stack } : {}),
    };
  }
  const e = err instanceof Error ? err : new Error(String(err));
  const statusCode = (e as { statusCode?: unknown }).statusCode;
  return {
    name: e.name,
    message: e.message,
    status: typeof statusCode === 'number' ? statusCode : 500,
    ...(isDev() ? { stack: e.stack } : {}),
  };
}

function sendError(event: H3Event, err: unknown): string {
  const payload = toErrorPayload(err);
  setResponseStatus(event, payload.status);
  setResponseHeader(event, 'content-type', 'application/json; charset=utf-8');
  return JSON.stringify(payload);
}

/** Resolves when the client has taken what is already written, or has left. */
function clientReady(res: H3Event['node']['res']): Promise<void> | undefined {
  if (!res.writableNeedDrain) return undefined;
  return new Promise((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.on('drain', done);
    res.on('close', done);
  });
}

/** Streams an AsyncIterable result as NDJSON (see serialize.ts for the line
 *  protocol). Errors thrown mid-iteration become an err line — headers are
 *  already sent, so the HTTP status stays 200 and the client rethrows from
 *  the payload.
 *
 *  The iterable runs only as fast as the client reads, and `return()` is
 *  called on it when the client leaves, so its `finally` blocks run. Who does
 *  that depends on the runtime:
 *    - Edge and other web runtimes get this ReadableStream as the response
 *      body. They call pull() and cancel() themselves.
 *    - On Node, h3 1.15 pipes the stream with `res.write()`, ignores a full
 *      socket buffer, and never cancels. So this stream watches `res` itself.
 *  Do not read `res.destroyed` to see if a client has left while streaming:
 *  the stand-in `res` of the web runtimes is destroyed as soon as the handler
 *  returns, before the body is read. */
function streamResponse(event: H3Event, iterable: AsyncIterable<unknown>): ReadableStream<Uint8Array> {
  setResponseHeader(event, 'content-type', 'application/x-ndjson; charset=utf-8');
  setResponseHeader(event, 'cache-control', 'no-store');
  const encoder = createStreamEncoder();
  const textEncoder = new TextEncoder();
  const iterator = iterable[Symbol.asyncIterator]();
  const { res } = event.node;
  let ended = false;

  // The response is over, so a cleanup error has nowhere to go but the log.
  async function stopIterable(): Promise<void> {
    try {
      await iterator.return?.();
    } catch (err) {
      console.warn('[litro] A streaming action failed while it was being stopped:', err);
    }
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const clientLeft = () => {
        if (ended) return;
        ended = true;
        controller.close();
        void stopIterable();
      };
      if (res.closed || res.destroyed) clientLeft(); // left while the action ran
      else if (res.socket) res.once('close', clientLeft);
    },
    async pull(controller) {
      await clientReady(res);
      if (ended) return;
      try {
        const next = await iterator.next();
        if (ended) return;
        if (!next.done) {
          controller.enqueue(textEncoder.encode(encoder.value(next.value)));
          return;
        }
        controller.enqueue(textEncoder.encode(encoder.done()));
      } catch (err) {
        if (ended) return;
        controller.enqueue(textEncoder.encode(encoder.error(toErrorPayload(err))));
        // The iterable may still be open: a value that cannot be serialized
        // throws here, not inside it.
        void stopIterable();
      }
      ended = true;
      controller.close();
    },
    async cancel() {
      ended = true;
      await stopIterable();
    },
  });
}

export function createActionHandler(entries: ActionModuleEntry[]) {
  let registry: Map<string, AnyFn> | null = null;

  function buildRegistry(): Map<string, AnyFn> {
    const map = new Map<string, AnyFn>();
    for (const { relPath, module } of entries) {
      for (const exportName of Object.keys(module)) {
        const value = module[exportName];
        if (typeof value !== 'function') continue;
        map.set(hashActionId(relPath, exportName), value as AnyFn);
      }
    }
    return map;
  }

  return defineEventHandler(async (event) => {
    const formMode = isFormContentType(getRequestHeader(event, 'content-type'));

    // --- CSRF gates -------------------------------------------------------
    // Form posts cannot carry custom headers; the header gate applies to RPC
    // mode only. Sec-Fetch-Site and Origin/Host checks apply to both modes.
    if (!formMode && getRequestHeader(event, 'x-litro-action') !== '1') {
      return sendError(event, new LitroActionError('Missing x-litro-action header', { status: 403 }));
    }
    const secFetchSite = getRequestHeader(event, 'sec-fetch-site');
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      return sendError(event, new LitroActionError('Cross-site action calls are not allowed', { status: 403 }));
    }
    const origin = getRequestHeader(event, 'origin');
    // Behind proxies that rewrite Host, the public host arrives in
    // x-forwarded-host (first value wins). Only trustworthy at the platform
    // level — Nitro presets set it appropriately.
    const forwardedHost = getRequestHeader(event, 'x-forwarded-host');
    const host = forwardedHost?.split(',')[0]?.trim() || getRequestHeader(event, 'host');
    if (origin) {
      let originHost: string | undefined;
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = undefined;
      }
      if (!host || originHost !== host) {
        return sendError(event, new LitroActionError('Origin does not match request host', { status: 403 }));
      }
    }

    // --- Lookup -----------------------------------------------------------
    registry ??= buildRegistry();
    const id = getRouterParam(event, 'id') ?? '';
    const fn = registry.get(id);
    if (!fn) {
      return sendError(event, new LitroActionError(`Unknown action: ${id}`, { status: 404 }));
    }

    // --- Form mode (no-JS progressive enhancement) -------------------------
    if (formMode) {
      try {
        return await handleFormMode(event, id, fn);
      } catch (err) {
        return sendError(event, err);
      }
    }

    // --- Deserialize args -------------------------------------------------
    let args: unknown[];
    try {
      const body = (await readRawBody(event)) ?? '';
      const parsed = deserializeValue(body);
      if (!Array.isArray(parsed)) throw new Error('Expected a serialized argument array');
      args = parsed;
    } catch (err) {
      return sendError(event, new LitroActionError('Malformed action request body', { status: 400, cause: err }));
    }

    // --- Dispatch ---------------------------------------------------------
    try {
      const config = (fn as unknown as Record<symbol, unknown>)[ACTION_CONFIG] as
        | ActionConfig<unknown, unknown>
        | undefined;
      const result = config
        ? await runAction(config, args[0], { event })
        : await fn(...args);
      if (isAsyncIterable(result)) {
        return streamResponse(event, result);
      }
      setResponseHeader(event, 'content-type', 'application/json; charset=utf-8');
      setResponseHeader(event, 'cache-control', 'no-store');
      return serializeValue(result);
    } catch (err) {
      return sendError(event, err);
    }
  });
}

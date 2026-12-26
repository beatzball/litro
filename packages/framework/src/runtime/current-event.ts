/**
 * The H3 event of the request being handled, for code that has no event at
 * hand, such as an action that a page's fetcher or an API route calls
 * in-process.
 *
 * Nitro's async context gives the web `Request`, not the event. The event and
 * its request share one `context` object, so `remember-event.ts` leaves the
 * event there at the start of every request.
 */
import type { H3Event } from 'nitro/h3';

const EVENT = Symbol.for('litro.h3Event');

export function rememberEvent(event: H3Event): void {
  (event.context as Record<symbol, unknown>)[EVENT] = event;
}

/**
 * Undefined outside a Nitro runtime (vitest, plain node scripts), and in an app
 * without `pagesPlugin`. A new event for the same request would not do: the
 * cookies and headers set on it never reach the response.
 */
export async function currentEvent(): Promise<H3Event | undefined> {
  try {
    const { useRequest } = await import('nitro/context');
    return (useRequest().context as Record<symbol, unknown> | undefined)?.[EVENT] as H3Event | undefined;
  } catch {
    return undefined;
  }
}

/**
 * The H3 event of the request being handled, for code that has no event at
 * hand, such as an action a page's fetcher calls in-process.
 *
 * Nitro's async context gives the web `Request`, not the event. The event and
 * its request share one `context` object, so the page handler leaves the event
 * there. A new event for the same request would read cookies well enough, but
 * the headers set on it would never reach the response.
 */
import { H3Event } from 'nitro/h3';

const EVENT = Symbol.for('litro.h3Event');

export function rememberEvent(event: H3Event): void {
  if (event.context) (event.context as Record<symbol, unknown>)[EVENT] = event;
}

/** Undefined outside a Nitro runtime (vitest, plain node scripts). */
export async function currentEvent(): Promise<H3Event | undefined> {
  try {
    const { useRequest } = await import('nitro/context');
    const request = useRequest();
    const known = (request.context as Record<symbol, unknown> | undefined)?.[EVENT];
    return (known as H3Event | undefined) ?? new H3Event(request);
  } catch {
    return undefined;
  }
}

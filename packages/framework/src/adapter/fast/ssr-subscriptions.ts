/**
 * adapter/fast/ssr-subscriptions.ts — stops FAST SSR from keeping every
 * rendered element in memory (server-only)
 *
 * In @microsoft/fast-element 2.x, `ElementController.forCustomElement()`
 * subscribes two closures per element to the element's definition, for changes
 * of `template` and `shadowOptions`, and never unsubscribes them. A definition
 * lives as long as the process, and each closure holds its element. In a
 * browser that is one entry per element on the page. A server makes new
 * elements for every request, so memory grows until the process dies.
 *
 * Those subscriptions let live elements render again when a definition gets a
 * new template. A server-rendered element is written out once and dropped, so
 * it has no use for them. This module skips them.
 *
 * FAST 3 fixes this upstream: it subscribes only while a template is still to
 * come, and tracks elements weakly. `@microsoft/fast-ssr` does not support
 * FAST 3 yet (1.0.0-beta.40 asks for ^2.10.3). Delete this file once it does.
 */

// First, as in runtime/LitroPage.ts: fast-element reads `document` on load.
import './ensure-dom.js';

import * as fastElement from '@microsoft/fast-element';

type ForCustomElement = (this: unknown, element: unknown, override?: boolean) => unknown;

interface Notifier {
  subscribe(subscriber: unknown, property?: unknown): void;
}

/** The parts of fast-element this touches. All optional: another version may
 *  not have them. */
export interface FastElementInternals {
  ElementController?: { forCustomElement?: unknown };
  FASTElementDefinition?: { getForInstance?: unknown };
  Observable?: { getNotifier?: unknown };
}

const patched = new WeakSet<object>();

/**
 * Wraps `ElementController.forCustomElement` so that it adds no per-element
 * subscriptions to a definition.
 *
 * Changes nothing when FAST does not look as expected: a missing function
 * leaves it as it is, and only the two known subscriptions are skipped, only
 * while `forCustomElement` itself runs.
 *
 * @returns whether the wrapper is in place.
 */
export function skipDefinitionSubscriptions(
  fast: FastElementInternals = fastElement as unknown as FastElementInternals,
): boolean {
  const controller = fast.ElementController;
  const definitions = fast.FASTElementDefinition;
  const observable = fast.Observable;
  if (
    typeof controller?.forCustomElement !== 'function' ||
    typeof definitions?.getForInstance !== 'function' ||
    typeof observable?.getNotifier !== 'function'
  ) {
    return false;
  }
  if (patched.has(controller)) return true;

  const original = controller.forCustomElement as ForCustomElement;

  /** The notifier to quiet for this element, if there is one. */
  function notifierFor(element: unknown): Notifier | undefined {
    const definition = (definitions as { getForInstance(el: unknown): unknown }).getForInstance(
      element,
    ) as { template?: unknown; templateOptions?: unknown } | undefined;
    if (!definition) return undefined;
    // This template arrives later, and the subscription is how the element
    // gets it.
    if (definition.template === undefined && definition.templateOptions === 'defer-and-hydrate') {
      return undefined;
    }
    const notifier = (observable as { getNotifier(source: unknown): Notifier }).getNotifier(
      definition,
    );
    return typeof notifier?.subscribe === 'function' && Object.isExtensible(notifier)
      ? notifier
      : undefined;
  }

  const wrapped: ForCustomElement = function (element, override) {
    const notifier = notifierFor(element);
    // An own `subscribe` means someone else has replaced it. Leave it alone.
    if (!notifier || Object.hasOwn(notifier, 'subscribe')) {
      return original.call(this, element, override);
    }
    const { subscribe } = notifier;
    notifier.subscribe = (subscriber, property) => {
      if (property !== 'template' && property !== 'shadowOptions') {
        subscribe.call(notifier, subscriber, property);
      }
    };
    try {
      return original.call(this, element, override);
    } finally {
      delete (notifier as Partial<Notifier>).subscribe;
    }
  };

  // Reflect.set reports a read-only property. A plain assignment would throw.
  if (!Reflect.set(controller, 'forCustomElement', wrapped)) return false;
  patched.add(controller);
  return true;
}

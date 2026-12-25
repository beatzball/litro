/**
 * A FAST element rendered on the server must be free to go once its HTML is
 * out. fast-element 2.x keeps each one through a subscription on its
 * definition, so a server grew by about 20 KB per request.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fastAdapter } from '../fast/index.js';
import {
  skipDefinitionSubscriptions,
  type FastElementInternals,
} from '../fast/ssr-subscriptions.js';

describe('FAST SSR memory', () => {
  const store = globalThis as Record<string, unknown>;
  const rendered: WeakRef<object>[] = [];

  beforeAll(async () => {
    // The same module the agent package uses, and the same order as the
    // manifest preamble: DOM shim, fastSSR(), guard, components.
    const { templateRenderer } = await import('../fast/ssr-init.js');
    store.__litro_fast_template_renderer__ = templateRenderer;
    const { FASTElement, html } = await import('@microsoft/fast-element');
    for (const [name, template] of [
      ['memory-page', html`<p>page</p><memory-bare></memory-bare>`],
      ['memory-bare', undefined],
    ] as const) {
      class Page extends FASTElement {
        constructor() {
          super();
          rendered.push(new WeakRef(this));
        }
      }
      Page.define({ name, template });
    }
  });
  afterAll(() => {
    delete store.__litro_fast_template_renderer__;
  });

  it('lets rendered elements be collected, with or without a template', async () => {
    let out = '';
    for (let i = 0; i < 100; i++) {
      out = '';
      for await (const chunk of fastAdapter.renderPage('memory-page', undefined)) out += chunk;
    }
    expect(out).toContain('<p>page</p>');
    expect(rendered).toHaveLength(200);

    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    await vi.waitFor(() => {
      gc();
      const alive = rendered.filter((ref) => ref.deref() !== undefined).length;
      // The last render may still be on the stack.
      expect(alive).toBeLessThanOrEqual(4);
    });
  });

  it('is part of the manifest preamble, after fastSSR() and before the pages', () => {
    const lines = fastAdapter.manifestPreamble!().split('\n');
    const call = lines.indexOf('_skipSubs();');
    expect(call).toBeGreaterThan(lines.findIndex((l) => l.includes('_fastSSR({')));
    expect(lines.join('\n')).toContain(
      "import { skipDefinitionSubscriptions as _skipSubs } from '@beatzball/litro/adapter/fast/ssr-subscriptions';",
    );
  });
});

describe('skipDefinitionSubscriptions', () => {
  /** A stand-in for fast-element that records who subscribes to what. */
  function fakeFast(definition: Record<string, unknown> = { template: {} }) {
    const subscribed: unknown[] = [];
    class Notifier {
      subscribe(_subscriber: unknown, property?: unknown) {
        subscribed.push(property);
      }
    }
    const notifier: { subscribe(subscriber: unknown, property?: unknown): void } = new Notifier();
    const fast = {
      ElementController: {
        forCustomElement(element: unknown): unknown {
          notifier.subscribe({}, 'template');
          notifier.subscribe({}, 'shadowOptions');
          notifier.subscribe({}, 'somethingNew');
          return element;
        },
      },
      FASTElementDefinition: { getForInstance: (): unknown => definition },
      Observable: { getNotifier: (): unknown => notifier },
    };
    return { fast, notifier, subscribed };
  }

  it('skips the two known subscriptions and keeps any other', () => {
    const { fast, notifier, subscribed } = fakeFast();
    expect(skipDefinitionSubscriptions(fast)).toBe(true);
    const element = {};

    expect(fast.ElementController.forCustomElement(element)).toBe(element);
    expect(subscribed).toEqual(['somethingNew']);

    // Outside forCustomElement the notifier works as before.
    notifier.subscribe({}, 'template');
    expect(subscribed).toEqual(['somethingNew', 'template']);
  });

  it('keeps the subscription of a definition that still waits for its template', () => {
    const { fast, subscribed } = fakeFast({
      template: undefined,
      templateOptions: 'defer-and-hydrate',
    });
    skipDefinitionSubscriptions(fast);
    fast.ElementController.forCustomElement({});

    expect(subscribed).toEqual(['template', 'shadowOptions', 'somethingNew']);
  });

  it('wraps once', () => {
    const { fast } = fakeFast();
    skipDefinitionSubscriptions(fast);
    const wrapped = fast.ElementController.forCustomElement;

    expect(skipDefinitionSubscriptions(fast)).toBe(true);
    expect(fast.ElementController.forCustomElement).toBe(wrapped);
  });

  it('restores the notifier when FAST throws', () => {
    const { fast, notifier } = fakeFast();
    const { subscribe } = notifier;
    fast.ElementController.forCustomElement = () => {
      throw new Error('no definition');
    };
    skipDefinitionSubscriptions(fast);

    expect(() => fast.ElementController.forCustomElement({})).toThrow('no definition');
    expect(notifier.subscribe).toBe(subscribe);
    expect(Object.hasOwn(notifier, 'subscribe')).toBe(false);
  });

  it.each<[string, (fast: ReturnType<typeof fakeFast>['fast']) => FastElementInternals]>([
    ['ElementController', ({ ElementController: _, ...rest }) => rest],
    ['forCustomElement', (fast) => ({ ...fast, ElementController: {} })],
    ['FASTElementDefinition', ({ FASTElementDefinition: _, ...rest }) => rest],
    ['getForInstance', (fast) => ({ ...fast, FASTElementDefinition: {} })],
    ['Observable', ({ Observable: _, ...rest }) => rest],
    ['getNotifier', (fast) => ({ ...fast, Observable: {} })],
    [
      'a writable forCustomElement',
      (fast) => ({ ...fast, ElementController: Object.freeze(fast.ElementController) }),
    ],
  ])('leaves FAST alone when it has no %s', (_missing, change) => {
    const { fast, subscribed } = fakeFast();
    const { forCustomElement } = fast.ElementController;
    const changed = change(fast);

    expect(skipDefinitionSubscriptions(changed)).toBe(false);
    forCustomElement({});
    expect(subscribed).toEqual(['template', 'shadowOptions', 'somethingNew']);
    if (changed.ElementController?.forCustomElement) {
      expect(changed.ElementController.forCustomElement).toBe(forCustomElement);
    }
  });

  it.each([
    ['no definition', () => undefined, undefined],
    ['a notifier without subscribe', undefined, () => ({})],
    ['no notifier', undefined, () => undefined],
  ])('calls straight through with %s', (_case, getForInstance, getNotifier) => {
    const { fast, subscribed } = fakeFast();
    if (getForInstance) fast.FASTElementDefinition.getForInstance = getForInstance;
    if (getNotifier) fast.Observable.getNotifier = getNotifier;
    skipDefinitionSubscriptions(fast);
    const element = {};

    expect(fast.ElementController.forCustomElement(element)).toBe(element);
    expect(subscribed).toEqual(['template', 'shadowOptions', 'somethingNew']);
  });
});

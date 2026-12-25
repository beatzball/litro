/**
 * adapter/fast/ssr-escape.ts — bound values reach the server HTML as text
 * (server-only)
 *
 * `@microsoft/fast-ssr` (checked: 1.0.0-beta.39 and beta.40) escapes a string
 * in an attribute and nothing else. It prints these as they are:
 *
 *   - a string between tags: `<p>${x => x.name}</p>`
 *   - an attribute value that is not a string, such as an array
 *   - `:className` and `:classList`
 *
 * So a name like `<img src=x onerror=...>` became an element of the page. In
 * the browser FAST writes the same value with `textContent`, as text.
 *
 * This module puts a check between a binding and the output. It wraps two
 * methods of the renderer's class. After the first call every renderer in the
 * process has it, also one that an app makes itself. If the library no longer
 * looks as expected, it throws. It never falls back to unescaped output.
 *
 * HTML on purpose stays HTML: a nested `html` template, and `html.partial()`
 * inside one, are not strings by the time they get here.
 */

/** What the renderer passes around. Written down here because fast-ssr does
 *  not export its types for it. */
interface BindingFactory {
  aspectType: number;
  targetAspect: string;
  dataBinding: { evaluate(source: unknown, context: unknown): unknown };
}

type RenderFactory = (
  factory: object,
  renderInfo: object,
  source: unknown,
  renderer: unknown,
  context: unknown,
) => Iterable<unknown>;

interface FactoryRenderer {
  render: RenderFactory;
}

interface OpCode {
  /** Static HTML. */
  value?: unknown;
  /** A binding or a directive. */
  factory?: object;
  /** Only on an attribute: whether it belongs to a custom element. */
  useCustomElementInstance?: boolean;
  /** The bindings on a `<template>` tag. */
  dynamicAttributes?: OpCode[];
}

interface RendererClass {
  getFactoryRenderer(factory: object): FactoryRenderer | null;
  renderOpCodes(codes: Iterable<OpCode>, ...rest: unknown[]): Iterable<unknown>;
  [ESCAPES]?: true;
}

/** Marks a renderer class that is already wrapped. Registered by name, so that
 *  a second copy of this module sees it too. */
const ESCAPES = Symbol.for('litro.fast.escapes-bound-values');

/** The parts of `@microsoft/fast-element` this needs. Passed in, because the
 *  package reads `document` while it loads (SSR-007). */
export interface FastElementParts {
  DOMAspect: Readonly<Record<'attribute' | 'property' | 'content' | 'tokenList', number>>;
  html: (strings: TemplateStringsArray, ...values: any[]) => any;
  repeat: (items: any, template: any) => unknown;
  render: (value: any, template: any) => unknown;
  FASTElement: new () => object;
  FASTElementDefinition: { compose(type: any, options: any): { define(): unknown } };
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

type RawTextElement = 'style' | 'script';

/**
 * Text inside `<style>` and `<script>`. The parser does not decode entities
 * there, so `&lt;` would stay `&lt;`. CSS and JavaScript have escapes of their
 * own, which mean the same character inside a string.
 *
 * Every `<` that could open or close a tag goes, one at the end of the value
 * too: the next binding could start with `/style>`. So the result has no tag
 * in it, wherever it lands.
 */
function escapeRawText(text: string, element: RawTextElement): string {
  return element === 'script'
    ? text.replace(/</g, '\\u003C')
    : // `(width < 40rem)` is valid CSS, and `<` before a space, a digit or `=`
      // never starts a tag.
      text.replace(/<(?![\s\d=])/g, '\\3C ');
}

/**
 * Where a binding sits.
 *
 * - `element`: an attribute of a custom element. The renderer sets it on the
 *   element, and escapes it when it prints the element's attributes.
 * - `attribute`: any other attribute.
 * - `content`: between tags.
 */
type Place = 'element' | 'attribute' | 'content';

const places = new WeakMap<object, Place>();

/** Bindings between the tags of a `<style>` or `<script>`. */
const rawTextBindings = new WeakMap<object, RawTextElement>();

/** The `<style>` or `<script>` that a page is inside of right now. Nested
 *  templates are rendered on their own and cannot see it. The key is the
 *  library's state object of one page render, so pages do not mix. */
const openRawText = new WeakMap<object, RawTextElement>();

const scanned = new WeakSet<object>();

/**
 * Notes where a binding sits.
 *
 * `html` makes a new object for each binding, but code can make one by hand
 * and use it twice. The library keeps the attribute name on that object, so
 * with two kinds of places it prints one as if it were the other: text inside
 * an opening tag, where `onerror=` needs no `<`. No escape is right for both.
 */
function setPlace(factory: object, place: Place): void {
  const known = places.get(factory);
  if (known !== undefined && known !== place) {
    throw new Error(
      '[litro:fast] One HTMLBindingDirective is used in two kinds of places, such as an ' +
        'attribute and text. Its value cannot be escaped for both. Make a directive for each place.',
    );
  }
  places.set(factory, place);
}

/** Notes where each binding of one template sits. */
function scan(codes: Iterable<OpCode>): void {
  if (scanned.has(codes)) return;

  let inside: RawTextElement | undefined;
  for (const code of codes) {
    if (typeof code.value === 'string') {
      const tags = code.value.matchAll(/<(\/?)(style|script)(?=[\s/>]|$)/gi);
      for (const [, slash, name] of tags) {
        const element = name.toLowerCase() as RawTextElement;
        if (!inside && !slash) inside = element;
        else if (slash && inside === element) inside = undefined;
      }
    } else if (code.factory) {
      if (code.useCustomElementInstance === undefined) {
        setPlace(code.factory, 'content');
        if (inside) rawTextBindings.set(code.factory, inside);
      } else {
        setPlace(code.factory, code.useCustomElementInstance ? 'element' : 'attribute');
      }
    }
    for (const { factory } of code.dynamicAttributes ?? []) {
      if (factory) setPlace(factory, 'attribute');
    }
  }
  // Last, so that a template that throws above throws every time.
  scanned.add(codes);
}

/** Renders something that may hold templates of its own, and lets those know
 *  that they are inside a `<style>` or `<script>`. */
function* renderInside(
  element: RawTextElement | undefined,
  renderInfo: object,
  output: Iterable<unknown>,
): Iterable<unknown> {
  const outer = openRawText.get(renderInfo);
  if (!element || outer) {
    yield* output;
    return;
  }
  openRawText.set(renderInfo, element);
  try {
    yield* output;
  } finally {
    openRawText.delete(renderInfo);
  }
}

function isBinding(factory: object): factory is BindingFactory {
  // `repeat()` and `render()` have a data binding as well, and inside a
  // `<style>` the library also gives them an aspect. They print a template.
  if ('templateBinding' in factory) return false;
  const { aspectType, dataBinding } = factory as Partial<BindingFactory>;
  return typeof aspectType === 'number' && typeof dataBinding?.evaluate === 'function';
}

function createSafeRenderer(
  original: FactoryRenderer,
  { DOMAspect }: FastElementParts,
): FactoryRenderer {
  return {
    *render(factory, renderInfo, source, renderer, context) {
      if (!isBinding(factory)) {
        // `repeat()`, `render()` and the like. They print templates, no values.
        const output = original.render(factory, renderInfo, source, renderer, context);
        yield* renderInside(rawTextBindings.get(factory), renderInfo, output);
        return;
      }
      const { aspectType, targetAspect, dataBinding } = factory;
      if (aspectType === DOMAspect.content && places.get(factory) === 'attribute') {
        // Another template has used this directive as text since it was scanned.
        setPlace(factory, 'content');
      }

      /** Lets the library print a value that is already known to be safe. */
      const pass = (value: unknown) =>
        original.render(
          { aspectType, targetAspect, dataBinding: { evaluate: () => value } },
          renderInfo,
          source,
          renderer,
          context,
        );

      if (aspectType === DOMAspect.content) {
        const value = dataBinding.evaluate(source, context);
        if (value === null || value === undefined) return;
        const element = rawTextBindings.get(factory) ?? openRawText.get(renderInfo);
        // The browser's own test for "this is a template, not text".
        if (typeof (value as { create?: unknown }).create === 'function') {
          yield* renderInside(element, renderInfo, pass(value));
          return;
        }
        const text = String(value);
        yield element ? escapeRawText(text, element) : escapeHtml(text);
      } else if (aspectType === DOMAspect.attribute) {
        const value = dataBinding.evaluate(source, context);
        // The library escapes a string here, and only a string.
        yield* pass(value === null || value === undefined ? value : String(value));
      } else if (
        (aspectType === DOMAspect.property || aspectType === DOMAspect.tokenList) &&
        (targetAspect === 'className' || targetAspect === 'classList')
      ) {
        yield `class="${escapeHtml(String(dataBinding.evaluate(source, context)))}"`;
      } else {
        // Events, boolean attributes and other properties print no value.
        yield* original.render(factory, renderInfo, source, renderer, context);
      }
    },
  };
}

/**
 * Makes FAST server rendering print bound values as text.
 *
 * Call it with any renderer from `fastSSR()`. It changes the class of that
 * renderer, once, and then renders a small page to see that the change works.
 *
 * @throws if the library does not look or behave as expected. A page that
 *   does not render is better than one that runs a visitor's HTML.
 */
export function escapeBoundValues(templateRenderer: object, fast: FastElementParts): void {
  const target = Object.getPrototypeOf(templateRenderer) as RendererClass;
  if (target[ESCAPES]) return;

  const { getFactoryRenderer, renderOpCodes } = target;
  if (typeof getFactoryRenderer !== 'function' || typeof renderOpCodes !== 'function') {
    throw unsupported('its template renderer has no getFactoryRenderer() or renderOpCodes()');
  }

  const safeRenderers = new WeakMap<object, FactoryRenderer>();

  target.renderOpCodes = function (codes, ...rest) {
    scan(codes);
    return renderOpCodes.call(this, codes, ...rest);
  };

  target.getFactoryRenderer = function (factory) {
    const original = getFactoryRenderer.call(this, factory);
    // The library compares the renderer of a custom element's binding with its
    // own by identity, so that one has to stay.
    if (!original || places.get(factory) === 'element') return original;
    let safe = safeRenderers.get(original);
    if (!safe) {
      safe = createSafeRenderer(original, fast);
      safeRenderers.set(original, safe);
    }
    return safe;
  };

  try {
    check(templateRenderer as Probe, fast);
  } catch (error) {
    Object.assign(target, { getFactoryRenderer, renderOpCodes });
    throw error;
  }
  Object.defineProperty(target, ESCAPES, { value: true });
}

interface Probe {
  render(template: unknown): Iterable<unknown>;
}

/**
 * Renders a value in every way that a template can hold one, and reads the
 * result. With a component: the library renders those through another method,
 * and hands them their values in a way of its own.
 */
function check(templateRenderer: Probe, fast: FastElementParts): void {
  const { html, repeat, render, FASTElement, FASTElementDefinition } = fast;
  const bad = '"<b>';

  let output: string;
  try {
    // The registry can outlive this module, in a dev server for example.
    let name = 'litro-escape-check';
    for (let i = 1; customElements.get(name); i++) name = `litro-escape-check-${i}`;
    class Check extends (FASTElement as new () => any) {}
    FASTElementDefinition.compose(Check, {
      name,
      template: html`<i title="${(x: any) => x.value}">${(x: any) => x.value}</i>`,
    }).define();

    const { partial } = html as unknown as { partial(html: string): unknown };
    const item = html`${(x: string) => x}`;
    const template = html`<i title="${() => [bad]}" :className="${() => bad}">${() => bad}${() =>
      html`<u></u>`}${repeat(() => [bad], item)}${render(() => bad, item)}</i><${partial(name)} title="${() =>
      bad}" :value="${() => bad}">${() => bad}</${partial(name)}>`;
    output = [...templateRenderer.render(template)].join('');
  } catch (error) {
    throw unsupported('a test template did not render', error);
  }
  // Five in the first element, two in the component's own template, one in its
  // content. A ninth is its attribute, and that one may be missing: the DOM
  // stand-in of `ensure-dom.ts`, if it loads first, does not keep attributes.
  const values = output.split('&quot;&lt;b&gt;').length - 1;
  if (output.includes('<b>') || values < 8 || !output.includes('<u></u>')) {
    throw unsupported(`a test template rendered as ${output}`);
  }
}

function unsupported(reason: string, cause?: unknown): Error {
  return new Error(
    '[litro:fast] Cannot make sure that bound values are escaped in server-rendered HTML: ' +
      `${reason}. The installed @microsoft/fast-ssr is probably a version Litro does not support. ` +
      'Litro is tested with 1.0.0-beta.39.',
    { cause },
  );
}

/**
 * The start check of `ssr-escape.ts` sees each way in which another version of
 * `@microsoft/fast-ssr` could print a value on its own (SSR-010).
 *
 * A file of its own, because the check runs once for each library class. The
 * refused versions come first: a refusal puts the class back as it was.
 */
import { beforeAll, expect, it } from 'vitest';
import type { FastElementParts } from '../fast/ssr-escape.js';

type Escape = typeof import('../fast/ssr-escape.js').escapeBoundValues;

let fast: typeof import('@microsoft/fast-element');
let fastSSR: any;
let escapeBoundValues: Escape;

beforeAll(async () => {
  await import('@microsoft/fast-ssr/install-dom-shim.js');
  fastSSR = (await import('@microsoft/fast-ssr')).default;
  fast = await import('@microsoft/fast-element');
  ({ escapeBoundValues } = await import('../fast/ssr-escape.js'));
});

/** A library version whose components differ. */
function withComponents(change: (renderer: any) => void): object {
  const { templateRenderer, ElementRenderer } = fastSSR({ renderMode: 'async' });
  templateRenderer.withDefaultElementRenderers(
    class extends ElementRenderer {
      constructor(...args: unknown[]) {
        super(...args);
        change(this);
      }
    },
  );
  return templateRenderer;
}

/** A library version with another renderer for one directive. */
function withDirective(matcher: unknown, print: (value: any) => string): object {
  const { templateRenderer } = fastSSR({ renderMode: 'async' });
  templateRenderer.withViewBehaviorFactoryRenderers({
    matcher,
    *render(directive: any, _info: unknown, source: unknown, _renderer: unknown, context: unknown) {
      yield print(directive.dataBinding.evaluate(source, context));
    },
  });
  return templateRenderer;
}

const versions: Record<string, () => object> = {
  'prints the template of a component itself': () =>
    withComponents((renderer) => {
      renderer.renderShadow = function* () {
        yield `<i title="&quot;&lt;b&gt;">${this.element.value}</i>`;
      };
    }),
  'does not hand a component its properties': () =>
    withComponents((renderer) => {
      renderer.setProperty = () => {};
    }),
  'prints the items of repeat() itself': () =>
    withDirective(fast.RepeatDirective, (items) => items.join('')),
  'prints the value of render() itself': () => withDirective(fast.RenderDirective, String),
};

for (const [name, version] of Object.entries(versions)) {
  it(`refuses a version that ${name}`, () => {
    expect(() => escapeBoundValues(version(), fast as unknown as FastElementParts)).toThrow(
      '[litro:fast]',
    );
  });
}

it('accepts the installed version', () => {
  const { templateRenderer } = fastSSR({ renderMode: 'async' });
  expect(() =>
    escapeBoundValues(templateRenderer, fast as unknown as FastElementParts),
  ).not.toThrow();
});

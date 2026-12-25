/**
 * A bound value reaches the server HTML as text, in all three adapters.
 *
 * `@microsoft/fast-ssr` prints a string between tags without escaping it, so
 * a visitor's `<img onerror>` ran in every reader's browser (SSR-010). The
 * tests parse the HTML the way a browser does and look at the result: the
 * text has to be the value, letter for letter, and no element may come from
 * it. That also catches a value that is escaped twice.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { FastElementParts } from '../fast/ssr-escape.js';
import { fastAdapter } from '../fast/index.js';
import { litAdapter } from '../lit/index.js';
import { elenaAdapter } from '../elena/index.js';

/** Leaves an attribute, a comment and each element whose text is not parsed
 *  as markup. The `&lt;` shows whether anything is decoded or escaped twice. */
const BAD = `"'><img src=x onerror=alert(1)>&lt;</style></script></title></textarea><!--`;

type Html = FastElementParts['html'];
type Fast = typeof import('@microsoft/fast-element');

let fast: Fast;
let html: Html;
let newRenderer: () => { render(template: unknown, info?: unknown, source?: unknown): Iterable<unknown> };
let parse: (markup: string) => Document;

beforeAll(async () => {
  await import('@microsoft/fast-ssr/install-dom-shim.js');
  const { default: fastSSR } = await import('@microsoft/fast-ssr');
  newRenderer = () => fastSSR({ renderMode: 'async' }).templateRenderer as never;
  (globalThis as Record<string, unknown>).__litro_fast_template_renderer__ = newRenderer();
  fast = await import('@microsoft/fast-element');
  html = fast.html as unknown as Html;

  // jsdom ships no types. A name TypeScript cannot follow keeps it out of the
  // type check.
  const jsdom: string = 'jsdom';
  const { JSDOM, VirtualConsole } = await import(jsdom);
  // A console of its own: jsdom reports the CSS that these tests break on purpose.
  parse = (markup) =>
    new JSDOM(`<!doctype html><body>${markup}`, { virtualConsole: new VirtualConsole() }).window
      .document;
});

let count = 0;

async function read(chunks: AsyncIterable<string>): Promise<string> {
  let out = '';
  for await (const chunk of chunks) out += chunk;
  return out;
}

/** Renders a page through the FAST adapter and returns its shadow HTML. */
async function fastPage(template: unknown, data: unknown = { bad: BAD }): Promise<string> {
  const name = `bound-page-${++count}`;
  class Page extends fast.FASTElement {
    serverData: any;
  }
  fast.FASTElementDefinition.compose(Page, { name, template: template as never }).define();
  const out = await read(fastAdapter.renderPage(name, data));
  const start = out.indexOf('shadowroot="open">') + 'shadowroot="open">'.length;
  return out.slice(start, out.lastIndexOf('</template>'));
}

const bad = (page: any) => page.serverData.bad;

describe('FAST: a value between tags', () => {
  const cases: Record<string, () => unknown> = {
    'a string': () => html`<p>${bad}</p>`,
    'a value in the template itself': () => html`<p>${BAD}</p>`,
    'an array': () => html`<p>${(page: any) => [bad(page)]}</p>`,
    'an object': () => html`<p>${(page: any) => ({ toString: () => bad(page) })}</p>`,
    'when()': () => html`${fast.when(() => true, html`<p>${bad}</p>` as never)}`,
    'repeat()': () =>
      html`${fast.repeat((page: any) => [bad(page)], html`<p>${(item: string) => item}</p>` as never)}`,
    'render()': () =>
      html`${fast.render((page: any) => page.serverData, html`<p>${(data: any) => data.bad}</p>` as never)}`,
    'a nested template': () => html`${() => html`<p>${bad}</p>`}`,
    '<title>': () => html`<title>${bad}</title>`,
    '<textarea>': () => html`<textarea>${bad}</textarea>`,
  };

  for (const [name, template] of Object.entries(cases)) {
    it(`${name} is text`, async () => {
      const { body } = parse(await fastPage(template()));
      expect(body.children).toHaveLength(1);
      expect(body.firstElementChild!.children).toHaveLength(0);
      expect(body.textContent).toBe(BAD);
    });
  }

  it('numbers, booleans and missing values print as before', async () => {
    const out = await fastPage(html`<p>${() => 5}|${() => false}|${() => null}|${() => undefined}</p>`);
    expect(out).toBe('<p>5|false||</p>');
  });
});

describe('FAST: a value in an attribute', () => {
  const cases: Record<string, [() => unknown, string, string]> = {
    'a string': [() => html`<a title="${bad}"></a>`, 'title', BAD],
    'text and a string': [() => html`<a title="a ${bad} b"></a>`, 'title', `a ${BAD} b`],
    'an array': [() => html`<a title="${(page: any) => [bad(page)]}"></a>`, 'title', BAD],
    ':className': [() => html`<a :className="${bad}"></a>`, 'class', BAD],
    ':classList': [() => html`<a :classList="${bad}"></a>`, 'class', BAD],
  };

  for (const [name, [template, attribute, expected]] of Object.entries(cases)) {
    it(`${name} stays in the attribute`, async () => {
      const { body } = parse(await fastPage(template()));
      expect(body.querySelectorAll('*')).toHaveLength(1);
      expect(body.firstElementChild!.getAttribute(attribute)).toBe(expected);
    });
  }

  it('holds on a <template> element too', async () => {
    const out = await fastPage(
      html`<i></i><template title="${(page: any) => [bad(page)]}">${bad}</template>`,
    );
    const template = parse(out).querySelector('template')!;
    expect(template.getAttribute('title')).toBe(BAD);
    expect(template.content.textContent).toBe(BAD);
  });
});

describe('FAST: a value handed to a component', () => {
  it('arrives unchanged and prints as text', async () => {
    class Child extends fast.FASTElement {
      label = '';
    }
    fast.Observable.defineProperty(Child.prototype, 'label');
    fast.FASTElementDefinition.compose(Child, {
      name: 'bound-child',
      template: html`<b>${(child: Child) => child.label}</b>` as never,
    }).define();

    const out = await fastPage(
      html`<bound-child title="${bad}" :label="${bad}">${bad}</bound-child>`,
    );
    const child = parse(out).querySelector('bound-child')!;
    expect(child.getAttribute('title')).toBe(BAD);
    // jsdom leaves a declarative shadow root as a plain template.
    const shadow = child.querySelector('template')!;
    expect(shadow.content.querySelector('b')!.textContent).toBe(BAD);
    expect(shadow.content.querySelectorAll('*')).toHaveLength(1);
    expect(child.textContent).toBe(BAD);
  });
});

describe('FAST: a value inside <style> or <script>', () => {
  it('cannot close the element', async () => {
    const templates = {
      style: html`<style>x${bad}</style><p>after</p>`,
      script: html`<script>x${bad}</script><p>after</p>`,
    };
    for (const [tag, template] of Object.entries(templates)) {
      const { body } = parse(await fastPage(template));
      expect([...body.querySelectorAll('*')].map((el) => el.localName)).toEqual([tag, 'p']);
      expect(body.querySelector('p')!.textContent).toBe('after');
    }
  });

  it('cannot close it with the help of the next values', async () => {
    // Three values: the second alone would lose its `<` before `img`, and that
    // hides a `<` left at the end of a value.
    const values = ['a<', '/style><', 'img src=x onerror=alert(1)>'];
    const out = await fastPage(
      html`<style>${() => values[0]}${() => values[1]}${() => values[2]}</style>`,
    );
    const { body } = parse(out);
    expect([...body.querySelectorAll('*')].map((el) => el.localName)).toEqual(['style']);
  });

  it('is CSS in a nested template too, and text again after it', async () => {
    const font = () => '"A & B"';
    const rule = html`a > b { font: ${font} }`;
    const out = await fastPage(
      html`<style>${fast.when(() => true, rule as never)}${fast.repeat(() => [1], rule as never)}${fast.render(() => 1, rule as never)}</style><p>${() => rule}${bad}</p>`,
    );
    const { body } = parse(out);
    // The library leaves its `<!--` and `-->` around a directive. CSS skips them.
    const css = body.querySelector('style')!.textContent!.replace(/<!--|-->/g, '');
    expect(css).toBe('a > b { font: "A & B" }'.repeat(3));
    expect(body.querySelector('p')!.textContent).toBe(`a > b { font: "A & B" }${BAD}`);
  });

  it('cannot close it from a nested template', async () => {
    for (const template of [
      html`<style>${() => html`x${bad}`}</style><p>after</p>`,
      html`<script>${() => html`x${bad}`}</script><p>after</p>`,
    ]) {
      const { body } = parse(await fastPage(template));
      expect(body.querySelectorAll('*')).toHaveLength(2);
      expect(body.querySelector('p')!.textContent).toBe('after');
    }
  });

  it('keeps quotes, ampersands and a range query in CSS', async () => {
    const css = '@media (width < 40rem) { a > b { font: "A & B" } }';
    const { body } = parse(await fastPage(html`<style>${() => css}</style>`));
    expect(body.querySelector('style')!.textContent).toBe(css);
  });

  it('keeps JSON data readable', async () => {
    const out = await fastPage(
      html`<script type="application/json">${(page: any) => JSON.stringify(page.serverData)}</script>`,
    );
    expect(JSON.parse(parse(out).querySelector('script')!.textContent!)).toEqual({ bad: BAD });
  });
});

describe('FAST: one directive object in two kinds of places', () => {
  // `html` makes a directive for each binding. Only code that makes one by hand
  // can share it, and the library itself mixes the two uses up.
  const shared = () =>
    new fast.HTMLBindingDirective(fast.oneWay((page: any) => page.serverData.bad)) as unknown;

  const templates: Record<string, (d: unknown) => unknown[]> = {
    "a component's attribute, then text": (d) => [html`<bound-role title="${d}"></bound-role><p>${d}</p>`],
    "text, then a component's attribute": (d) => [html`<p>${d}</p><bound-role title="${d}"></bound-role>`],
    'an attribute, then text': (d) => [html`<a title="${d}"></a><p>${d}</p>`],
    'text, then an attribute': (d) => [html`<p>${d}</p><a title="${d}"></a>`],
    'a <template> attribute, then text': (d) => [html`<i></i><template title="${d}"></template><p>${d}</p>`],
    "a component's attribute and a plain :className": (d) => [
      html`<bound-role title="${d}"></bound-role><a :className="${d}"></a>`,
    ],
    'two templates, text second': (d) => [html`<a title="${d}"></a>`, html`<p>${d}</p>`],
    'two templates, text first': (d) => [html`<p>${d}</p>`, html`<a title="${d}"></a>`],
    'two templates, a component first': (d) => [html`<bound-role title="${d}"></bound-role>`, html`<p>${d}</p>`],
  };

  for (const [name, make] of Object.entries(templates)) {
    it(`${name}: never markup`, async () => {
      if (!customElements.get('bound-role')) {
        class Role extends fast.FASTElement {}
        fast.FASTElementDefinition.compose(Role, { name: 'bound-role' }).define();
      }
      // An event handler in an attribute of its own needs no `<` at all.
      const data = { bad: 'x onerror=alert(1) <img src=x>' };
      const pages = make(shared());
      // Twice: an error on the first render must not wave the second one through.
      for (const page of [...pages, ...pages]) {
        const out = await fastPage(page, data).catch((error: Error) => {
          expect(error.message).toContain('[litro:fast]');
          return '';
        });
        const { body } = parse(out);
        expect(body.querySelector('img')).toBeNull();
        expect(body.querySelector('[onerror]')).toBeNull();
      }
    });
  }

  it('may repeat in the same kind of place', async () => {
    const d = shared();
    const { body } = parse(await fastPage(html`<p>${d}</p><b>${d}</b>`));
    expect(body.textContent).toBe(BAD + BAD);
  });
});

describe('FAST: HTML on purpose', () => {
  it('stays HTML in a nested template and in html.partial()', async () => {
    const partial = fast.html.partial;
    const out = await fastPage(
      html`<p>${() => html`<b>one</b>`}${() => html`${partial('<i>two</i>')}`}</p>`,
    );
    expect(out).toBe('<p><b>one</b><i>two</i></p>');
  });

  it('still prints nothing for :innerHTML', async () => {
    expect(await fastPage(html`<p :innerHTML="${() => '<b>x</b>'}"></p>`)).toBe('<p ></p>');
  });
});

describe('FAST: the renderer itself', () => {
  it('is safe when an app makes its own', () => {
    const out = [...newRenderer().render(html`<p>${(data: any) => data.bad}</p>`, undefined, { bad: BAD })].join('');
    expect(parse(out).body.textContent).toBe(BAD);
  });

  it('is made safe by the manifest preamble, which agent UI relies on', () => {
    const preamble = fastAdapter.manifestPreamble!();
    expect(preamble).toContain('@beatzball/litro/adapter/fast/ssr-escape');
    expect(preamble.indexOf('_escapeBound(')).toBeGreaterThan(preamble.indexOf('_fastSSR('));
  });

  it('refuses a library it does not know', async () => {
    const { escapeBoundValues } = await import('../fast/ssr-escape.js');
    class Renamed {
      *render() {}
    }
    expect(() => escapeBoundValues(new Renamed(), fast as never)).toThrow('[litro:fast]');

    // Has the methods, but prints without asking them.
    class Bypassed {
      getFactoryRenderer() {
        return null;
      }
      *renderOpCodes() {}
      *render() {
        yield `<i title="&quot;&lt;b&gt;" class="&quot;&lt;b&gt;">"<b><u></u></i>`;
      }
    }
    const before = { ...Object.getOwnPropertyDescriptors(Bypassed.prototype) };
    expect(() => escapeBoundValues(new Bypassed(), fast as never)).toThrow('[litro:fast]');
    expect(Object.getOwnPropertyDescriptors(Bypassed.prototype)).toEqual(before);
  });
});

describe('Lit and Elena print the same value as text', () => {
  it('Lit', async () => {
    const { html: lit, LitElement } = await import('lit');
    class Child extends LitElement {
      static override properties = { label: {} };
      declare label: string;
      override render() {
        return lit`<b>${this.label}</b>`;
      }
    }
    customElements.define('bound-lit-child', Child);
    class Page extends LitElement {
      override render() {
        return lit`<p title=${BAD} .className=${BAD}>${BAD}${[BAD]}</p><bound-lit-child .label=${BAD}></bound-lit-child>`;
      }
    }
    customElements.define('bound-lit', Page);

    const doc = parse(await read(litAdapter.renderPage('bound-lit', undefined)));
    const page = doc.querySelector('template')!.content;
    const p = page.querySelector('p')!;
    expect(p.textContent).toBe(BAD + BAD);
    expect([p.getAttribute('title'), p.className]).toEqual([BAD, BAD]);
    expect(page.querySelector('template')!.content.querySelector('b')!.textContent).toBe(BAD);
    expect(doc.querySelector('img')).toBeNull();
    expect(page.querySelector('img')).toBeNull();
  });

  it('Elena, where a value also passes through an attribute of a nested component', async () => {
    const { html: elena, Elena, unsafeHTML } = await import('@elenajs/core');
    const registry = new Map<string, unknown>();
    (globalThis as Record<string, unknown>).__litro_elena_ce_map__ = registry;
    const Base = Elena(HTMLElement as never) as unknown as new () => { innerHTML: string };
    registry.set(
      'bound-elena-child',
      class extends Base {
        static props = ['label', 'items'];
        label = '';
        items: string[] = [];
        render() {
          return elena`<b>${this.label}</b><i>${this.items.map((item) => elena`<u>${item}</u>`)}</i><s>${unsafeHTML(this.innerHTML)}</s>`;
        }
      },
    );
    registry.set(
      'bound-elena',
      class extends Base {
        static props = ['serverData'];
        declare serverData: { bad: string };
        render() {
          const { bad: value } = this.serverData;
          return elena`<p title="${value}">${value}${[value]}</p><bound-elena-child label="${value}" items="${JSON.stringify([value])}">${value}</bound-elena-child>`;
        }
      },
    );

    const { body } = parse(await read(elenaAdapter.renderPage('bound-elena', { bad: BAD })));
    expect(body.querySelector('p')!.textContent).toBe(BAD + BAD);
    expect(body.querySelector('p')!.getAttribute('title')).toBe(BAD);
    expect(body.querySelector('bound-elena-child')!.getAttribute('label')).toBe(BAD);
    for (const tag of ['b', 'u', 's']) expect(body.querySelector(tag)!.textContent).toBe(BAD);
    expect(body.querySelector('img')).toBeNull();
  });
});

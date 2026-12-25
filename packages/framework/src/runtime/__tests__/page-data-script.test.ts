// @vitest-environment jsdom
/**
 * Page data never changes where its own `<script>` ends (NITRO-006).
 *
 * A search for `</script` in the output is not enough: `<!--<script>` in the
 * data has no closing tag in it, and it still made the page blank. So these
 * tests read the page with an HTML parser.
 */
import { describe, expect, it } from 'vitest';
import { buildShell } from '../shell.js';

/** Parses a page that carries `data`. */
function open(data: unknown): Document {
  const { head, foot } = buildShell('page-x', '', { serverDataJson: JSON.stringify(data) });
  return new DOMParser().parseFromString(`${head}<main>page</main>${foot}`, 'text/html');
}

function readData(page: Document): unknown {
  return JSON.parse(page.getElementById('__litro_data__')!.textContent!);
}

describe('page data in the HTML shell', () => {
  const texts = {
    'a comment and a script tag': '<!--<script>',
    'the same in mixed case, with a space': '<!-- <ScRiPt >',
    'a closing tag': '</script><img src=x>',
    'a closing tag in upper case': '</SCRIPT >',
    'a full script in a comment': '<!--<script>x</script>-->',
    'HTML that needs no escape': '<p class="a">1 < 2</p><!- - x -->',
  };

  for (const [name, text] of Object.entries(texts)) {
    it(`survives ${name}`, () => {
      const page = open({ text });
      expect(page.querySelector('main')?.textContent).toBe('page');
      expect(page.querySelector('img')).toBeNull();
      expect(readData(page)).toEqual({ text });
    });
  }

  it('survives the pieces of a tag in every order', () => {
    const pieces = ['<', '<!--', '/', 'script', 'SCRIPT', '>', ' '];
    let all = [''];
    for (let i = 0; i < 4; i++) all = all.flatMap((text) => pieces.map((piece) => text + piece));

    const script = /<script type="application\/json"[^>]*>.*\n/;
    const broken = all.filter((text) => {
      // Only the data element, or 2401 whole pages take too long.
      const { head } = buildShell('page-x', '', { serverDataJson: JSON.stringify({ text }) });
      const page = new DOMParser().parseFromString(`${head.match(script)![0]}<main>`, 'text/html');
      const data = page.querySelector('main') && page.getElementById('__litro_data__')?.textContent;
      return !data || JSON.parse(data).text !== text;
    });
    expect(broken).toEqual([]);
  });

  it('leaves other HTML in the data as it is', () => {
    const html = '<p>one</p><ul><li>two</li></ul>';
    const { head } = buildShell('page-x', '', { serverDataJson: JSON.stringify({ html }) });
    expect(head).toContain(html);
  });
});

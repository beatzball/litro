import { afterEach, describe, expect, it, vi } from 'vitest';
import type { H3Event } from 'nitro/h3';
import { readFile } from 'node:fs/promises';
import { MONA_SANS_BOLD } from '../og-font.js';
import { createOgHandler, needsSystemFonts } from '../og-handler.js';
import type { OgHandlerConfig } from '../og-handler.js';

// Real Satori and real resvg. The wrapper only records what the handler asks
// for, and can force the setting to compare the two images.
const seen = vi.hoisted(() => ({ loadSystemFonts: [] as unknown[], force: undefined as boolean | undefined }));
vi.mock('@resvg/resvg-js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@resvg/resvg-js')>();
  return {
    Resvg: class extends real.Resvg {
      constructor(svg: string, options: { font?: { loadSystemFonts?: boolean } }) {
        seen.loadSystemFonts.push(options.font?.loadSystemFonts);
        super(svg, { ...options, font: { loadSystemFonts: seen.force ?? options.font?.loadSystemFonts } });
      }
    },
  };
});
vi.mock('nitro/h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('nitro/h3')>()),
  setResponseHeader: vi.fn(),
  getRequestURL: () => new URL('http://localhost/__og/blog/post.png'),
  getQuery: () => ({
    title: 'Caf\u00e9 & <text> in a title',
    description: 'A description that is long enough to be drawn on the card.',
    type: 'article',
  }),
}));

afterEach(() => {
  seen.loadSystemFonts = [];
  seen.force = undefined;
});

async function render(config: OgHandlerConfig = {}): Promise<Buffer> {
  return Buffer.from((await createOgHandler(config)({} as H3Event)) as Uint8Array);
}

const base64 = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const SHAPE_LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36"><rect width="36" height="36" fill="red"/></svg>';
const TEXT_LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36"><text y="30" font-size="30" fill="red">L</text></svg>';

describe('OG image fonts', () => {
  it('carries the default font in the code, the same as the font file', async () => {
    const file = await readFile(new URL('../../../assets/MonaSans-Bold.woff', import.meta.url));
    expect(MONA_SANS_BOLD).toBe(file.toString('base64'));
  });

  it('draws the default card without system fonts, byte for byte the same', async () => {
    const card = await render({ siteName: 'Site' });
    seen.force = true;
    const withSystemFonts = await render({ siteName: 'Site' });
    expect(seen.loadSystemFonts).toEqual([false, false]);
    expect(card.length).toBeGreaterThan(5000);
    expect(card.equals(withSystemFonts)).toBe(true);
  });

  it('skips them for an SVG logo made of shapes', async () => {
    await render({ logoDataUri: base64(SHAPE_LOGO) });
    expect(seen.loadSystemFonts).toEqual([false]);
  });

  it('loads them for an SVG logo with a text element', async () => {
    await render({ logoDataUri: base64(TEXT_LOGO) });
    expect(seen.loadSystemFonts).toEqual([true]);
  });
});

describe('needsSystemFonts', () => {
  it.each([
    ['a text element', '<svg><text x="1">a</text></svg>', true],
    ['a prefixed text element', '<svg:svg><svg:text>a</svg:text></svg:svg>', true],
    ['a percent-encoded image', `<image href="data:image/svg+xml;utf8,${encodeURIComponent(TEXT_LOGO)}"/>`, true],
    ['an escaped image', '<image href="data:image/svg+xml,&lt;svg>&lt;text>a&lt;/text>"/>', true],
    ['a base64 image', `<image href="${base64(TEXT_LOGO)}"/>`, true],
    ['an image in an image', `<image href="${base64(`<svg><image href="${base64(TEXT_LOGO)}"/></svg>`)}"/>`, true],
    ['paths only', '<svg><path d="M0 0"/><mask id="satori_text"/></svg>', false],
    ['an image of shapes', `<image href="${base64(SHAPE_LOGO)}"/>`, false],
    ['a PNG', '<image href="data:image/png;base64,PHRleHQ+"/>', false],
  ])('%s', (_name, svg, expected) => {
    expect(needsSystemFonts(svg)).toBe(expected);
  });
});

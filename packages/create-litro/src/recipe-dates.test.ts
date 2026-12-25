/**
 * A post date is a calendar day, stored as midnight UTC. Formatted in a zone
 * west of UTC it shows the day before, and a UTC server and its reader then
 * disagree (CONTENT-002).
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const RECIPES = fileURLToPath(new URL('../recipes/', import.meta.url));

// Imported by path at run time: a template file is not part of this package's
// TypeScript project, so a static import does not compile.
type Format = (date: Date | string) => string;
const DATE_UTILS = join(RECIPES, 'starlight/template/src/date-utils.ts');
let formatDate: Format;
let isoDate: Format;

describe('recipe dates, read west of UTC', () => {
  const zone = process.env.TZ;
  beforeAll(async () => {
    process.env.TZ = 'America/Los_Angeles';
    ({ formatDate, isoDate } = await import(DATE_UTILS) as { formatDate: Format; isoDate: Format });
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  // The server holds a Date; the client holds the string it became in JSON.
  const stored = new Date('2026-01-15');
  for (const [form, value] of [['a Date', stored], ['its JSON string', stored.toJSON()]] as const) {
    it(`starlight shows the written day for ${form}`, () => {
      expect(new Date(value).getDate(), 'the zone took effect').toBe(14);
      expect(formatDate(value)).toBe('January 15, 2026');
      expect(isoDate(value)).toBe('2026-01-15');
    });
  }

  it('no recipe page formats a date in the reader’s zone', async () => {
    const offenders: string[] = [];
    let seen = 0;
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        else if (path.endsWith('.ts')) {
          const source = await readFile(path, 'utf8');
          for (const call of source.matchAll(/\.toLocaleDateString\(([\s\S]*?)\)[};]/g)) {
            seen += 1;
            if (!call[1]!.includes("timeZone: 'UTC'")) offenders.push(relative(RECIPES, path));
          }
        }
      }
    };
    await walk(RECIPES);
    expect(seen).toBeGreaterThanOrEqual(5);
    expect(offenders).toEqual([]);
  });
});

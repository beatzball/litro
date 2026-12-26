/**
 * Unit tests for buildShell() in shell.ts.
 *
 * buildShell() is a pure function (string in, string out) so no mocking is
 * required — it runs in the default Node environment.
 *
 * Run with: pnpm --filter litro test
 */

import { describe, it, expect } from 'vitest';
import { buildShell } from '../shell.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Call buildShell with minimal required arguments. */
function buildDefault(
  componentTag = 'page-home',
  options?: Parameters<typeof buildShell>[2],
) {
  return buildShell(componentTag, '', options);
}

// ---------------------------------------------------------------------------
// Return shape
// ---------------------------------------------------------------------------

describe('buildShell — return shape', () => {
  it('returns an object with head and foot string properties', () => {
    const shell = buildDefault();
    expect(shell).toHaveProperty('head');
    expect(shell).toHaveProperty('foot');
    expect(typeof shell.head).toBe('string');
    expect(typeof shell.foot).toBe('string');
  });

  it('head is non-empty', () => {
    const { head } = buildDefault();
    expect(head.length).toBeGreaterThan(0);
  });

  it('foot is non-empty', () => {
    const { foot } = buildDefault();
    expect(foot.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// head — DSD polyfill
// ---------------------------------------------------------------------------

describe('buildShell — head: DSD polyfill', () => {
  it('ships no HTML comment around the polyfill', () => {
    const { head } = buildDefault();
    // The rationale for the plain synchronous script lives in shell.ts as a
    // TypeScript comment. The shell must not put it on the wire.
    expect(head).not.toContain('<!--');
  });

  it('contains an inline <script> tag with the DSD polyfill', () => {
    const { head } = buildDefault();
    // The polyfill checks for shadowRootMode on HTMLTemplateElement
    expect(head).toContain('HTMLTemplateElement.prototype.hasOwnProperty');
  });

  it('polyfill is a plain (non-module) <script> tag', () => {
    const { head } = buildDefault();
    // Must be a synchronous inline script, NOT type="module" — deferred
    // scripts arrive after the parser processes DSD templates.
    // Locate the polyfill script (contains MutationObserver or shadowRootMode)
    const polyfillScriptMatch = head.match(/<script>([^<]*MutationObserver[^<]*)<\/script>/);
    expect(polyfillScriptMatch).not.toBeNull();
    // Confirm there is no type="module" on this specific script tag
    expect(head).not.toMatch(/<script[^>]*type="module"[^>]*>[^<]*MutationObserver/);
  });

  it('polyfill uses a MutationObserver', () => {
    const { head } = buildDefault();
    expect(head).toContain('MutationObserver');
  });
});

// ---------------------------------------------------------------------------
// head — DSD polyfill opt-out (light DOM adapters)
// ---------------------------------------------------------------------------

describe('buildShell — head: DSD polyfill opt-out', () => {
  it('omits the DSD polyfill when includeDSDPolyfill is false', () => {
    const { head } = buildDefault('page-home', { includeDSDPolyfill: false });
    // The DSD polyfill specifically checks for shadowRootMode on HTMLTemplateElement.
    // The skip link script also uses MutationObserver, so we check for the DSD-specific string.
    expect(head).not.toContain('HTMLTemplateElement.prototype.hasOwnProperty');
    expect(head).not.toContain('shadowrootmode');
  });

  it('still includes title, meta, and other head content when DSD polyfill is excluded', () => {
    const { head } = buildDefault('page-home', {
      includeDSDPolyfill: false,
      title: 'No Polyfill',
    });
    expect(head).toContain('<title>No Polyfill</title>');
    expect(head).toContain('<meta charset="UTF-8"');
  });

  it('includes the DSD polyfill by default (includeDSDPolyfill not specified)', () => {
    const { head } = buildDefault();
    expect(head).toContain('HTMLTemplateElement.prototype.hasOwnProperty');
  });

  it('includes the DSD polyfill when includeDSDPolyfill is explicitly true', () => {
    const { head } = buildDefault('page-home', { includeDSDPolyfill: true });
    expect(head).toContain('HTMLTemplateElement.prototype.hasOwnProperty');
  });
});

// ---------------------------------------------------------------------------
// head — no separate hydration support script
// ---------------------------------------------------------------------------

describe('buildShell — head: hydration support', () => {
  it('does NOT include a separate lit-element-hydrate-support.js script tag', () => {
    // The hydrate-support module is the first import in app.ts and is bundled
    // into app.js. A separate <script> tag is unnecessary and would 404.
    const { head } = buildDefault();
    expect(head).not.toContain('lit-element-hydrate-support.js');
  });
});

// ---------------------------------------------------------------------------
// head — <title>
// ---------------------------------------------------------------------------

describe('buildShell — head: <title>', () => {
  it('defaults to <title>Litro</title> when no title option is provided', () => {
    const { head } = buildDefault();
    expect(head).toContain('<title>Litro</title>');
  });

  it('uses the provided title option', () => {
    const { head } = buildDefault('page-blog', { title: 'My Blog' });
    expect(head).toContain('<title>My Blog</title>');
  });

  it('does not contain the default title when a custom title is given', () => {
    const { head } = buildDefault('page-about', { title: 'About Us' });
    expect(head).not.toContain('<title>Litro</title>');
    expect(head).toContain('<title>About Us</title>');
  });
});

// ---------------------------------------------------------------------------
// head — serverDataJson injection
// ---------------------------------------------------------------------------

describe('buildShell — head: serverDataJson', () => {
  it('omits the __litro_data__ script when serverDataJson is not provided', () => {
    const { head } = buildDefault();
    expect(head).not.toContain('__litro_data__');
  });

  it('includes <script id="__litro_data__"> when serverDataJson is provided', () => {
    const json = JSON.stringify({ message: 'Hello from the server', timestamp: 42 });
    const { head } = buildDefault('page-home', { serverDataJson: json });
    expect(head).toContain('id="__litro_data__"');
  });

  it('embeds the JSON content inside the script tag', () => {
    const data = { message: 'Hello from the server', count: 7 };
    const json = JSON.stringify(data);
    const { head } = buildDefault('page-home', { serverDataJson: json });
    expect(head).toContain(json);
  });

  it('uses type="application/json" for the data script tag', () => {
    const { head } = buildDefault('page-home', { serverDataJson: '{"key":"val"}' });
    expect(head).toContain('type="application/json"');
  });

  it('escapes </script sequences in the JSON to prevent early script termination', () => {
    // If page data (e.g. rendered CHANGELOG HTML) contains </script, the HTML
    // parser would terminate the <script type="application/json"> element early,
    // corrupting the JSON and causing getServerData() to return null.
    // The fix: write its `<` as \u003c (valid JSON escape, safe in HTML).
    const json = JSON.stringify({ html: '<code>&lt;/script&gt;</code>', raw: '</script>' });
    const { head } = buildDefault('page-home', { serverDataJson: json });
    // Must not contain the literal </script sequence inside the data element
    const dataScript = head.match(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? '';
    expect(dataScript).not.toMatch(/<\/script/i);
    // Must still be parseable JSON that round-trips correctly
    const parsed = JSON.parse(dataScript) as { html: string; raw: string };
    expect(parsed.raw).toBe('</script>');
  });

  it('the data script appears inside <head> (before </head>)', () => {
    const { head } = buildDefault('page-home', { serverDataJson: '{"x":1}' });
    const dataIdx = head.indexOf('__litro_data__');
    const headCloseIdx = head.indexOf('</head>');
    expect(dataIdx).toBeGreaterThan(-1);
    expect(dataIdx).toBeLessThan(headCloseIdx);
  });
});

// ---------------------------------------------------------------------------
// head — extra head HTML injection
// ---------------------------------------------------------------------------

describe('buildShell — head: extra head HTML', () => {
  it('injects the head option string into <head>', () => {
    const { head } = buildDefault('page-home', {
      head: '<meta name="description" content="Test page" />',
    });
    expect(head).toContain('<meta name="description" content="Test page" />');
  });
});

// ---------------------------------------------------------------------------
// foot — app bundle script
// ---------------------------------------------------------------------------

describe('buildShell — foot: app bundle', () => {
  it('defaults to /_litro/app.js when no appScriptUrl is provided', () => {
    const { foot } = buildDefault();
    expect(foot).toContain('src="/_litro/app.js"');
  });

  it('default app script is type="module"', () => {
    const { foot } = buildDefault();
    expect(foot).toContain('<script type="module" src="/_litro/app.js">');
  });

  it('uses appScriptUrl option when provided', () => {
    const { foot } = buildDefault('page-home', { appScriptUrl: '/app.ts' });
    expect(foot).toContain('src="/app.ts"');
    expect(foot).not.toContain('src="/_litro/app.js"');
  });
});

// ---------------------------------------------------------------------------
// foot — bodyScript (per-page synchronous end-of-body script)
// ---------------------------------------------------------------------------

describe('buildShell — foot: bodyScript', () => {
  const BODY_SCRIPT = '<script>window.__prePaint = true;</script>';

  it('emits bodyScript in the foot when provided', () => {
    const { foot } = buildDefault('page-home', { bodyScript: BODY_SCRIPT });
    expect(foot).toContain(BODY_SCRIPT);
  });

  it('emits bodyScript BEFORE the app-bundle script tag', () => {
    const { foot } = buildDefault('page-home', { bodyScript: BODY_SCRIPT });
    const bodyScriptIdx = foot.indexOf(BODY_SCRIPT);
    const appScriptIdx = foot.indexOf('<script type="module" src="/_litro/app.js">');
    expect(bodyScriptIdx).toBeGreaterThan(-1);
    expect(appScriptIdx).toBeGreaterThan(-1);
    expect(bodyScriptIdx).toBeLessThan(appScriptIdx);
  });

  it('emits bodyScript exactly once', () => {
    const { head, foot } = buildDefault('page-home', { bodyScript: BODY_SCRIPT });
    expect(head).not.toContain(BODY_SCRIPT);
    expect(foot.split(BODY_SCRIPT).length - 1).toBe(1);
  });

  it('foot is byte-for-byte unchanged when bodyScript is omitted', () => {
    const { foot: withUndefined } = buildDefault('page-home', { bodyScript: undefined });
    const { foot: withoutOption } = buildDefault('page-home');
    expect(withUndefined).toBe(withoutOption);
  });
});

// ---------------------------------------------------------------------------
// foot — document closing
// ---------------------------------------------------------------------------

describe('buildShell — foot: document closing', () => {
  it('contains </body></html> (or equivalent with whitespace)', () => {
    const { foot } = buildDefault();
    // Allow whitespace between closing tags
    expect(foot).toMatch(/<\/body>[\s\S]*<\/html>/);
  });

  it('contains </body>', () => {
    const { foot } = buildDefault();
    expect(foot).toContain('</body>');
  });

  it('contains </html>', () => {
    const { foot } = buildDefault();
    expect(foot).toContain('</html>');
  });

  it('ships no HTML comment', () => {
    const { foot } = buildDefault('page-about');
    // The foot used to close with `<!-- /page-about -->`. Nothing read it and
    // it shipped on every page, so the shell now emits no comment at all.
    expect(foot).not.toContain('<!--');
    expect(foot).not.toContain('page-about');
  });
});

// ---------------------------------------------------------------------------
// head — structural validity
// ---------------------------------------------------------------------------

describe('buildShell — structural validity', () => {
  it('head starts with <!DOCTYPE html>', () => {
    const { head } = buildDefault();
    expect(head.trimStart().startsWith('<!DOCTYPE html>')).toBe(true);
  });

  it('head contains <html lang="en">', () => {
    const { head } = buildDefault();
    expect(head).toContain('<html lang="en">');
  });

  it('head contains charset meta tag', () => {
    const { head } = buildDefault();
    expect(head).toContain('<meta charset="UTF-8"');
  });

  it('head contains viewport meta tag', () => {
    const { head } = buildDefault();
    expect(head).toContain('name="viewport"');
  });

  it('head opens <body>', () => {
    const { head } = buildDefault();
    expect(head).toContain('<body');
  });

  it('bodyAttrs option adds attributes to the <body> tag', () => {
    const { head } = buildDefault('page-home', { bodyAttrs: 'class="dark-mode"' });
    expect(head).toContain('<body class="dark-mode">');
  });
});

// ---------------------------------------------------------------------------
// LITRO_BASE_PATH env var support (create-page-handler integration)
// ---------------------------------------------------------------------------

describe('LITRO_BASE_PATH env var — appScriptUrl derivation', () => {
  it('default appScriptUrl is /_litro/app.js when no env var set', () => {
    const { foot } = buildDefault('page-home');
    expect(foot).toContain('src="/_litro/app.js"');
  });

  it('appScriptUrl option overrides the default (simulates basePath usage)', () => {
    const { foot } = buildDefault('page-home', { appScriptUrl: '/litro/_litro/app.js' });
    expect(foot).toContain('src="/litro/_litro/app.js"');
    expect(foot).not.toContain('src="/_litro/app.js"');
  });
});

// ---------------------------------------------------------------------------
// Concatenation sanity check
// ---------------------------------------------------------------------------

describe('buildShell — head + foot concatenation', () => {
  it('concatenating head, content, and foot forms a complete HTML document', () => {
    const { head, foot } = buildDefault('page-home', { title: 'Concat Test' });
    const fakeContent = '<page-home></page-home>';
    const html = head + fakeContent + foot;

    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<title>Concat Test</title>');
    expect(html).toContain('<page-home></page-home>');
    expect(html).toContain('</html>');
  });
});

// ---------------------------------------------------------------------------
// Skip links — landmark
// ---------------------------------------------------------------------------

describe('buildShell — skip links', () => {
  /**
   * Bare anchors at the top of <body> sit outside every landmark, which is
   * what axe-core's `region` rule reports. It reported it on every page a
   * Litro app served.
   */
  it('wraps the skip links in a navigation landmark', () => {
    const { head } = buildDefault();

    expect(head).toContain('<nav class="skip-links" aria-label="Skip links">');
    expect(head).toContain('<a class="skip-link" href="#_litro_main">Skip to content</a>');
    // The anchors are inside the landmark, not beside it.
    const nav = head.slice(head.indexOf('<nav class="skip-links"'), head.indexOf('</nav>'));
    expect(nav).toContain('href="#_litro_main"');
  });

  /**
   * Nearly every Litro page already has a site <nav>. Two navigation
   * landmarks with no name are announced identically, so the label is what
   * lets a reader tell them apart.
   */
  it('names the landmark so it is distinct from a site nav', () => {
    const { head } = buildDefault();
    expect(head).toMatch(/<nav[^>]*aria-label="Skip links"/);
  });

  it('keeps every link a site passes, in order, inside the one landmark', () => {
    const { head } = buildDefault('page-home', {
      skipLinks: [
        { label: 'Skip to content', href: '#_litro_main' },
        { label: 'Skip to navigation', href: '#_litro_nav' },
        { label: 'Skip to search', href: '#_litro_search' },
      ],
    });

    expect(head.match(/<nav class="skip-links"/g)).toHaveLength(1);
    const nav = head.slice(head.indexOf('<nav class="skip-links"'), head.indexOf('</nav>'));
    expect(nav.indexOf('#_litro_main')).toBeLessThan(nav.indexOf('#_litro_nav'));
    expect(nav.indexOf('#_litro_nav')).toBeLessThan(nav.indexOf('#_litro_search'));
  });

  /**
   * An empty landmark is announced and leads nowhere, so it is worse than no
   * landmark at all.
   */
  it('emits no landmark when a site asks for no skip links', () => {
    const { head } = buildDefault('page-home', { skipLinks: [] });

    expect(head).not.toContain('<nav');
    expect(head).not.toContain('skip-link"');
  });

  /**
   * The inline script finds the links with `.skip-link[href^="#"]` and with
   * `closest('.skip-link')`. Both still work through a wrapper, but the class
   * has to stay on the anchor for either to match.
   */
  it('leaves the class on the anchor so the shell script still finds it', () => {
    const { head } = buildDefault();

    expect(head).toContain(`querySelectorAll('.skip-link[href^="#"]')`);
    expect(head).toContain("closest('.skip-link')");
    expect(head).toMatch(/<a class="skip-link" href="#_litro_main">/);
  });
});

describe('buildShell — the title of the app\'s page handler', () => {
  it('is on the outlet when there is one, escaped once', () => {
    const { head } = buildDefault('page-home', { handlerTitle: 'My "Q &amp; A" App' });
    expect(head).toContain(' data-litro-title="My &quot;Q &amp;amp; A&quot; App">');
  });

  it('is not there by default', () => {
    expect(buildDefault().head).not.toContain('data-litro-title');
  });
});

describe('buildShell — the dev refresh script', () => {
  it('is there only when asked for', () => {
    expect(buildDefault('page-home', { devRefresh: true }).head).toContain('/@vite/client');
    const { head, foot } = buildDefault();
    expect(head + foot).not.toContain('@vite');
  });
});

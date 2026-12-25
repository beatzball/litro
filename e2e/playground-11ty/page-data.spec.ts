import { test, expect } from '@playwright/test';

/** Page data is written into the HTML, so it carries what the page renders and no more. */
test('list pages send no post bodies', async ({ request }) => {
  for (const path of ['/', '/blog']) {
    const html = await (await request.get(path)).text();
    const data = html.match(/id="__litro_data__">([\s\S]*?)<\/script>/)![1]!;
    expect(data, path).toContain('"title"');
    expect(data, path).not.toContain('"body"');
    expect(data, path).not.toContain('"rawBody"');
  }
});

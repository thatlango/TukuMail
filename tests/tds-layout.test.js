import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../apps/web/index.html', import.meta.url), 'utf8');

test('Mail loads the shared theme before product overrides', () => {
  assert.match(html, /href="\.\/tds-2\.0\.css"[\s\S]*href="\.\/tds-mail\.css"/);
  assert.match(html, /<body data-product="tukumail">/);
});

test('Mail keeps a single page title inside the responsive content frame', () => {
  assert.equal(html.match(/<h1\b/g)?.length, 1);
  assert.match(html, /<main class="tds-frame">[\s\S]*<h1 class="t-page-title">[^<]+<\/h1>[\s\S]*<\/main>/);
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { suggestionsView } from '../src/view.mjs';

test('suggestion covers are a 2:3 box showing the whole artwork over the text fallback', async () => {
  const html = suggestionsView({ id: 'g1', name: 'Club' }, { suggestions: [
    { item: { kind: 'book', uri: 'at://did:plc:x/buzz.bookhive.book/1' }, book: { title: 'Guidebook', authors: 'Gergely Orosz', hiveId: 'bk_abc' }, actor: 'a' }] });
  assert.match(html, /<div class="suggested-book"><div class="cover" aria-hidden="true">.*<strong>Guidebook<\/strong>.*<img src="\/covers\/bk_abc"/s);
  const css = await readFile(new URL('../public/style.css', import.meta.url), 'utf8');
  const rule = selector => css.match(new RegExp(`^${selector.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`, 'm'))?.[1] ?? '';
  assert.match(rule('.suggested-book .cover'), /aspect-ratio: 2 \/ 3/);
  assert.match(rule('.suggested-book .cover'), /width: 56px/);
  assert.match(rule('.suggested-book .cover img'), /object-fit: contain/);
  assert.doesNotMatch(rule('.suggested-book .cover img'), /background/, 'a transparent miss GIF must leave the fallback visible');
});

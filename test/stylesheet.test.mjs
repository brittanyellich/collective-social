import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('the stylesheet has balanced braces, so no later rule is swallowed', async () => {
  const css = (await readFile(new URL('../public/style.css', import.meta.url), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  for (const char of css) {
    depth += char === '{' ? 1 : char === '}' ? -1 : 0;
    assert.ok(depth >= 0, 'unexpected closing brace');
  }
  assert.equal(depth, 0);
});

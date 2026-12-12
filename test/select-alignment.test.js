const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'workspace.css'), 'utf8');
const selector = '.preview-page select:not([multiple]):is(:not([size]), [size="0"], [size="1"])';
function ruleBody(source, start) {
  const index = source.indexOf(selector, start);
  assert.ok(index >= 0, 'single-choice dropdown selector exists');
  const open = source.indexOf('{', index);
  return { index, body: source.slice(open + 1, source.indexOf('}', open)) };
}

test('single-choice selects reserve arrow space after narrow-screen padding rules', () => {
  const { index, body } = ruleBody(css, 0);
  assert.ok(index > css.lastIndexOf('padding-inline: 7px;'));
  assert.match(body, /-webkit-appearance:\s*none/);
  assert.match(body, /\bappearance:\s*none/);
  assert.match(body, /padding-right:\s*36px/);
  assert.match(body, /background-position:\s*right 12px center/);
  assert.match(body, /background-size:\s*12px 12px/);
  assert.match(body, /background-repeat:\s*no-repeat/);
  assert.doesNotMatch(body, /(?:^|[;\n])\s*background\s*:|pointer-events|outline/);
  const arrow = body.match(/url\("data:image\/svg\+xml,([^"]+)"\)/);
  assert.ok(arrow, 'arrow is inline, not a network dependency');
  assert.doesNotMatch(decodeURIComponent(arrow[1]), /script|href|foreignObject/i);
});

test('forced colors restores native arrow without restyling listboxes', () => {
  const forced = css.indexOf('@media (forced-colors: active)');
  const { body } = ruleBody(css, forced);
  assert.match(body, /-webkit-appearance:\s*auto/);
  assert.match(body, /\bappearance:\s*auto/);
  assert.match(body, /background-image:\s*none/);
  assert.match(body, /padding-right:\s*13px/);
  // The selector explicitly excludes multiple/listbox sizes rather than hiding their UI.
  assert.match(selector, /:not\(\[multiple\]\)/);
  assert.doesNotMatch(selector, /size="[2-9]"/);
});

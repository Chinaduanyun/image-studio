const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('app/compare.js', 'utf8');

function fixture() {
  const document = { baseURI: 'https://studio.invalid/' };
  class Node extends EventTarget {
    children = [];
    attributes = {};
    style = {};
    classList = { toggle() {} };
    clientWidth = 300;
    clientHeight = 400;
    isConnected = true;
    append(...nodes) {
      for (const node of nodes) node.parent = this;
      this.children.push(...nodes);
    }
    replaceChildren() { this.children = []; }
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
    setAttribute(key, value) { this.attributes[key] = value; }
    querySelectorAll() { return [...this.all('image'), ...this.all('thumbnail')]; }
    removeAttribute(key) { delete this[key]; }
    focus() { document.activeElement = this; }
    showModal() { this.focus(); }
    close() {}
    scrollIntoView() {}
    click() { this.dispatchEvent(new Event('click')); }
    key(key) { this.dispatchEvent(Object.assign(new Event('keydown'), { key })); }
    all(name) { return [this, ...this.children.flatMap(child => child.all(name))].filter(node => node.className === `sc-${name}`); }
  }
  document.createElement = () => new Node();
  document.body = new Node();
  const trigger = document.activeElement = new Node();
  const window = {};
  vm.runInNewContext(source, { window, document, URL, AbortController });
  const all = name => document.body.all(name);
  return { ...window.StudioCompare, document, trigger, all, get: name => all(name)[0] };
}
const items = ['01', 'b', 'c'].map(id => ({ id, url: `/${id}.png`, label: `<b>${id}</b>` }));

test('selection, compare sides, favorite and edit use the active string id without mutating input', () => {
  const { open, get, all, document, trigger } = fixture();
  const calls = [];
  open({ items, index: 1, onFavorite: (...args) => calls.push(args), onEdit: id => calls.push(id) });
  assert.equal(get('caption').textContent, '<b>b</b>');
  get('toggle').click();
  assert.deepEqual(all('image').map(img => img.alt), ['<b>b</b>', '<b>c</b>']);
  all('pane')[1].click();
  get('dialog').key('ArrowRight');
  get('favorite').click();
  assert.equal(items[0].favorite, undefined);
  assert.equal(get('favorite').attributes['aria-pressed'], 'true');
  all('thumb')[1].click();
  assert.deepEqual(all('image').map(img => img.alt), ['<b>01</b>', '<b>b</b>']);
  get('toggle').click();
  get('edit').click();
  assert.deepEqual(calls, [['01', true], 'b']);
  assert.equal(get('dialog'), undefined);
  assert.equal(document.activeElement, trigger);
});

test('old images and detached dialogs cannot affect a new selection or session', () => {
  const { open, close, get, all, document, trigger } = fixture();
  open({ items });
  const old = get('image');
  const oldDialog = get('dialog');
  get('prev').click();
  old.dispatchEvent(new Event('error'));
  assert.equal(get('message').textContent, '加载中…');
  get('image').dispatchEvent(new Event('load'));
  assert.equal(get('message'), undefined);
  open({ items: [{ id: 'x', url: 'javascript:alert(1)' }] });
  assert.equal(oldDialog.all('image')[0].src, undefined);
  oldDialog.dispatchEvent(new Event('close'));
  assert.equal(all('dialog').length, 1);
  assert.equal(get('image'), undefined);
  assert.equal(get('message').textContent, '图片加载失败');
  assert.ok(get('toggle').hidden && get('strip').hidden);
  open({ items: [] });
  assert.equal(get('message').textContent, '暂无可查看的图片');
  get('dialog').dispatchEvent(new Event('cancel'));
  close();
  assert.equal(document.activeElement, trigger);
  assert.equal(all('dialog').length, 0);
});

test('zoom is shared and resettable, and a failed image does not block navigation', () => {
  const { open, get, all } = fixture();
  open({ items, index: -1 });
  get('image').dispatchEvent(new Event('error'));
  assert.equal(get('message').textContent, '图片加载失败');
  get('next').click();
  get('toggle').click();
  get('plus').click();
  for (const media of all('media')) assert.match(media.style.transform, /scale\(1\.25\)/);
  get('dialog').key('0');
  assert.equal(get('reset').textContent, '100%');
  assert.equal(get('image').src, 'https://studio.invalid/b.png');
});

// Opt in with STUDIO_COMPARE_CHROME=/path/to/chrome and Playwright on NODE_PATH.
test('offline Chromium: pointer capture, responsive layout, Escape and focus', {
  skip: !process.env.STUDIO_COMPARE_CHROME,
}, async t => {
  const browser = await require('playwright').chromium.launch({
    executablePath: process.env.STUDIO_COMPARE_CHROME, args: ['--disable-background-networking'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent('<body class="preview-page"><button id="start">打开</button></body>');
  for (const path of ['styles.css', 'workspace.css', 'app/studio.css', 'app/compare.css']) await page.addStyleTag({ path });
  await page.addScriptTag({ content: source });
  await page.focus('#start');
  await page.evaluate(() => {
    const url = document.createElement('canvas').toDataURL();
    const items = Array.from({ length: 12 }, (_, i) => ({ id: String(i), url, label: '<script>bad</script>' }));
    StudioCompare.open({ items, index: 11, onFavorite() {}, onEdit() {} });
  });
  await page.click('.sc-toggle');
  await page.click('.sc-plus');
  const right = page.locator('.sc-pane').last();
  await right.hover();
  const box = await right.boundingBox();
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 10);
  await page.mouse.up();
  const transforms = await page.locator('.sc-media').evaluateAll(nodes => nodes.map(node => {
    const matrix = new DOMMatrix(node.style.transform);
    return [Math.round(matrix.e), Math.round(matrix.f), matrix.a];
  }));
  assert.deepEqual(transforms[0], transforms[1]);
  assert.deepEqual(transforms[0], [20, 10, 1.25]);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.textContent('.sc-position'), '2 / 12');
  await page.evaluate(() => document.body.classList.add('mobile-workspace'));
  for (const [width, height] of [[320, 568], [390, 844], [667, 375]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await page.locator('.sc-dialog').evaluate(d => d.scrollWidth <= d.clientWidth && d.scrollHeight <= d.clientHeight));
    assert.ok((await right.boundingBox()).width > 120);
  }
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sc-dialog', { state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'start');
  assert.deepEqual(errors, []);
});

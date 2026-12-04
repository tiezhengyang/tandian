const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { storyboardText, storyboardSpeech } = require('../server/creative-text');
const { reelPrompt } = require('../server/apimart');

const studio = readFileSync(join(__dirname, '../preview/studio.js'), 'utf8');

function editor(order = [0, 1, 2]) {
  const fields = new Map();
  const field = id => {
    if (!fields.has(id)) fields.set(id, {
      value: '', querySelectorAll: () => [], classList: { toggle() {} }, elements: { namedItem: () => null },
    });
    return fields.get(id);
  };
  const saves = [];
  const android = {
    initializeUI() {}, connected: () => false,
    async request(path, options) {
      // Keep the unrelated page bootstrap waiting for its catalog.
      if (path === '/studio') return new Promise(() => {});
      assert.equal(path, '/studio/draft/copy', 'existing copy must not trigger a new AI request');
      saves.push(JSON.parse(options.body).storyboard);
    },
  };
  const app = vm.createContext({
    document: Object.assign(new EventTarget(), { getElementById: field, querySelectorAll: () => [] }),
    window: { StellarAndroid: android }, order,
  });
  vm.runInContext(studio, app, { filename: 'studio.js' });
  vm.runInContext('activeTemplate = { order }; busy = false; initQuickStudio()', app);
  return { field, app, saves };
}

test('quick copy saves and submits all characters at the three-shot limit', async () => {
  const samples = [
    '甲'.repeat(80) + '。乙。丙。',
    '菜'.repeat(192),
    '辣'.repeat(63) + '🍜' + '味'.repeat(124) + '。',
    '招牌「豆花」｜限定。第一口\n手作的香味。',
    'visit the small cafe for our signature roast '.repeat(4).trim(),
  ];
  for (const text of samples) {
    const { app, field, saves } = editor([2, 0, 1]);
    const input = field('quick-copy-input');
    input.value = text;
    input.oninput({ target: input });
    input.onchange();
    const saved = saves[0];
    assert.equal(app.extractQuickCopyText(saved), text);
    const spoken = storyboardSpeech(saved);
    assert.ok(spoken.every(part => Array.from(part).length <= 64 && part.isWellFormed()));
    assert.equal([spoken[2], spoken[0], spoken[1]].join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
    await app.generateQuickScript('门店', '菜品', '', 'none');
    assert.equal(saves[1], saved);
  }
});

test('quick submit preserves AI directions and an edit changes only the affected shot', async () => {
  const { app, field, saves } = editor([2, 0, 1]);
  const original = storyboardText('傍晚进店', ['走进门店', '靠窗落座', '新鲜豆花'], [2, 0, 1]);
  field('studio-storyboard').value = original;
  app.renderQuickCopyEditor();
  const input = field('quick-copy-input');
  assert.equal(input.value, '新鲜豆花走进门店靠窗落座');
  await app.generateQuickScript('门店', '菜品', '', 'none');
  assert.equal(saves[0], original);
  input.value = '新鲜豆花走进「小院」｜二楼靠窗落座';
  input.oninput({ target: input });
  input.onchange();
  await app.generateQuickScript('门店', '菜品', '', 'none');
  const expected = original.replace('走进门店', '走进「小院」｜二楼');
  assert.deepEqual(saves.slice(1), [expected, expected]);
  assert.deepEqual(storyboardSpeech(expected), ['走进「小院」｜二楼', '靠窗落座', '新鲜豆花']);
  assert.ok(reelPrompt({ storyboard: saves.at(-1) }).endsWith(expected));
});

test('legacy inline narration and full speech rows appear together in script order', async () => {
  const { app, field, saves } = editor();
  const mixed = '1. 开场镜头\n画面：推近门头\n口播：欢迎光临\n口播「看看招牌菜」\n2. 产品｜口播：尝试招牌菜';
  field('studio-storyboard').value = mixed;
  app.renderQuickCopyEditor();
  assert.equal(field('quick-copy-input').value, '欢迎光临看看招牌菜尝试招牌菜');
  await app.generateQuickScript('门店', '菜品', '', 'none');
  assert.equal(saves[0], mixed);
  assert.deepEqual(storyboardSpeech(saves[0]), ['欢迎光临 看看招牌菜', '', '尝试招牌菜']);
  const input = field('quick-copy-input');
  input.value = input.value.replace('尝试招牌菜', '尝试「豆花」');
  input.oninput({ target: input });
  input.onchange();
  assert.equal(saves[1], mixed.replace('口播：尝试招牌菜', '口播「尝试「豆花」」'));
  assert.deepEqual(storyboardSpeech(saves[1]), ['欢迎光临 看看招牌菜', '', '尝试「豆花」']);
});

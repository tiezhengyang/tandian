const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createCatalog } = require('../server/templates');
const { generationPlan, templatePrompt } = require('../server/template-generation');

test('production launch catalog loads 3 viral <=30s templates with private skills, media files and structured prompts', () => {
  const launchJson = JSON.parse(readFileSync(join(__dirname, '..', 'server', 'catalog-launch.json'), 'utf8'));
  const catalog = createCatalog(launchJson);
  const ids = ['alley-wok-18s', 'cheese-pull-20s', 'night-market-25s'];
  const list = catalog.listTemplates('https://launch.invalid');
  assert.equal(list.length, 19);

  for (const id of ids) {
    const priv = catalog.findTemplate(id);
    const pub = list.find(item => item.id === id);
    assert.ok(priv && pub, id);
    assert.ok(priv.duration > 0 && priv.duration <= 30, `${id} duration <= 30`);
    assert.equal(pub.prompt, undefined);
    assert.equal(pub.shotOutline.length, 4);
    assert.ok(pub.wordBudget.min >= 60 && pub.wordBudget.max <= 180);

    for (const ext of ['jpg', 'mp4', 'webm']) {
      assert.ok(existsSync(join(__dirname, '..', 'server', 'template-media', `${id}.${ext}`)), `${id}.${ext}`);
    }

    const plan = generationPlan(priv, priv.duration, '9:16', true);
    assert.equal(plan.shots.length, 4);
    assert.equal(plan.shots[0].start, 0);
    assert.equal(plan.shots.at(-1).end, priv.duration);
    const prompt = templatePrompt({
      templateGeneration: plan,
      facts: { shop: '老巷小馆', dish: '黑椒雪花牛肉粒', detail: '铁板现烤拉丝' },
      templateCopy: '来老巷小馆看这道现烤黑椒雪花牛肉粒。',
      visualCue: '暖焦糖光照保留拉丝质感',
      shotDirections: ['1', '2', '3', '4'],
      noAvatar: false,
    });
    assert.match(prompt, /\[FORMAT & IDENTITY LOCK\]/);
    assert.match(prompt, /Merchant adaptation: 2/);
  }
});

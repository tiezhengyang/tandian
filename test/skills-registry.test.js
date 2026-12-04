const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  listSkills,
  getSkill,
  normalizeFactsSkill,
  buildDraftSkillMessages,
  buildProductPromptSkillMessages,
} = require('../server/skills/registry');
const { findTemplate } = require('../server/templates');
const { generationPlan, templatePrompt } = require('../server/template-generation');

test('AI skills registry loads all modular markdown skills with valid metadata', () => {
  const skills = listSkills();
  assert.deepEqual(skills.map(s => s.id).sort(), [
    'director-prompt-compiler',
    'fact-asset-normalizer',
    'product-photo-stylist',
    'viral-copywriter',
  ]);
  for (const s of skills) {
    const full = getSkill(s.id);
    assert.ok(full.version >= 1);
    assert.ok(full.instructions.length > 50);
  }
});

test('fact-asset-normalizer separates commercial facts from visual filming directives', () => {
  const normalized = normalizeFactsSkill({
    shop: '松林小馆',
    dish: '炭烤雪花牛小排',
    detail: '果木现烤奶香浓郁；禁止屏幕字幕；镜头慢慢推近特写',
    intro: '木屋暖光坐感舒适',
  }, { idea: '前3秒卡点；不要配音说特写', avatarMode: 'none' });

  assert.equal(normalized.skill, 'fact-asset-normalizer@1');
  assert.deepEqual(normalized.verifiedFacts.sellingPoints, ['果木现烤奶香浓郁']);
  assert.equal(normalized.productionRequests.length, 4);
  assert.ok(normalized.productionRequests.some(r => r.includes('禁止屏幕字幕')));
  assert.ok(normalized.productionRequests.some(r => r.includes('镜头慢慢推近特写')));
  assert.equal(normalized.assetBinding.hasPresenter, false);

  const viral = findTemplate('viral-food-15s');
  const plan = generationPlan(viral, 15, '9:16', false);
  const { skillsUsed, messages } = buildDraftSkillMessages({
    facts: normalized.rawFacts,
    language: 'zh',
    languageLabel: '普通话',
    idea: '突出现烤质感',
    productionTemplate: plan,
    avatarMode: 'none',
    variant: 1,
  });
  assert.deepEqual(skillsUsed, ['fact-asset-normalizer@1', 'viral-copywriter@1', 'director-prompt-compiler@1']);
  assert.match(messages[0].content, /SKILL 1 \[viral-copywriter@1/);
  assert.match(messages[0].content, /SKILL 2 \[director-prompt-compiler@1/);
  assert.match(messages[0].content, /68–108 字/);

  const finalPrompt = templatePrompt({
    templateGeneration: plan,
    facts: normalized.rawFacts,
    templateCopy: '来松林小馆看这份牛小排。',
    visualCue: '暖焦糖光照突出纹理',
    noAvatar: true,
  });
  assert.match(finalPrompt, /Verified merchant facts:.*"sellingPoints":\["果木现烤奶香浓郁"\]/);
  assert.match(finalPrompt, /User visual filming directives \(apply visually only\): 禁止屏幕字幕; 镜头慢慢推近特写/);

  const stylist = buildProductPromptSkillMessages('一份黑胡椒雪花牛排', '商业食品摄影');
  assert.deepEqual(stylist.skillsUsed, ['product-photo-stylist@1']);
  assert.match(stylist.messages[0].content, /product-photo-stylist@1/);
});

const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const SKILLS_DIR = __dirname;
const DIRECTIVE_CLAUSE = /(字幕|水印|配音|慢放|快剪|推近|拉远|特写|运镜|横屏|竖屏|比例|画幅|卡点|转场|不要读|不许读)/u;

function parseSkillMarkdown(raw, filename) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
  if (!match) throw new Error(`Invalid LLM skill header in ${filename}`);
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([a-zA-Z0-9_-]+):\s*(.+?)\s*$/.exec(line);
    if (kv) meta[kv[1]] = kv[2];
  }
  const version = Number(meta.version);
  const body = match[2].trim();
  if (!meta.id || !Number.isSafeInteger(version) || version < 1 || !meta.role || !body) {
    throw new Error(`Incomplete LLM skill metadata in ${filename}`);
  }
  return {
    id: meta.id,
    version,
    key: `${meta.id}@${version}`,
    role: meta.role,
    stage: meta.stage || 'general',
    model: meta.model || 'chat-llm',
    instructions: body,
  };
}

function loadSkills(dir = SKILLS_DIR) {
  const map = new Map();
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith('.md')) continue;
    const skill = parseSkillMarkdown(readFileSync(join(dir, entry), 'utf8'), entry);
    if (map.has(skill.id)) throw new Error(`Duplicate LLM skill id: ${skill.id}`);
    map.set(skill.id, skill);
  }
  return map;
}

const registry = loadSkills();

function getSkill(id) {
  const skill = registry.get(id);
  if (!skill) throw new Error(`Unknown LLM skill: ${id}`);
  return skill;
}

function listSkills() {
  return [...registry.values()].map(({ id, version, key, role, stage, model }) => ({ id, version, key, role, stage, model }));
}

function normalizeFactsSkill(rawFacts = {}, { idea = '', template = null, avatarMode = 'custom' } = {}) {
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const detailRaw = clean(rawFacts.detail);
  const ideaRaw = clean(idea);
  const commercialPoints = [];
  const productionRequests = [];

  for (const source of [detailRaw, ideaRaw].filter(Boolean)) {
    for (const part of source.split(/[；;。\r\n]+/u).map(s => s.trim()).filter(Boolean)) {
      if (DIRECTIVE_CLAUSE.test(part)) productionRequests.push(part);
      else commercialPoints.push(part);
    }
  }

  const verifiedFacts = {
    shop: clean(rawFacts.shop),
    dish: clean(rawFacts.dish),
    ...(clean(rawFacts.address) ? { address: clean(rawFacts.address) } : {}),
    ...(clean(rawFacts.intro) ? { intro: clean(rawFacts.intro) } : {}),
    ...(commercialPoints.length ? { sellingPoints: [...new Set(commercialPoints)].slice(0, 6) } : {}),
  };

  const gaps = [];
  if (!verifiedFacts.address && !verifiedFacts.intro) gaps.push('no-store-env-fact');
  if (!verifiedFacts.sellingPoints?.length) gaps.push('no-product-selling-point');

  return {
    skill: getSkill('fact-asset-normalizer').key,
    verifiedFacts,
    productionRequests: [...new Set(productionRequests)].slice(0, 6),
    rawFacts,
    gaps,
    assetBinding: {
      hasPresenter: avatarMode !== 'none',
      avatarMode,
      templateId: template?.id || '',
      duration: template?.duration ?? null,
    },
  };
}

function buildDraftSkillMessages({
  facts, language = 'zh', languageLabel = '普通话', idea = '',
  productionTemplate = null, avatarMode = 'custom', variant = 0,
}) {
  const copySkill = getSkill('viral-copywriter');
  const directorSkill = getSkill('director-prompt-compiler');
  const normalized = normalizeFactsSkill(facts, { idea, template: productionTemplate, avatarMode });
  const perspective = avatarMode === 'none'
    ? '本次为【无人物纯实拍空镜】，请用第三人称旁白或画面带逛口吻，禁止出现“跟我/你看我/面对镜头”等人物自称动作。'
    : '本次有出镜达人正面口播，开场可用自然亲切的达人第一人称视角引入。';
  const variantHint = Number(variant) > 0
    ? `当前为第 ${Number(variant) + 1} 版改写，请换一种开场钩子和句式节奏，避免与上一版雷同。`
    : '';
  const tplSpec = productionTemplate?.productionSpec;
  const budget = tplSpec?.wordBudget;
  const budgetHint = language === 'zh' && budget
    ? `全部三段口播总字数严格控制在 ${budget.min}–${budget.max} 字，确保在 ${productionTemplate.duration} 秒内语速从容自然。`
    : '';
  const specHint = tplSpec
    ? `导演美学基调：光影色调「${tplSpec.lightingPalette}」，镜头语言「${tplSpec.cameraGrammar}」，声学设计「${tplSpec.audioDesign}」。`
    : '';
  const shotCount = productionTemplate?.shots?.length || 3;

  const systemPrompt = [
    `请使用 ${languageLabel} 协同执行以下两个 AI Skill，并严格输出单个 JSON 对象：{"lines":[3段口播],"visualCue":"中文导演总基调","shotDirections":[共${shotCount}句逐镜指令]}。`,
    `=== SKILL 1 [${copySkill.key}: ${copySkill.role}] ===\n${copySkill.instructions}`,
    `=== SKILL 2 [${directorSkill.key}: ${directorSkill.role}] ===\n${directorSkill.instructions}`,
    '=== 当前任务上下文与模板规范 ===',
    `输出语种：${languageLabel}。${perspective} ${variantHint} ${budgetHint}`.trim(),
    specHint,
    productionTemplate
      ? `模板类别「${productionTemplate.category || ''}」，出片顺序「${productionTemplate.flow}」。${productionTemplate.prompt}`
      : '',
    productionTemplate?.shots
      ? `全片${productionTemplate.duration}秒，口播须能自然说完。逐镜时间与规格：${JSON.stringify(productionTemplate.shots)}。制作要求只用于安排画面，不要读出。`
      : '制作要求只用于安排画面，不要读出。',
  ].filter(Boolean).join('\n\n');

  const userContent = JSON.stringify({
    facts: normalized.rawFacts,
    verifiedFacts: normalized.verifiedFacts,
    productionRequests: normalized.productionRequests,
    gaps: normalized.gaps,
    idea,
    avatarMode,
    variant,
  });

  return {
    normalized,
    skillsUsed: [normalized.skill, copySkill.key, directorSkill.key],
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
  };
}

function buildProductPromptSkillMessages(description, baselinePhotography) {
  const stylist = getSkill('product-photo-stylist');
  return {
    skillsUsed: [stylist.key],
    messages: [
      {
        role: 'system',
        content: `=== SKILL [${stylist.key}: ${stylist.role}] ===\n${stylist.instructions}`,
      },
      {
        role: 'user',
        content: JSON.stringify({ description, photography: baselinePhotography }),
      },
    ],
  };
}

module.exports = {
  getSkill,
  listSkills,
  normalizeFactsSkill,
  buildDraftSkillMessages,
  buildProductPromptSkillMessages,
  parseSkillMarkdown,
};

const templates = [
  {
    id: 'signature-dish', name: '招牌菜快剪', category: '正餐 · 小吃', rhythm: '利落',
    flow: '网红开场 → 招牌菜特写 → 门店收尾', skill: 'food-signature-dish', voice: 'crisp',
    prompt: '开场尽早报菜名，先看整份菜，再给有实拍支撑的细节，最后用门头或现场环境收尾。短句，节奏快。',
    order: [0, 2, 1], minimum: [2.8, 2.5, 3.5], color: '0x271915',
  },
  {
    id: 'cafe-dessert', name: '咖啡甜品慢拍', category: '咖啡 · 甜品', rhythm: '舒缓',
    flow: '网红开场 → 座位与吧台 → 饮品甜点', skill: 'food-cafe-dessert', voice: 'soft',
    prompt: '用自然的聊天语气。门店段围绕一个真实可见的细节，菜品段给杯中、切面或摆盘特写。句中留停顿。',
    order: [0, 1, 2], minimum: [3.6, 4.5, 4], color: '0x332720',
  },
  {
    id: 'store-atmosphere', name: '店面氛围路线', category: '门头 · 空间', rhythm: '循序展示',
    flow: '网红开场 → 门头入店 → 主推菜收尾', skill: 'food-store-atmosphere', voice: 'natural',
    prompt: '像带观众走一遍店面。从门头到入口，再到可见的店内空间，菜品只介绍一个已确认的特点。不要推测面积和舒适度。',
    order: [0, 1, 2], minimum: [3, 5, 3.2], color: '0x191e20',
  },
];

const { readFileSync } = require('node:fs');
function createCatalog(data = {}) {
  const items = new Map(templates.map(item => [item.id, { ...item, skill: item.skill + '@1' }]));
  const skills = new Map([...items.values()].map(({ skill, prompt, order, minimum, color }) => [skill, { prompt, order, minimum, color }]));
  const slug = /^[a-z0-9][a-z0-9-]{0,63}$/;
  for (const { id, version, prompt, order } of data.skills || []) {
    const key = `${id}@${version}`;
    if (!slug.test(id) || !Number.isSafeInteger(version) || version < 1 || skills.has(key) || typeof prompt !== 'string' ||
      !prompt.trim() || prompt.length > 1800 || !Array.isArray(order) || [...order].sort().join() !== '0,1,2') throw new Error('Invalid template skill');
    skills.set(key, { prompt, order, minimum: [3, 3, 3], color: '0x171717' });
  }
  for (const { id, name, category = '', rhythm = '', flow = '', voice = 'natural', skill } of data.templates || []) {
    if (!skills.has(skill) || !slug.test(id) || !['natural', 'soft', 'crisp'].includes(voice) ||
      [name, category, rhythm, flow].some(x => typeof x !== 'string' || x.length > 120) || !name.trim()) throw new Error('Invalid template skill binding');
    items.set(id, { id, name, category, rhythm, flow, voice, skill, ...skills.get(skill) });
  }
  const tutorials = Object.entries(data.tutorials || {});
  if (tutorials.some(([step, file]) => !/^[1-4]$/.test(step) || !/^[a-z0-9][a-z0-9_-]{0,100}\.(mp4|webm)$/i.test(file))) throw new Error('Invalid tutorial file');
  return {
    findTemplate: id => items.get(id),
    listTutorials: base => Object.fromEntries(tutorials.map(([step, file]) => [step, base + '/template-media/' + file])),
    listTemplates(base, query = '') {
      const normalize = value => value.normalize('NFKC').toLowerCase().trim();
      return [...items.values()].filter(item => normalize(query).split(/\s+/).every(term => normalize([item.name, item.category, item.rhythm, item.flow].join(' ')).includes(term)))
        .map(({ id, name, category, rhythm, flow, skill, voice, order }) => ({ id, name, category, rhythm, flow, skill, voice, order,
          cover: `${base}/template-media/${id}.jpg`, preview: `${base}/template-media/${id}.mp4`, previewWebm: `${base}/template-media/${id}.webm`,
        }));
    },
  };
}
const path = process.env.ANDROID_TEMPLATE_CATALOG;
module.exports = { createCatalog, ...createCatalog(path ? JSON.parse(readFileSync(path, 'utf8')) : {}) };

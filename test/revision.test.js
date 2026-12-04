const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

test('server catalog binds versioned skills privately and searches published templates', () => {
  const { createCatalog } = require('../server/templates');
  const catalog = createCatalog({ skills: [{ id: 'new-food', version: 1, prompt: '节奏鲜明，近景展示', order: [0, 2, 1] }],
    templates: [{ id: 'new-clip', name: '面包烘焙', category: '甜点', skill: 'new-food@1' }], tutorials: { 2: 'lesson.mp4' } });
  assert.equal(catalog.findTemplate('new-clip').prompt, '节奏鲜明，近景展示');
  const results = catalog.listTemplates('https://example.test', '烘焙 甜点');
  assert.equal(results.length, 1);
  assert.equal(results[0].preview, 'https://example.test/template-media/new-clip.mp4');
  assert.equal(results[0].prompt, undefined);
  assert.deepEqual(catalog.listTutorials('https://example.test'), { 2: 'https://example.test/template-media/lesson.mp4' });
  assert.throws(() => createCatalog({ templates: [{ id: 'bad', name: 'bad', skill: 'unknown@1' }] }), /skill/i);
});

test('work folders are owner scoped and deleting one keeps the videos', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE jobs (id TEXT PRIMARY KEY, owner TEXT NOT NULL, deleted_at INTEGER)');
  db.exec("INSERT INTO jobs(id,owner) VALUES ('my-job','a'), ('deleted-job','a'), ('other-job','b')");
  const { createWorkFolders } = require('../server/work-folders');
  const folders = createWorkFolders(db);
  const folder = folders.create('a', '咖啡');
  assert.equal(folders.assign('b', 'other-job', folder.id), false);
  assert.equal(folders.assign('a', 'other-job', folder.id), false);
  assert.equal(folders.assign('a', 'my-job', folder.id), true);
  assert.equal(folders.folderOf('a', 'my-job'), folder.id);
  assert.equal(folders.assign('a', 'deleted-job', folder.id), true);
  db.exec("UPDATE jobs SET deleted_at=1 WHERE id='deleted-job'");
  assert.equal(folders.folderOf('a', 'deleted-job'), null);
  assert.equal(folders.assign('a', 'deleted-job', folder.id), false);
  assert.deepEqual(folders.list('b'), []);
  assert.equal(folders.remove('b', folder.id), false);
  assert.equal(folders.remove('a', folder.id), true);
  assert.equal(folders.folderOf('a', 'my-job'), null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jobs').get().n, 3);
});

test('video tiers keep prices and split into legal provider clip lengths', () => {
  const { VIDEO_FEN, videoSegments } = require('../server/wallet-usage');
  assert.deepEqual(VIDEO_FEN, { 15: 990, 30: 1990, 60: 3990 });
  assert.deepEqual(videoSegments(30), [15, 15]);
  assert.deepEqual(videoSegments(60), [20, 20, 20]);
  assert.throws(() => videoSegments(45), /duration/i);
});
test('storyboard extracts only labelled speech and keeps multiple lines in the same scene', () => {
  const { storyboardSpeech, storyboardText } = require('../server/creative-text');
  const order = [0, 2, 1];
  const lines = ['开场台词', '门店台词', '产品台词'];
  assert.deepEqual(storyboardSpeech(storyboardText('主题', lines, order), order), lines);
  assert.deepEqual(storyboardSpeech('1. 开场镜头\n画面：推近门头\n口播：欢迎光临\n口播「看看招牌菜」\n2. 产品｜口播：尝试招牌菜'),
    ['欢迎光临 看看招牌菜', '', '尝试招牌菜']);
  assert.deepEqual(storyboardSpeech('画面：推近门头\n运镜：横移'), ['', '', '']);
});

test('catalog supports structured custom duration, productionSpec, shots and rejects invalid specs while keeping prompts private', () => {
  const { createCatalog } = require('../server/templates');
  const { generationPlan } = require('../server/template-generation');
  const catalog = createCatalog({
    skills: [{
      id: 'bakery-pro', version: 2, prompt: '现烤面包出炉特写，暖金高光', order: [0, 2, 1], duration: 15,
      productionSpec: {
        lightingPalette: '琥珀烘焙暖光',
        cameraGrammar: '微距斜角推镜',
        audioDesign: '酥皮脆响配轻快人声',
        assetGuidance: { envTip: '门头与烤炉区', productTip: '刚出炉切面', factTip: '写出酵种与出炉时间' },
        shots: [
          { slot: 0, weight: 3, beatLabel: '门头诱因', shotType: '中景', cameraMove: '推入', visualFocus: '抛出出炉现烤卖点' },
          { slot: 2, weight: 7, beatLabel: '金黄拉丝特写', shotType: '微距', cameraMove: '缓慢环绕', visualFocus: '聚焦酥皮层次与气孔' },
          { slot: 1, weight: 5, beatLabel: '暖光收银台收尾', shotType: '中全景', cameraMove: '横移', visualFocus: '展示温暖门店空间' },
        ],
      },
    }],
    templates: [{ id: 'sourdough-hit', name: '现烤欧包爆款', category: '爆品快剪', skill: 'bakery-pro@2', media: 'cafe-dessert' }],
  });
  const tpl = catalog.findTemplate('sourdough-hit');
  assert.equal(tpl.duration, 15);
  assert.equal(tpl.productionSpec.lightingPalette, '琥珀烘焙暖光');
  const plan = generationPlan(tpl, tpl.duration, '9:16', true);
  assert.equal(plan.shots.length, 3);
  assert.equal(plan.shots[0].beatLabel, '门头诱因');
  assert.equal(plan.shots[1].end, 10);
  assert.equal(plan.shots[2].end, 15);
  const pub = catalog.listTemplates('https://example.test', '欧包');
  assert.equal(pub.length, 1);
  assert.equal(pub[0].prompt, undefined);
  assert.equal(pub[0].wordBudget.min > 50, true);
  assert.equal(pub[0].shotOutline[1].beatLabel, '金黄拉丝特写');
  assert.equal(pub[0].assetGuidance.productTip, '刚出炉切面');
  assert.throws(() => createCatalog({
    skills: [{ id: 'bad-dur', version: 1, prompt: 'ok', order: [0, 1, 2], duration: 99 }],
  }), /skill/i);
});

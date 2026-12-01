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
  db.exec('CREATE TABLE jobs (id TEXT PRIMARY KEY, owner TEXT NOT NULL)');
  db.exec("INSERT INTO jobs VALUES ('my-job','a'), ('other-job','b')");
  const { createWorkFolders } = require('../server/work-folders');
  const folders = createWorkFolders(db);
  const folder = folders.create('a', '咖啡');
  assert.equal(folders.assign('b', 'other-job', folder.id), false);
  assert.equal(folders.assign('a', 'other-job', folder.id), false);
  assert.equal(folders.assign('a', 'my-job', folder.id), true);
  assert.equal(folders.folderOf('a', 'my-job'), folder.id);
  assert.deepEqual(folders.list('b'), []);
  assert.equal(folders.remove('b', folder.id), false);
  assert.equal(folders.remove('a', folder.id), true);
  assert.equal(folders.folderOf('a', 'my-job'), null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jobs').get().n, 2);
});

test('video tiers keep prices and split into legal provider clip lengths', () => {
  const { VIDEO_FEN, videoSegments } = require('../server/wallet-usage');
  assert.deepEqual(VIDEO_FEN, { 15: 990, 30: 1990, 60: 3990 });
  assert.deepEqual(videoSegments(30), [15, 15]);
  assert.deepEqual(videoSegments(60), [20, 20, 20]);
  assert.throws(() => videoSegments(45), /duration/i);
});

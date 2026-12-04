const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createServer } = require('node:net');
const { DatabaseSync } = require('node:sqlite');

const exec = promisify(execFile);
test('preview uploads three real images and delivers a signed vertical video with audio and AIGC metadata', { timeout: 100000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'shop-reel-'));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, APP_MODE: 'preview', DATA_DIR: join(dir, '.runtime'), PORT: String(port), BIND: '127.0.0.1', PUBLIC_BASE_URL: base },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const exited = once(child, 'exit');
  const call = (path, options) => fetch(base + path, options);
  const post = (path, body, token, key) => call(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(body),
  });
  try {
    for (let i = 0; i < 50; i += 1) {
      if ((await call('/api/health').catch(() => null))?.ok) break;
      await delay(100);
    }
    const { token } = await (await post('/api/session', {})).json();
    const stranger = (await (await post('/api/session', {})).json()).token;
    const loadCatalog = async user => (await call('/api/studio', { headers: { Authorization: 'Bearer ' + user } })).json();
    const saveDraft = (section, body, user = token) => call('/api/studio/draft/' + section, {
      method: 'PUT', headers: { Authorization: 'Bearer ' + user, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const empty = await loadCatalog(token);
    assert.deepEqual([empty.store, empty.environment, empty.products, empty.draft], [null, [], [], null]);
    assert.equal(empty.templates.length, 16);
    assert.equal(empty.templates[0].id, 'viral-food-15s');
    assert.equal(empty.templates[0].duration, 15);
    const presenterTemplate = empty.templates.find(item => item.id === 'food-host-guide-v1');
    assert.deepEqual(presenterTemplate.presenterRemix, {
      duration: 15, aspectRatio: '9:16', shots: [
        { role: 'presenter', start: 0, end: 8 }, { role: 'environment', start: 8, end: 11 }, { role: 'product', start: 11, end: 15 },
      ],
    });
    const host = presenterTemplate.fixedRemix;
    assert.deepEqual([host.audioSource, host.duration, host.processSeconds], ['process', 15, 15]);
    assert.deepEqual(host.slots.map(slot => [slot.id, slot.endFrame]), [['process', 240], ['environment', 330], ['product', 450]]);
    for (const { id } of host.slots) {
      const example = await fetch(host.exampleMedia[id], { method: 'HEAD' });
      assert.equal(example.status, 200);
      assert.ok(Number(example.headers.get('content-length')) > 0);
    }
    const visit = empty.templates.find(item => item.id === 'restaurant-visit-v1').fixedRemix;
    assert.deepEqual([visit.duration, visit.aspectRatio, visit.processSeconds, visit.fps], [15, '9:16', 5.4, 30]);
    assert.deepEqual(visit.slots.map(slot => [slot.id, slot.startFrame, slot.endFrame]), [
      ['environment', 0, 105], ['interior', 105, 210], ['process', 210, 372], ['product', 372, 450],
    ]);
    for (const { id } of visit.slots) assert.equal((await fetch(visit.exampleMedia[id])).status, 200);
    const fixed = empty.templates.find(item => item.id === 'coffee-counter-v1').fixedRemix;
    assert.deepEqual([fixed.duration, fixed.aspectRatio, fixed.processSeconds, fixed.fps], [8, '9:16', 3.2, 30]);
    assert.deepEqual(fixed.slots.map(slot => [slot.id, slot.startFrame, slot.endFrame]),
      [['environment', 0, 72], ['process', 72, 168], ['product', 168, 240]]);
    assert.equal(empty.dianpingImport, false);
    assert.equal((await post('/api/studio/dianping/photo', { kind: 'environment', authorized: true }, token)).status, 403);
    assert.deepEqual(empty.templates[0].order, [0, 2, 1]);
    assert.equal((await fetch(empty.templates[0].preview)).status, 200);
    const settings = { templateId: 'signature-dish', voice: 'crisp', accent: 'standard' };
    const setPreferences = body => call('/api/studio/settings', {
      method: 'PUT', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal((await setPreferences(settings)).status, 204);
    assert.deepEqual((await loadCatalog(token)).settings, settings);
    assert.equal((await loadCatalog(stranger)).settings, null);
    assert.equal((await setPreferences({ ...settings, accent: 'unknown' })).status, 400);
    const direct = await post('/api/draft', { studio: true, templateId: settings.templateId, idea: '这句原文直接用。', direct: true }, token);
    assert.deepEqual((await direct.json()).lines, ['这句原文直接用。', '', '']);
    const noPhotos = await post('/api/studio/checkout', {}, token);
    assert.equal(noPhotos.status, 400);
    assert.match((await noPhotos.json()).message, /门店环境照和产品图/);
    const screenshot = join(dir, 'phone-screenshot.png');
    const layers = '[1:v]scale=320:216[a];[2:v]scale=284:215[b];[0:v][a]overlay=20:124[c];[c][b]overlay=38:463,drawbox=x=16:y=60:w=160:h=8:color=black:t=fill';
    await exec('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=360x800',
      '-i', 'miniprogram/assets/guide-1.jpg', '-i', 'miniprogram/assets/guide-2.jpg',
      '-filter_complex_threads', '1', '-filter_complex', layers, '-frames:v', '1', '-threads', '1', screenshot]);
    const screenshotBytes = await readFile(screenshot);
    const inspectShot = async (kind, owner) => {
      const form = new FormData();
      form.append('image', new Blob([screenshotBytes], { type: 'image/png' }), 'screenshot.png');
      const reply = await call('/api/studio/screenshots?kind=' + kind, { method: 'POST', headers: { Authorization: 'Bearer ' + owner }, body: form });
      assert.equal(reply.status, 201, await reply.clone().text());
      return reply.json();
    };
    const shot = await inspectShot('avatar', token);
    assert.equal(shot.detected, true);
    assert.ok(shot.regions.length >= 2, JSON.stringify(shot.regions));
    assert.ok(shot.regions.some(box => box.top < 22 && box.bottom < 50));
    assert.ok(shot.regions.some(box => box.top > 48 && box.bottom < 92));
    assert.equal((await fetch(shot.imageUrl)).status, 200);
    assert.equal((await call(new URL(shot.imageUrl).pathname)).status, 404);
    const endpoint = '/api/studio/screenshots/' + shot.id;
    const crop = { box: shot.regions[0] };
    assert.equal((await post(endpoint + '/import', { ...crop, authorized: true }, stranger)).status, 404);
    assert.equal((await post(endpoint + '/import', crop, token)).status, 400);
    assert.equal((await post(endpoint + '/import', { box: { left: 100, top: 30, right: 20, bottom: 51 }, authorized: true }, token)).status, 400);
    const extracted = await post(endpoint + '/import', { ...crop, authorized: true }, token);
    assert.equal(extracted.status, 201, await extracted.clone().text());
    const extractedAvatar = await extracted.json();
    assert.equal((await (await post(endpoint + '/import', { ...crop, authorized: true }, token)).json()).id, extractedAvatar.id);
    assert.ok((await loadCatalog(token)).avatars.some(person => person.id === extractedAvatar.id));
    assert.equal((await call(endpoint, { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } })).status, 204);
    assert.equal((await fetch(shot.imageUrl)).status, 404);
    const envShot = await inspectShot('environment', stranger);
    assert.equal((await post('/api/studio/screenshots/' + envShot.id + '/import', crop, stranger)).status, 201);
    assert.equal((await loadCatalog(stranger)).environment.length, 1);
    const incomplete = await post('/api/studio/products', { name: '待补图', photos: [], select: true }, stranger);
    assert.equal(incomplete.status, 201);
    const { id: incompleteId } = await incomplete.json();
    assert.equal((await loadCatalog(stranger)).draft.productId, incompleteId);
    assert.equal((await saveDraft('product', { productId: incompleteId })).status, 400);
    assert.equal((await saveDraft('product', { productId: '' }, stranger)).status, 204);
    assert.equal((await saveDraft('avatar', { avatarId: 'host-cafe', language: 'en' })).status, 204);
    const idea = '先展示门店环境';
    assert.equal((await saveDraft('copy', { idea, lines: ['', '', ''] })).status, 204);
    assert.deepEqual((await loadCatalog(token)).draft, { productId: '', avatarId: 'host-cafe', language: 'en', idea, lines: ['', '', ''] });
    assert.equal((await loadCatalog(stranger)).draft.idea, '');
    const earlyDraft = await post('/api/draft', { studio: true, idea }, token);
    assert.equal(earlyDraft.status, 200);
    assert.equal((await earlyDraft.json()).lines.length, 3);
    const photos = [];
    const store = await call('/api/studio/store', {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '河岸咖啡', address: '湖滨路 18 号', intro: '提供靠窗座位' }),
    });
    assert.equal(store.status, 200);
    for (const [index, color] of ['brown', 'gold', 'darkgreen'].entries()) {
      const photo = join(dir, 'photo-' + index + '.jpg');
      await exec('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=480x320', '-frames:v', '1', '-threads', '1', photo]);
      const form = new FormData();
      form.append('image', new Blob([await readFile(photo)], { type: 'image/jpeg' }), 'shop.jpg');
      const response = await call('/api/assets', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form });
      assert.equal(response.status, 201, await response.clone().text());
      const legacy = (await response.json()).id;
      const typed = await call('/api/assets?kind=' + (index === 0 ? 'environment' : 'product'), {
        method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form,
      });
      assert.equal(typed.status, 201, await typed.clone().text());
      photos.push({ legacy, typed: (await typed.json()).id });
      if (index === 0) {
        const uploadAvatar = suffix => call('/api/assets?kind=avatar' + suffix, {
          method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form,
        });
        assert.equal((await uploadAvatar('')).status, 400);
        const portrait = await uploadAvatar('&authorized=1');
        assert.equal(portrait.status, 201);
        const avatarId = (await portrait.json()).id;
        assert.ok((await loadCatalog(token)).avatars.find(item => item.id === avatarId && item.saved));
        assert.ok(!(await loadCatalog(stranger)).avatars.find(item => item.id === avatarId));
      }
    }
    const facts = { shop: '河岸咖啡', dish: '桂花拿铁', detail: '使用店内自制桂花糖浆' };
    const { lines } = await (await post('/api/draft', facts, token)).json();
    assert.equal(lines.length, 3);
    const input = { ...facts, photos: photos.map(photo => photo.legacy), lines, confirmed: true };
    const first = await post('/api/jobs', input, token, 'test-render-01');
    assert.equal(first.status, 202);
    const { id } = await first.json();
    assert.equal((await (await post('/api/jobs', input, token, 'test-render-01')).json()).id, id);
    assert.equal((await post('/api/jobs', { ...input, dish: '美式' }, token, 'test-render-01')).status, 409);
    assert.equal((await post('/api/jobs', input, stranger, 'test-render-02')).status, 400);
    assert.equal((await call('/api/jobs/' + id, { headers: { Authorization: 'Bearer ' + stranger } })).status, 404);
    assert.equal((await call('/media/' + id + '/output.mp4')).status, 404);
    let result;
    for (let i = 0; i < 180; i += 1) {
      result = await (await call('/api/jobs/' + id, { headers: { Authorization: 'Bearer ' + token } })).json();
      if (['READY', 'FAILED'].includes(result.state)) break;
      await delay(400);
    }
    assert.equal(result.state, 'READY', JSON.stringify(result) + '\n' + logs);
    const partial = await fetch(result.videoUrl, { headers: { Range: 'bytes=0-31' } });
    assert.equal(partial.status, 206);
    assert.equal((await partial.arrayBuffer()).byteLength, 32);
    const response = await fetch(result.videoUrl);
    assert.equal(response.status, 200);
    const preview = await fetch(result.previewUrl);
    assert.match(preview.headers.get('content-type'), /video\/webm/);
    assert.ok((await preview.arrayBuffer()).byteLength > 1000);
    const poster = await fetch(result.posterUrl);
    assert.match(poster.headers.get('content-type'), /image\/jpeg/);
    assert.ok((await poster.arrayBuffer()).byteLength > 1000);
    const video = join(dir, 'proof.mp4');
    await writeFile(video, Buffer.from(await response.arrayBuffer()));
    const probe = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', video])).stdout);
    const stream = probe.streams.find(item => item.codec_type === 'video');
    assert.deepEqual([stream.width, stream.height, stream.codec_name], [720, 1280, 'h264']);
    assert.equal(probe.streams.find(item => item.codec_type === 'audio').codec_name, 'aac');
    assert.equal(JSON.parse(probe.format.tags.AIGC).AIGC.ProduceID, id);
    const history = await (await call('/api/jobs', { headers: { Authorization: 'Bearer ' + token } })).json();
    assert.equal(history.length, 1);
    const createProduct = (name, ...indexes) => post('/api/studio/products', {
      name, photos: indexes.map(index => photos[index].typed),
    }, token);
    const coffee = await (await createProduct('桂花拿铁', 1)).json();
    const cake = await (await createProduct('柠檬蛋糕', 2, 1)).json();
    assert.notEqual(coffee.id, cake.id);
    const catalog = await (await call('/api/studio', { headers: { Authorization: 'Bearer ' + token } })).json();
    assert.equal(catalog.store.name, facts.shop);
    assert.deepEqual(catalog.environment.map(asset => asset.id), [photos[0].typed]);
    assert.equal(catalog.products.length, 2);
    assert.ok(catalog.avatars.some(avatar => avatar.id === 'host-chen'));
    assert.equal((await fetch(catalog.avatars[0].url)).status, 200);
    assert.equal((await post('/api/studio/products', { name: '错分', photos: [photos[0].typed] }, token)).status, 400);
    const selection = { productId: cake.id, avatarId: 'host-chen' };
    assert.equal((await post('/api/draft', selection, stranger)).status, 400);
    const newDraft = await (await post('/api/draft', selection, token)).json();
    assert.match(newDraft.lines[0], /柠檬蛋糕/);
    const optimized = await (await post('/api/draft', { ...selection, idea: '先展示门店环境', language: 'zh' }, token)).json();
    assert.match(optimized.lines[0], /门店环境/);
    const english = await (await post('/api/draft', { ...selection, language: 'en' }, token)).json();
    assert.match(english.lines[0], /^Welcome to/);
    assert.equal((await post('/api/draft', { ...selection, language: 'unavailable' }, token)).status, 400);
    const saveAvatar = await call('/api/studio/avatars/host-chen', {
      method: 'PUT', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ saved: true }),
    });
    assert.equal(saveAvatar.status, 200);
    assert.ok((await loadCatalog(token)).avatars.find(avatar => avatar.id === 'host-chen').saved);
    assert.equal((await loadCatalog(stranger)).avatars.find(avatar => avatar.id === 'host-chen').saved, false);
    const extra = new FormData();
    extra.append('image', new Blob([await readFile('miniprogram/assets/guide-1.jpg')], { type: 'image/jpeg' }), 'extra.jpg');
    const extraEnvironment = await call('/api/assets?kind=environment', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: extra,
    });
    assert.equal(extraEnvironment.status, 201);
    const removed = (await extraEnvironment.json()).id;
    assert.equal((await saveDraft('assets', { excludedAssets: [removed] }, stranger)).status, 400);
    const excludedAssets = [removed, photos[1].typed];
    assert.equal((await saveDraft('assets', { excludedAssets })).status, 204);
    assert.deepEqual((await loadCatalog(token)).draft.excludedAssets, excludedAssets);
    const checkout = { ...selection, ...settings, language: 'en', lines: english.lines, confirmed: true, videoModel: 'standard' };
    const topic = '#流光智能探店';
    assert.equal((await post('/api/studio/checkout', { ...checkout, excludedAssets: [photos[0].typed, removed] }, token)).status, 400);
    assert.equal((await post('/api/studio/checkout', { ...checkout, excludedAssets: ['host-chen'] }, token)).status, 400);
    assert.equal((await post('/api/studio/checkout', { ...checkout, topic, videoModel: 'unavailable' }, token)).status, 400);
    const regular = await post('/api/studio/checkout', checkout, token);
    assert.equal(regular.status, 201);
    const regularOrder = await regular.json();
    assert.equal(regularOrder.amount, 1000);
    assert.equal(regularOrder.topic, null);
    const expiryDb = new DatabaseSync(join(dir, '.runtime', 'studio.sqlite'));
    try {
      expiryDb.prepare('UPDATE checkout_orders SET expires=? WHERE id=?').run(Date.now() - 1000, regularOrder.id);
    } finally { expiryDb.close(); }
    const incorrect = await post('/api/studio/checkout', { ...checkout, topic: '流光智能探店', price: 'promotion', amount: 100 }, token);
    assert.equal(incorrect.status, 201);
    assert.equal((await incorrect.json()).amount, 1000);
    const expired = await call('/api/studio/checkout/' + regularOrder.id, { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(expired.status, 410);
    const promo = await post('/api/studio/checkout', { ...checkout, topic, amount: 1, excludedAssets }, token);
    assert.equal(promo.status, 201);
    const order = await promo.json();
    assert.equal(order.amount, 100);
    assert.equal(order.topic, topic);
    assert.equal(order.path, '/?checkout=' + order.id);
    assert.equal(order.jobId, null);
    assert.equal((await post('/api/studio/checkout/' + order.id, {}, stranger)).status, 404);
    const submission = await post('/api/studio/checkout/' + order.id, {}, token);
    assert.equal(submission.status, 202);
    const newJob = await submission.json();
    const database = new DatabaseSync(join(dir, '.runtime', 'studio.sqlite'), { readOnly: true });
    try {
      const snapshot = JSON.parse(database.prepare('SELECT input FROM jobs WHERE id=?').get(newJob.id).input);
      assert.deepEqual(snapshot.environment, [photos[0].typed]);
      assert.deepEqual(snapshot.productPhotos, [photos[2].typed]);
      const savedCatalog = await loadCatalog(token);
      assert.ok(savedCatalog.environment.some(asset => asset.id === removed));
      assert.ok(savedCatalog.products.find(item => item.id === cake.id).photos.some(asset => asset.id === photos[1].typed));
    } finally {
      database.close();
    }
    assert.equal((await (await post('/api/studio/checkout/' + order.id, {}, token)).json()).id, newJob.id);
    const loadedOrder = await call('/api/studio/checkout/' + order.id, { headers: { Authorization: 'Bearer ' + token } });
    assert.equal((await loadedOrder.json()).jobId, newJob.id);
    for (let i = 0; i < 100; i += 1) {
      result = await (await call('/api/jobs/' + newJob.id, { headers: { Authorization: 'Bearer ' + token } })).json();
      if (['READY', 'FAILED'].includes(result.state)) break;
      await delay(400);
    }
    assert.equal(result.state, 'READY', JSON.stringify(result) + '\n' + logs);
    assert.match(result.title, /柠檬蛋糕/);
    assert.equal(result.topic, topic);
    assert.equal(result.templateName, '招牌菜快剪');
    assert.equal((await fetch(result.videoUrl)).status, 200);
    const captions = await readFile(join(dir, '.runtime', 'jobs', newJob.id, 'captions.ass'), 'utf8');
    assert.match(captions, /,Topic,.*#流光智能探店/);
    assert.ok(captions.indexOf('featuring') < captions.indexOf('look around'));
    const works = await (await call('/api/jobs', { headers: { Authorization: 'Bearer ' + token } })).json();
    const work = works.find(item => item.id === newJob.id);
    const thumbnail = await fetch(work.posterUrl);
    assert.equal(thumbnail.status, 200);
    assert.match(thumbnail.headers.get('content-type'), /image\/jpeg/);
    assert.equal((await call(new URL(work.posterUrl).pathname)).status, 404);
    const authorization = { Authorization: 'Bearer ' + token };
    assert.equal((await call('/api/jobs/' + newJob.id, { method: 'DELETE', headers: authorization })).status, 204);
    assert.equal((await fetch(work.posterUrl)).status, 404);
    assert.equal((await call('/api/studio/checkout/' + order.id, { headers: authorization })).status, 410);
    assert.equal((await post('/api/studio/checkout/' + order.id, {}, token)).status, 410);
  } finally {
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

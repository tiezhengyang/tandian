const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, readFile, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { once } = require('node:events');

test('fixed-template submissions validate their material slots and replay owner-scoped edits', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-remix-submit-'));
  Object.assign(process.env, { APP_MODE: 'preview', DATA_DIR: dir });
  const { app } = require('../server/index');
  const render = require('../server/render');
  // This test isolates request handling. Frame boundaries are exercised by the renderer test.
  t.mock.method(render, 'drain', async () => {});
  const { db } = require('../server/db');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(done => server.close(done));
    db.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const session = async () => (await (await fetch(base + '/api/session', { method: 'POST' })).json()).token;
  const token = await session();
  const key = randomUUID();
  const photo = await readFile('miniprogram/assets/guide-1.jpg');
  const video = join(dir, 'shot.mp4');
  execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x240:r=30',
    '-t', '3.2', '-c:v', 'libx264', '-threads', '1', video]);
  const processBytes = await readFile(video);
  const manifest = { templateId: 'coffee-counter-v1', processClip: true, environmentCount: 1, productCount: 1 };
  function submit(fields = manifest, files = [photo, photo, processBytes], bearer = token, requestKey = key) {
    const form = new FormData();
    form.set('manifest', JSON.stringify(fields));
    for (const [i, bytes] of files.entries()) form.append('image', new Blob([bytes]),
      i === files.length - 1 ? 'clip.mp4' : 'photo.jpg');
    return fetch(base + '/api/template-reels', { method: 'POST', headers: { Authorization: 'Bearer ' + bearer,
      'Idempotency-Key': requestKey }, body: form });
  }
  assert.equal((await submit(manifest, [photo, photo])).status, 400);
  assert.equal((await submit(manifest, [photo, photo, photo])).status, 415);
  assert.equal((await submit({ ...manifest, walletQuoteFen: 990 })).status, 400);
  assert.equal((await submit({ ...manifest, templateId: 'signature-dish' })).status, 400);
  const responses = await Promise.all([submit(), submit()]);
  for (const response of responses) assert.equal(response.status, 202, await response.clone().text());
  const [first, second] = await Promise.all(responses.map(r => r.json()));
  assert.equal(first.id, second.id);
  const toggle = db.prepare("UPDATE admin_service_controls SET enabled=? WHERE key='generation'");
  toggle.run(0);
  assert.equal((await submit(manifest, [], token, randomUUID())).status, 503);
  assert.equal((await (await submit()).json()).id, first.id);
  toggle.run(1);
  assert.equal((await submit({ ...manifest, dish: '拿铁' })).status, 409);
  assert.equal((await fetch(base + '/api/jobs/' + first.id, { headers: { Authorization: 'Bearer ' + await session() } })).status, 404);
  const row = db.prepare('SELECT input FROM jobs WHERE id=?').get(first.id);
  const snapshot = JSON.parse(row.input);
  assert.equal(snapshot.provider, 'template');
  assert.deepEqual(snapshot.remix.shots.map(s => s.endFrame), [72, 168, 240]);
  assert.equal(snapshot.interior, undefined);
  assert.equal((await submit({ ...manifest, interiorCount: 1 })).status, 400);
  assert.equal(snapshot.paidDuration, undefined);
  assert.equal((await readdir(render.uploadsDir)).filter(f => /\.(?:jpg|mp4)$/.test(f)).length, 3);

  // Existing pilot rows predate the generatedProduct field in the request fingerprint.
  const oldHash = createHash('sha256').update(JSON.stringify([manifest.templateId, snapshot.facts]));
  for (const bytes of [photo, photo, processBytes]) oldHash.update(createHash('sha256').update(bytes).digest());
  delete snapshot.generatedProduct;
  snapshot.fingerprint = oldHash.digest('hex');
  db.prepare('UPDATE jobs SET input=? WHERE id=?').run(JSON.stringify(snapshot), first.id);
  const oldReplay = await submit();
  assert.equal(oldReplay.status, 202);
  assert.equal((await oldReplay.json()).id, first.id);
  assert.equal((await submit({ ...manifest, generatedProduct: true })).status, 409);

  await t.test('restaurant snapshots the four ordered files and rejects incomplete or conflicting uploads', async () => {
    const restaurant = { ...manifest, templateId: 'restaurant-visit-v1', interiorCount: 1 };
    const restaurantKey = randomUUID();
    const photos = [];
    for (const color of ['red', 'green', 'blue']) {
      const path = join(dir, color + '.jpg');
      execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=40x40`, '-frames:v', '1', path]);
      photos.push(await readFile(path));
    }
    const processPath = join(dir, 'restaurant.mp4');
    execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x240:r=30',
      '-t', '5.4', '-c:v', 'libx264', '-threads', '1', processPath]);
    const restaurantVideo = await readFile(processPath);
    const materials = [...photos, restaurantVideo];
    const post = (fields, files) => submit(fields, files, token, restaurantKey);
    assert.equal((await post({ ...restaurant, interiorCount: undefined }, materials)).status, 400);
    assert.equal((await post(restaurant, [photos[0], photos[2], restaurantVideo])).status, 400);
    assert.equal((await post(restaurant, [photos[0], photos[1], processBytes, photos[2]])).status, 415);
    assert.equal((await post(restaurant, [...photos, processBytes])).status, 422);
    const accepted = await Promise.all([post(restaurant, materials), post(restaurant, materials)]);
    for (const response of accepted) assert.equal(response.status, 202, await response.clone().text());
    const [a, b] = await Promise.all(accepted.map(r => r.json()));
    assert.equal(a.id, b.id);
    assert.equal((await post(restaurant, [photos[0], photos[2], photos[1], restaurantVideo])).status, 409);
    const input = JSON.parse(db.prepare('SELECT input FROM jobs WHERE id=?').get(a.id).input);
    assert.equal(input.providerDuration, 15);
    assert.deepEqual(input.remix.shots.map(shot => [shot.slot, shot.endFrame]),
      [['environment', 105], ['interior', 210], ['process', 372], ['product', 450]]);
    const photoIds = [input.environment[0], input.interior[0], input.productPhotos[0]];
    for (const [i, color] of ['red', 'green', 'blue'].entries()) {
      const expected = join(dir, color + '-normalized.jpg');
      await render.normalizeImage(join(dir, color + '.jpg'), expected);
      assert.deepEqual(await readFile(render.assetsPath(photoIds[i])), await readFile(expected));
    }
    assert.deepEqual(await readFile(join(render.uploadsDir, input.processClip + '.mp4')), restaurantVideo);
    assert.equal((await readdir(render.uploadsDir)).length, 7);
  });

  await t.test('presenter requires a full spoken track across the cutaways', async () => {
    const host = { ...manifest, templateId: 'food-host-guide-v1' };
    const presenterOwner = await session();
    async function sendClip(name, audio) {
      const path = join(dir, name + '.mp4');
      execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=160x240:r=30:d=15',
        ...(audio ? ['-f', 'lavfi', '-i', 'sine=440:d=' + audio, '-c:a', 'aac'] : []), '-c:v', 'libx264', '-threads', '1', path]);
      return submit(host, [photo, photo, await readFile(path)], presenterOwner, randomUUID());
    }
    for (const [name, duration] of [['no-narration', 0], ['only-eight-seconds', 8]]) {
      const response = await sendClip(name, duration);
      assert.equal(response.status, 422);
      assert.match((await response.json()).message, /完整 15 秒原声/);
    }
    assert.equal((await sendClip('full-narration', 15)).status, 202);
  });
});

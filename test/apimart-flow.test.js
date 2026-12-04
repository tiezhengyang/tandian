const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createServer } = require('node:net');
const { DatabaseSync } = require('node:sqlite');
const exec = promisify(execFile);

// The app/auth/uploads/SQLite/queue/FFmpeg run normally. Only the remote vendor is simulated.
const preload = `
const fs = require('node:fs');
const assert = require('node:assert/strict');
const api = 'https://api.apimart.ai/v1';
const cdn = 'https://upload.apimart.ai/f/';
let images = 0;
globalThis.fetch = async (url, options) => {
  const address = String(url);
  assert.equal(options.redirect, 'error');
  if (address.startsWith(api)) assert.equal(options.headers.Authorization, 'Bearer ' + process.env.APIMART_API_KEY);
  fs.appendFileSync(process.env.STELLAR_MOCK_CALLS, address + '\\n');
  if (address === api + '/uploads/images?retention_days=3') {
    const file = options.body.get('file');
    assert.equal(file.type, 'image/jpeg');
    const bytes = Buffer.from(await file.arrayBuffer());
    assert.ok(bytes.length > 1000 && bytes[0] === 255 && bytes[1] === 216);
    return Response.json({ url: cdn + 'image/ref-' + (++images) + '.jpg', retention_days: 3 });
  }
  if (address === api + '/videos/generations') {
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'magi-2');
    assert.equal(body.resolution, '1080p');
    assert.equal(body.generate_audio, true);
    assert.equal(body.aspect_ratio, process.env.STELLAR_ASPECT);
    if (process.env.STELLAR_STORYBOARD) assert.ok(body.prompt.includes(process.env.STELLAR_STORYBOARD));
    assert.deepEqual(body.image_with_roles.map(r => r.url), [1,2,3].map(i => cdn + 'image/ref-' + i + '.jpg'));
    return Response.json({ data: [{ task_id: 'task-mock-one' }] });
  }
  if (address === api + '/tasks/task-mock-one') return Response.json({ data: { status: 'completed', result: { videos: [{ url: [cdn + 'video/test.mp4'] }] } } });
  assert.equal(address, cdn + 'video/test.mp4');
  assert.equal(options.headers?.Authorization, undefined);
  return new Response(fs.readFileSync(process.env.STELLAR_MOCK_VIDEO), { headers: { 'Content-Type': 'video/mp4' } });
};
`;

for (const ratio of ['9:16', '16:9']) test(`Android cloud job delivers one protected MP4 in ${ratio}`, { timeout: 80000 }, async t => {
  const dir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'stellar-apimart-flow-'));
  let child;
  let exited;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await exited; }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const clip = join(dir, 'mock-video.mp4');
  await exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=360x640:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000', '-t', '4', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', clip]);
  const script = join(dir, 'mock.cjs');
  const calls = join(dir, 'calls.txt');
  await writeFile(script, preload);
  await writeFile(calls, '');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const access = 'test-only-apimart-access';
  const base = 'http://127.0.0.1:' + port;
  const storyboard = ratio === '16:9' ? '开场：低机位推进；口播「看看这家店。」\n产品：切到钵碗，保留锅气。' : '';
  child = spawn(process.execPath, ['--require', script, 'server/index.js'], {
    env: { ...process.env, APP_MODE: 'android', DATA_DIR: join(dir, 'runtime'), PORT: String(port), BIND: '127.0.0.1',
      PUBLIC_BASE_URL: 'https://stellar-test.invalid', SESSION_SECRET: 'mock-secret-for-android-unit-test-only',
      ANDROID_ACCESS_CODE: access, APIMART_API_KEY: 'mock-key-no-network', APIMART_VIDEO_ENABLED: '1', APIMART_VIDEO_SECONDS: '4',
      APIMART_MEDIA_ORIGINS: '', STELLAR_MOCK_VIDEO: clip, STELLAR_MOCK_CALLS: calls, STELLAR_ASPECT: ratio, STELLAR_STORYBOARD: storyboard },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  exited = once(child, 'exit');
  let logs = '';
  child.stdout.on('data', x => { logs += x; });
  child.stderr.on('data', x => { logs += x; });
  const fetchLocal = (path, options) => fetch(base + path, { ...options, signal: AbortSignal.timeout(10000) });
  const getSession = async (installation) => {
    const response = await fetchLocal('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ androidCode: access, installation }) });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const jobData = { shop: '合成测试店', dish: '示例产品', environmentCount: 1, productCount: 1,
    preset: 'host-lin', language: 'zh', ...(storyboard ? { storyboard, aspectRatio: ratio } : { lines: ['看看这里', '看看环境', '看看这道菜'] }) };
  let serverReady = false;
  for (let i = 0; i < 60; i++) {
    if ((await fetchLocal('/api/health').catch(() => null))?.ok) { serverReady = true; break; }
    await delay(100);
  }
  assert.equal(serverReady, true, logs);
  const auth = await getSession('aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa');
  assert.equal(auth.apimartVideo, true);
  const stranger = await getSession('bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb');
  const authorized = { Authorization: 'Bearer ' + auth.token };
  if (storyboard) {
    const postJson = (path, body) => fetchLocal(path, { method: 'POST', headers: { ...authorized, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const description = '长沙老字号小炒黄牛肉，用老式钵碗盛装';
    const promptReply = await postJson('/api/android/product-prompt', { description });
    assert.equal(promptReply.status, 200);
    assert.ok((await promptReply.json()).prompt.includes(description));
    const draftReply = await postJson('/api/android/storyboard', { ...jobData, idea: '先拍门头，再切到钵碗' });
    assert.equal(draftReply.status, 200);
    assert.match((await draftReply.json()).storyboard, /先拍门头，再切到钵碗[\s\S]*口播「/u);
  }
  const screenshot = join(dir, 'material.jpg');
  await exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=384x640',
    '-f', 'lavfi', '-i', 'testsrc2=s=320x384', '-filter_complex_threads', '1', '-filter_complex',
    '[0:v][1:v]overlay=32:96,drawbox=x=24:y=18:w=42:h=9:color=black:t=fill,drawbox=x=330:y=18:w=27:h=9:color=black:t=fill,drawbox=x=145:y=612:w=94:h=5:color=black:t=fill',
    '-frames:v', '1', '-threads', '1', '-q:v', '2', screenshot]);
  const product = resolve('miniprogram/assets', 'guide-2.jpg');
  const photos = await Promise.all([screenshot, product].map(path => readFile(path)));
  const submit = consent => {
    const form = new FormData();
    form.set('manifest', JSON.stringify({ ...jobData, ...(consent ? { cloudMediaConsent: true } : {}) }));
    for (const photo of photos) form.append('image', new Blob([photo], { type: 'image/jpeg' }), 'material.jpg');
    return fetchLocal('/api/android/reels', { method: 'POST', headers: { ...authorized, 'Idempotency-Key': 'test-apimart-unique-01' }, body: form });
  };
  const denied = await submit(false);
  assert.equal(denied.status, 400, await denied.clone().text());
  assert.equal(await readFile(calls, 'utf8'), '');
  const accepted = await submit(true);
  assert.equal(accepted.status, 202, await accepted.clone().text());
  let job = await accepted.json();
  const repeated = await submit(true);
  assert.equal(repeated.status, 202);
  assert.equal((await repeated.json()).id, job.id);
  assert.equal((await fetchLocal('/api/jobs/' + job.id, { headers: { Authorization: 'Bearer ' + stranger.token } })).status, 404);
  for (let i = 0; i < 120 && !['READY', 'FAILED'].includes(job.state); i++) {
    await delay(250);
    job = await (await fetchLocal('/api/jobs/' + job.id, { headers: authorized })).json();
  }
  assert.equal(job.state, 'READY', JSON.stringify(job) + '\n' + logs);
  const sql = new DatabaseSync(join(dir, 'runtime', 'studio.sqlite'), { readOnly: true });
  let input;
  try { input = JSON.parse(sql.prepare('SELECT input FROM jobs WHERE id=?').get(job.id).input); }
  finally { sql.close(); }
  const dimensions = async path => (await exec(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', path])).stdout.trim().split('x').map(Number);
  const asset = id => join(dir, 'runtime', 'uploads', id + '.jpg');
  const [croppedWidth, croppedHeight] = await dimensions(asset(input.environment[0]));
  assert.ok(Math.abs(croppedWidth - 320) <= 12 && Math.abs(croppedHeight - 384) <= 12, `${croppedWidth}x${croppedHeight}`);
  const [pw, ph] = await dimensions(product);
  const [nw, nh] = await dimensions(asset(input.productPhotos[0]));
  assert.ok(Math.abs(pw / ph - nw / nh) < 0.01, `${pw}x${ph} -> ${nw}x${nh}`);
  const signed = new URL(job.videoUrl);
  assert.equal((await fetchLocal(signed.pathname)).status, 404);
  const result = await fetchLocal(signed.pathname + signed.search);
  assert.equal(result.status, 200);
  const path = join(dir, 'verified.mp4');
  await writeFile(path, Buffer.from(await result.arrayBuffer()));
  const probe = JSON.parse((await exec(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path])).stdout);
  assert.ok(probe.streams.some(s => s.codec_type === 'audio'));
  const picture = probe.streams.find(s => s.codec_type === 'video');
  assert.deepEqual([picture.width, picture.height], storyboard ? [1920, 1080] : [1080, 1920]);
  assert.equal(JSON.parse(probe.format.tags.AIGC).AIGC.ProduceID, job.id);
  const requests = (await readFile(calls, 'utf8')).trim().split('\n');
  assert.equal(requests.filter(x => x.includes('/uploads/images?')).length, 3);
  assert.equal(requests.filter(x => x.endsWith('/videos/generations')).length, 1);
});

// APIMart accepts exactly one environment + one product reference: the real
// /api/android/reels entry must reject a multi-image selection (no silent
// truncation), and the accepted request must carry exactly one of each.
test('APIMart rejects multi-image generation requests at the server entry', { timeout: 60000 }, async t => {
  const dir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'stellar-apimart-limit-'));
  let child;
  let exited;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await exited; }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const script = join(dir, 'mock.cjs');
  const calls = join(dir, 'calls.txt');
  await writeFile(script, preload);
  await writeFile(calls, '');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const access = 'test-only-apimart-limit';
  const base = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, ['--require', script, 'server/index.js'], {
    env: { ...process.env, APP_MODE: 'android', DATA_DIR: join(dir, 'runtime'), PORT: String(port), BIND: '127.0.0.1',
      PUBLIC_BASE_URL: 'https://stellar-test.invalid', SESSION_SECRET: 'mock-secret-for-android-unit-test-only',
      ANDROID_ACCESS_CODE: access, APIMART_API_KEY: 'mock-key-no-network', APIMART_VIDEO_ENABLED: '1', APIMART_VIDEO_SECONDS: '4',
      APIMART_MEDIA_ORIGINS: '', STELLAR_MOCK_CALLS: calls, STELLAR_ASPECT: '9:16' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  exited = once(child, 'exit');
  let logs = '';
  child.stdout.on('data', x => { logs += x; });
  child.stderr.on('data', x => { logs += x; });
  const fetchLocal = (path, options) => fetch(base + path, { ...options, signal: AbortSignal.timeout(10000) });
  let serverReady = false;
  for (let i = 0; i < 60; i++) {
    if ((await fetchLocal('/api/health').catch(() => null))?.ok) { serverReady = true; break; }
    await delay(100);
  }
  assert.equal(serverReady, true, logs);
  const sessionResponse = await fetchLocal('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ androidCode: access, installation: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }) });
  assert.equal(sessionResponse.status, 200, await (sessionResponse.clone().text()));
  const session = await sessionResponse.json();
  const authorized = { Authorization: 'Bearer ' + session.token };
  const photo = (color, name) => {
    const path = join(dir, name);
    return exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=320x480',
      '-frames:v', '1', '-threads', '1', '-q:v', '3', path]).then(() => readFile(path));
  };
  const [envA, envB, prodA] = await Promise.all([photo('red', 'env-a.jpg'), photo('green', 'env-b.jpg'), photo('blue', 'prod-a.jpg')]);
  const submit = (key, { environmentCount, productCount, photos, presenter = { preset: 'host-lin' } }) => {
    const form = new FormData();
    form.set('manifest', JSON.stringify({ shop: '合成测试店', dish: '示例产品', environmentCount, productCount,
      ...presenter, language: 'zh', cloudMediaConsent: true, lines: ['看看这里', '看看环境', '看看这道菜'] }));
    for (const bytes of photos) form.append('image', new Blob([bytes], { type: 'image/jpeg' }), 'material.jpg');
    return fetchLocal('/api/android/reels', { method: 'POST', headers: { ...authorized, 'Idempotency-Key': key }, body: form });
  };
  const twoEnvironment = await submit('test-apimart-limit-env-01', { environmentCount: 2, productCount: 1, photos: [envA, envB, prodA] });
  assert.equal(twoEnvironment.status, 400);
  assert.equal((await twoEnvironment.json()).message, 'APIMart 出片每次只使用一张门店图和一张产品图，请移除多余素材后重试。');
  const twoProduct = await submit('test-apimart-limit-prod-01', { environmentCount: 1, productCount: 2, photos: [envA, prodA, prodA] });
  assert.equal(twoProduct.status, 400);
  assert.equal((await twoProduct.json()).message, 'APIMart 出片每次只使用一张门店图和一张产品图，请移除多余素材后重试。');
  const portraitForm = new FormData();
  portraitForm.set('image', new Blob([prodA], { type: 'image/jpeg' }), 'portrait.jpg');
  const upload = await fetchLocal('/api/assets?kind=avatar&authorized=1', { method: 'POST', headers: authorized, body: portraitForm });
  assert.equal(upload.status, 201);
  const uploadId = (await upload.json()).id;
  const wrongOwner = 'aa123456-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const wrongKind = 'bb123456-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const setup = new DatabaseSync(join(dir, 'runtime', 'studio.sqlite'));
  try {
    const { owner } = setup.prepare('SELECT owner FROM assets WHERE id=?').get(uploadId);
    const seed = setup.prepare('INSERT INTO assets(id, owner, created, kind, generated) VALUES(?, ?, ?, ?, 1)');
    seed.run(wrongOwner, 'another-installation', Date.now(), 'avatar');
    seed.run(wrongKind, owner, Date.now(), 'product');
  } finally { setup.close(); }
  for (const presenter of [
    { generatedAvatarId: uploadId }, { generatedAvatarId: wrongOwner }, { generatedAvatarId: wrongKind },
    { generatedAvatarId: '../invalid' }, { generatedAvatarId: uploadId, preset: 'host-lin' },
    { generatedAvatarId: uploadId, avatarMode: 'none' },
  ]) {
    const rejected = await submit('test-avatar-rejected', { environmentCount: 1, productCount: 1, photos: [envA, prodA], presenter });
    assert.equal(rejected.status, 400, JSON.stringify(presenter));
  }
  assert.equal(await readFile(calls, 'utf8'), '', 'rejected requests must not reach the vendor');
  const accepted = await submit('test-apimart-limit-ok-01', { environmentCount: 1, productCount: 1, photos: [envA, prodA] });
  assert.equal(accepted.status, 202, await accepted.clone().text());
  const job = await accepted.json();
  const sql = new DatabaseSync(join(dir, 'runtime', 'studio.sqlite'), { readOnly: true });
  let input;
  try { input = JSON.parse(sql.prepare('SELECT input FROM jobs WHERE id=?').get(job.id).input); }
  finally { sql.close(); }
  assert.equal(input.environment.length, 1, 'accepted request carries exactly one environment image');
  assert.equal(input.productPhotos.length, 1, 'accepted request carries exactly one product image');
  assert.deepEqual(input.avatar, { preset: 'host-lin', gender: '女' });
});

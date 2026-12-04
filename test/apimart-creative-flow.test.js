const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// Runs in the isolated server process; only the external provider is replaced.
function mockCreativeProvider() {
  const fs = require('node:fs');
  const assert = require('node:assert/strict');
  globalThis.fetch = async (address, options) => {
    const url = new URL(address);
    assert.equal(options.redirect, 'error');
    if (url.origin === 'https://upload.apimart.ai') {
      assert.equal(options.headers?.Authorization, undefined);
      return new Response(fs.readFileSync('miniprogram/assets/host-cafe.jpg'), { headers: { 'Content-Type': 'image/jpeg' } });
    }
    assert.equal(url.origin, 'https://api.apimart.ai');
    assert.equal(options.headers.Authorization, 'Bearer test-only-creative');
    if (url.pathname === '/v1/chat/completions') {
      const input = JSON.parse(options.body);
      assert.equal(input.model, 'deepseek-v4.1-flash');
      assert.deepEqual(input.thinking, { type: 'disabled' });
      assert.equal(input.stream, false);
      const result = input.messages[0].content.includes('{"prompt"') ? { prompt: '柔光下的抹茶蛋糕实拍' } : { lines: ['开场文案', '门店文案', '产品文案'] };
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    }
    if (url.pathname === '/v1/images/generations') {
      const input = JSON.parse(options.body);
      assert.equal(input.model, 'gpt-image-2.6-flare');
      assert.equal(input.n, 1);
      assert.equal(input.size, '1:1');
      assert.match(input.image_urls[0], /^data:image\/jpeg;base64,/);
      fs.appendFileSync(process.env.TEST_IMAGE_SUBMITS, 'submit\n');
      return Response.json({ code: 200, data: [{ status: 'submitted', task_id: 'saved-upstream-image' }] });
    }
    assert.equal(url.pathname, '/v1/tasks/saved-upstream-image');
    fs.appendFileSync(process.env.TEST_IMAGE_READS, 'read\n');
    const completed = fs.existsSync(process.env.TEST_IMAGE_READY);
    return Response.json({ code: 200, data: completed ? {
      status: 'completed', result: { images: [{ url: ['https://upload.apimart.ai/f/image/test.jpeg'] }] },
    } : { status: 'processing' } });
  };
}

test('Android DeepSeek text and GPT image reference generation restore the same accepted task after restart', { timeout: 45000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-creative-test-'));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const base = 'http://127.0.0.1:' + port;
  const access = 'test-only-code-for-image-flow';
  let child, exit, logs = '';
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (exit) await exit;
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const marker = name => join(dir, name);
  const preload = marker('mock-creative-provider.cjs');
  await writeFile(preload, '(' + mockCreativeProvider.toString() + ')();');
  async function start() {
    child = spawn(process.execPath, ['--require', preload, 'server/index.js'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, APP_MODE: 'android', BIND: '127.0.0.1', PORT: String(port), DATA_DIR: dir,
        PUBLIC_BASE_URL: 'https://creative.example', SESSION_SECRET: 'a-stable-local-test-only-session-secret', ANDROID_ACCESS_CODE: access,
        APIMART_VIDEO_ENABLED: '0', APIMART_CREATIVE_ENABLED: '1', APIMART_API_KEY: 'test-only-creative', APIMART_MEDIA_ORIGINS: '',
        VOLC_TTS_KEY: 'test-only-unused', VOLC_SPEAKER: 'test-only-unused', ALIPAY_ENABLED: '0', ANDROID_WALLET_BILLING: '0',
        TEST_IMAGE_SUBMITS: marker('submits'), TEST_IMAGE_READS: marker('reads'), TEST_IMAGE_READY: marker('ready') },
    });
    exit = once(child, 'exit');
    child.stderr.on('data', chunk => { logs += chunk; });
    child.stdout.on('data', chunk => { logs += chunk; });
    for (let n = 0; n < 100; n++) {
      if ((await fetch(base + '/api/health').catch(() => null))?.ok) return;
      await delay(50);
    }
    assert.fail(logs);
  }
  await start();
  const headers = { 'Content-Type': 'application/json' };
  async function post(path, payload, extra = {}) {
    return fetch(base + path, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(payload) });
  }
  const session = await (await post('/api/session', { androidCode: access, installation: '11111111-1111-4111-8111-111111111111' })).json();
  assert.equal(session.imageAI, true);
  assert.equal(session.scriptAI, true);
  headers.Authorization = 'Bearer ' + session.token;
  const script = await post('/api/android/storyboard', { shop: '咖啡馆', dish: '甜品', detail: '茶香', idea: '店内实拍', language: 'zh' });
  assert.equal(script.status, 200, await script.clone().text());
  assert.match((await script.json()).storyboard, /门店文案/);
  assert.equal((await (await post('/api/android/product-prompt', { description: '抹茶蛋糕' })).json()).prompt, '柔光下的抹茶蛋糕实拍');
  const form = new FormData();
  form.append('image', new Blob([await readFile('miniprogram/assets/host-cafe.jpg')], { type: 'image/jpeg' }), 'reference.jpg');
  const uploaded = await fetch(base + '/api/assets?kind=product', { method: 'POST', headers: { Authorization: headers.Authorization }, body: form });
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const payload = { kind: 'product', prompt: '抹茶蛋糕背景干净', referenceId: (await uploaded.json()).id };
  const key = { 'Idempotency-Key': 'creative-trial-001' };
  const first = await post('/api/studio/images', payload, key);
  assert.equal(first.status, 202, await first.clone().text());
  const { id } = await first.json();
  assert.equal((await (await post('/api/studio/images', payload, key)).json()).id, id);
  assert.equal((await post('/api/studio/images', { ...payload, prompt: '另一张图片' }, key)).status, 409);
  for (let n = 0; n < 80 && !(await readFile(marker('reads'), 'utf8').catch(() => '')); n++) await delay(50);
  assert.ok(await readFile(marker('reads'), 'utf8'));
  await stop();
  await writeFile(marker('ready'), 'yes');
  await start();
  let state;
  for (let n = 0; n < 100; n++) {
    state = await (await fetch(base + '/api/studio/images/' + id, { headers })).json();
    if (state.state !== 'WORKING') break;
    await delay(50);
  }
  assert.equal(state.state, 'READY', logs);
  const url = new URL(state.image.url);
  const media = await fetch(base + url.pathname + url.search);
  assert.equal(media.status, 200);
  assert.equal(Buffer.from(await media.arrayBuffer()).subarray(0, 2).toString('hex'), 'ffd8');
  assert.equal(await readFile(marker('submits'), 'utf8'), 'submit\n');
});

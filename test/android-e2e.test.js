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
const vm = require('node:vm');
const exec = promisify(execFile);

// End-to-end: the REAL android/client.js assembles the generation request (real
// canvas/JPEG pipeline, real FormData) and that exact request is POSTed to the
// REAL server (mock vendor, no billing). Acceptance = the image list the server
// stores for the accepted job, not the thumbnail state.
const SOURCE = resolve(__dirname, '..', 'android', 'client.js');
const ENDPOINT = 'https://mock-backend.test';
const CATALOG = { avatars: [{ id: 'host-lin', name: '内置形象', saved: false }], templates: [] };

// Only the remote vendor is simulated; app/auth/uploads/SQLite/queue/FFmpeg are real.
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
    assert.equal(body.model, 'kling-v4-flash');
    assert.equal(body.aspect_ratio, process.env.STELLAR_ASPECT);
    assert.deepEqual(body.image_with_roles.map(r => r.url), [1,2,3].map(i => cdn + 'image/ref-' + i + '.jpg'));
    return Response.json({ data: [{ task_id: 'task-mock-one' }] });
  }
  if (address === api + '/tasks/task-mock-one') return Response.json({ data: { status: 'completed', result: { videos: [{ url: [cdn + 'video/test.mp4'] }] } } });
  assert.equal(address, cdn + 'video/test.mp4');
  assert.equal(options.headers?.Authorization, undefined);
  return new Response(fs.readFileSync(process.env.STELLAR_MOCK_VIDEO), { headers: { 'Content-Type': 'video/mp4' } });
};
`;

// Real client.js in a VM. The canvas returns the REAL source bytes (so the server
// can decode/normalize them); the fetch boundary captures the generation request.
async function loadClient({ environment, productPhotos, files, sessionToken, apimartVideo = true }) {
  const storage = new Map();
  storage.set('stellar-android-workspace-v1', JSON.stringify({
    environment, products: [{ id: 'product-1', name: '测试菜', detail: '细节', photos: productPhotos }],
    portraits: [], draft: { excludedAssets: [] }, settings: null,
  }));
  storage.set('stellar-android-endpoint-v1', ENDPOINT);
  storage.set('stellar-android-auth-v1', sessionToken);
  const fileStore = new Map(Object.entries(files));
  const urlToFile = new Map();
  class TrackedURL extends URL {
    static createObjectURL(file) { const url = super.createObjectURL(file); urlToFile.set(url, file); return url; }
  }
  let captured = null;
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    Promise, Object, Array, JSON, Map, Set, Error, TypeError, Number, String, Boolean, RegExp,
    crypto, URL: TrackedURL, FormData, Blob, File, Response, AbortSignal,
    location: { origin: 'https://appassets.androidplatform.net' },
    window: { confirm: () => true },
    document: {
      getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      body: { classList: { add() {} } }, addEventListener() {},
      createElement: tag => tag === 'canvas' ? (() => {
        const state = { file: null };
        return {
          width: 0, height: 0,
          getContext: () => ({ drawImage(image) { state.file = image.file; } }),
          toBlob(callback) { callback(state.file ? new Blob([state.file], { type: 'image/jpeg' }) : null); },
        };
      })() : {},
    },
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key),
    },
    indexedDB: {
      open: () => {
        const operation = {};
        queueMicrotask(() => {
          operation.result = {
            createObjectStore: () => ({}),
            transaction: () => {
              const transaction = { objectStore: () => ({ get: id => ({ result: fileStore.get(id) }) }) };
              queueMicrotask(() => transaction.oncomplete?.());
              return transaction;
            },
          };
          operation.onsuccess?.();
        });
        return operation;
      },
    },
    Image: class {
      set src(value) { this._src = value; this.file = urlToFile.get(value) || null; }
      get src() { return this._src; }
      async decode() {
        if (!this.file) throw new Error('unknown image');
        this.fileId = [...fileStore.entries()].find(([, file]) => file === this.file)?.[0];
        this.naturalWidth = 320; this.naturalHeight = 480;
      }
    },
    fetch: async (url, options = {}) => {
      const address = String(url);
      if (address === '/catalog.json') return Response.json(CATALOG);
      if (address === ENDPOINT + '/api/android/capabilities') return Response.json({ apimartVideo, accents: [] });
      if (address === ENDPOINT + '/api/android/reels') { captured = options.body; return Response.json({ id: 'client-side-capture' }); }
      throw new Error('unexpected fetch: ' + address);
    },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(await readFile(SOURCE, 'utf8'), context, { filename: 'android-client.js' });
  return { request: context.window.StellarAndroid.request, captured: () => captured };
}

const INPUT = {
  productId: 'product-1', avatarId: 'host-lin', storyboard: '开场｜口播「看看这家店。」',
  aspectRatio: '9:16', language: 'zh', templateId: '', voice: 'natural', accent: 'standard', videoModel: 'standard',
};

test('real client request is accepted by the real server with exactly one environment + one product', { timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'stellar-android-e2e-'));
  let child; let exited;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await exited; }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const clip = join(dir, 'mock-video.mp4');
  await exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=360x640:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000', '-t', '3', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', clip]);
  const photo = (color, name) => {
    const path = join(dir, name);
    return exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=320x480',
      '-frames:v', '1', '-threads', '1', '-q:v', '3', path]).then(() => readFile(path));
  };
  const [envBytes, prodBytes] = await Promise.all([photo('red', 'env-1.jpg'), photo('blue', 'prod-1.jpg')]);
  const script = join(dir, 'mock.cjs');
  const calls = join(dir, 'calls.txt');
  await writeFile(script, preload);
  await writeFile(calls, '');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const access = 'test-only-android-e2e';
  const base = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, ['--require', script, 'server/index.js'], {
    env: { ...process.env, APP_MODE: 'android', DATA_DIR: join(dir, 'runtime'), PORT: String(port), BIND: '127.0.0.1',
      PUBLIC_BASE_URL: 'https://stellar-test.invalid', SESSION_SECRET: 'mock-secret-for-android-unit-test-only',
      ANDROID_ACCESS_CODE: access, APIMART_API_KEY: 'mock-key-no-network', APIMART_VIDEO_ENABLED: '1', APIMART_VIDEO_SECONDS: '3',
      APIMART_MEDIA_ORIGINS: '', STELLAR_MOCK_VIDEO: clip, STELLAR_MOCK_CALLS: calls, STELLAR_ASPECT: '9:16' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  exited = once(child, 'exit');
  let logs = '';
  child.stdout.on('data', x => { logs += x; });
  child.stderr.on('data', x => { logs += x; });
  const fetchLocal = (path, options) => fetch(base + path, { ...options, signal: AbortSignal.timeout(15000) });
  let serverReady = false;
  for (let i = 0; i < 60; i++) {
    if ((await fetchLocal('/api/health').catch(() => null))?.ok) { serverReady = true; break; }
    await delay(100);
  }
  assert.equal(serverReady, true, logs);
  const sessionResponse = await fetchLocal('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ androidCode: access, installation: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }) });
  assert.equal(sessionResponse.status, 200, await (sessionResponse.clone().text()));
  const { token } = await sessionResponse.json();

  // 1) The real client assembles the request (APIMart, one environment + one product).
  const client = await loadClient({
    environment: ['env-1'], productPhotos: ['prod-1'],
    files: { 'env-1': new File([envBytes], 'env-1.jpg'), 'prod-1': new File([prodBytes], 'prod-1.jpg') },
    sessionToken: token,
  });
  await client.request('/jobs', { method: 'POST', body: JSON.stringify(INPUT) });
  const form = client.captured();
  assert.ok(form instanceof FormData, 'client produced a generation request');
  const manifest = JSON.parse(form.get('manifest'));
  assert.equal(manifest.environmentCount, 1);
  assert.equal(manifest.productCount, 1);
  assert.equal(manifest.preset, 'host-lin');
  assert.equal(manifest.cloudMediaConsent, true);
  const requestImages = [];
  for (const [name, value] of form.entries()) if (name === 'image') requestImages.push(value);
  assert.equal(requestImages.length, 2, 'request carries exactly two uploaded images (env + product)');

  // 2) POST that exact request to the real server.
  const sent = await fetchLocal('/api/android/reels', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': 'test-android-e2e-01' }, body: form,
  });
  assert.equal(sent.status, 202, await sent.clone().text());
  const job = await sent.json();

  // 3) The image list the server stored for the accepted job is exactly one of each.
  const sql = new DatabaseSync(join(dir, 'runtime', 'studio.sqlite'), { readOnly: true });
  let input;
  try { input = JSON.parse(sql.prepare('SELECT input FROM jobs WHERE id=?').get(job.id).input); }
  finally { sql.close(); }
  assert.equal(input.environment.length, 1, 'job stores exactly one environment image');
  assert.equal(input.productPhotos.length, 1, 'job stores exactly one product image');
  assert.deepEqual(input.avatar, { preset: 'host-lin', gender: '女' });
  assert.equal(input.provider, 'apimart');

  // 4) The vendor received exactly three references (preset portrait + env + product):
  //    no extra image leaked from the multi-image selection.
  let vendorCalls = '';
  for (let i = 0; i < 120 && !vendorCalls.includes('/videos/generations'); i++) { await delay(250); vendorCalls = await readFile(calls, 'utf8'); }
  const lines = vendorCalls.trim().split('\n').filter(Boolean);
  assert.equal(lines.filter(x => x.includes('/uploads/images?')).length, 3, 'vendor got portrait + env + product only');
  assert.equal(lines.filter(x => x.endsWith('/videos/generations')).length, 1);
});

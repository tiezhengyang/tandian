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

const mockVendor = resolve(__dirname, '../android/tests/fixtures/apimart.cjs');

// Real client.js in a VM. The canvas returns the REAL source bytes (so the server
// can decode/normalize them); the fetch boundary captures the generation request.
async function loadClient({ environment, productPhotos, files, fetchLocal }) {
  const storage = new Map();
  storage.set('stellar-android-workspace-v1', JSON.stringify({
    environment, products: [{ id: 'product-1', name: '测试菜', detail: '细节', photos: productPhotos }],
    portraits: [], draft: { excludedAssets: [] }, settings: null,
  }));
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
      getElementById: () => null,
      querySelector: selector => selector === 'meta[name="stellar-service-origin"]' ? { content: ENDPOINT } : null,
      querySelectorAll: () => [],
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
      if (address.startsWith(ENDPOINT + '/api/')) {
        if (address === ENDPOINT + '/api/android/reels') captured = options.body;
        return fetchLocal(address.slice(ENDPOINT.length), options);
      }
      throw new Error('unexpected fetch: ' + address);
    },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(await readFile(SOURCE, 'utf8'), context, { filename: 'android-client.js' });
  return { ...context.window.StellarAndroid, storage, captured: () => captured };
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
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000', '-t', '4', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', clip]);
  const photo = (color, name) => {
    const path = join(dir, name);
    return exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=320x480',
      '-frames:v', '1', '-threads', '1', '-q:v', '3', path]).then(() => readFile(path));
  };
  const [envBytes, prodBytes] = await Promise.all([photo('red', 'env-1.jpg'), photo('blue', 'prod-1.jpg')]);
  const calls = join(dir, 'calls.txt');
  await writeFile(calls, '');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const access = 'test-only-android-e2e';
  const base = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, ['--require', mockVendor, 'server/index.js'], {
    env: { ...process.env, APP_MODE: 'android', DATA_DIR: join(dir, 'runtime'), PORT: String(port), BIND: '127.0.0.1',
      PUBLIC_BASE_URL: 'https://stellar-test.invalid', SESSION_SECRET: 'mock-secret-for-android-unit-test-only',
      ANDROID_ACCESS_CODE: access, APIMART_API_KEY: 'mock-key-no-network', APIMART_VIDEO_ENABLED: '1', APIMART_VIDEO_SECONDS: '4',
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
  // Start without a pre-seeded endpoint or token, just like a fresh configured installation.
  const client = await loadClient({
    environment: ['env-1'], productPhotos: ['prod-1'],
    files: { 'env-1': new File([envBytes], 'env-1.jpg'), 'prod-1': new File([prodBytes], 'prod-1.jpg') },
    fetchLocal,
  });
  const login = code => client.request('/session', { method: 'POST', body: JSON.stringify({ androidCode: code }) });
  assert.equal(client.connected(), false);
  await assert.rejects(login('invalid-code'), /接入码无效/);
  assert.equal(client.connected(), false);
  await login(access);
  assert.equal(client.connected(), true);
  assert.equal([...client.storage.values()].some(value => value.includes(access)), false);
  const installation = client.storage.get('stellar-android-installation');
  const job = await client.request('/jobs', { method: 'POST', body: JSON.stringify(INPUT) });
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

  await client.request('/session', { method: 'DELETE' });
  assert.equal(client.connected(), false);
  await login(access);
  assert.equal(client.storage.get('stellar-android-installation'), installation);
  assert.equal((await client.request('/jobs/' + job.id)).id, job.id);
  client.storage.set('stellar-android-auth-v1', 'expired-test-session');
  await assert.rejects(client.request('/jobs'), error => error.status === 401);
  assert.equal(client.connected(), false);
  await login(access);
  assert.equal((await client.request('/jobs/' + job.id)).id, job.id);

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

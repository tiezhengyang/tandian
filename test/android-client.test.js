const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const vm = require('node:vm');

// Drives the REAL android/client.js request assembly (window.StellarAndroid.request ->
// render) in a VM with minimal browser shims, and captures the actual generation
// request (manifest + uploaded image list) at the fetch boundary - the acceptance
// criterion is the image list in the request, not the thumbnail state.
const SOURCE = resolve(__dirname, '..', 'android', 'client.js');
const ENDPOINT = 'https://mock-backend.test';
const CATALOG = { avatars: [{ id: 'host-lin', name: '内置形象', saved: false }], templates: [] };

const jpegOf = id => new Blob([Buffer.from([0xff, 0xd8, 0xff, ...Buffer.from(id, 'utf8')])], { type: 'image/jpeg' });
const idOf = async part => Buffer.from(await part.arrayBuffer()).subarray(3).toString('utf8');

async function loadClient({ environment, productPhotos, portraits = [], excludedAssets = [], apimartVideo = false, files }) {
  const storage = new Map();
  storage.set('stellar-android-workspace-v1', JSON.stringify({
    environment, products: [{ id: 'product-1', name: '测试菜', detail: '细节', photos: productPhotos }],
    portraits, draft: { excludedAssets }, settings: null,
  }));
  storage.set('stellar-android-endpoint-v1', ENDPOINT);
  storage.set('stellar-android-auth-v1', 'mock-session');
  const fileStore = new Map(Object.entries(files || {}));
  const urlToFile = new Map();
  class TrackedURL extends URL {
    static createObjectURL(file) {
      const url = super.createObjectURL(file);
      urlToFile.set(url, file);
      return url;
    }
  }
  const calls = [];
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
        const state = { fileId: null };
        return {
          width: 0, height: 0,
          getContext: () => ({ drawImage(image) { state.fileId = image.fileId; } }),
          toBlob(callback) { callback(jpegOf(state.fileId)); },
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
        const id = [...fileStore.entries()].find(([, file]) => file === this.file)?.[0];
        if (!id) throw new Error('unknown image');
        this.fileId = id;
        this.naturalWidth = 320;
        this.naturalHeight = 480;
      }
    },
    fetch: async (url, options = {}) => {
      const address = String(url);
      calls.push({ address, body: options.body });
      if (address === '/catalog.json') return Response.json(CATALOG);
      if (address === ENDPOINT + '/api/android/capabilities') return Response.json({ apimartVideo, accents: [] });
      if (address === ENDPOINT + '/api/android/reels') return Response.json({ id: 'job-captured' });
      throw new Error('unexpected fetch: ' + address);
    },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(await readFile(SOURCE, 'utf8'), context, { filename: 'android-client.js' });
  return { request: context.window.StellarAndroid.request, calls };
}

const INPUT = {
  productId: 'product-1', avatarId: 'host-lin', storyboard: '开场｜口播「看看这家店。」',
  aspectRatio: '9:16', language: 'zh', templateId: '', voice: 'natural', accent: 'standard', videoModel: 'standard',
};
async function submit(client, input = INPUT) {
  return client.request('/jobs', { method: 'POST', body: JSON.stringify(input) });
}
async function capturedRequest(calls) {
  const entry = calls.find(call => call.address === ENDPOINT + '/api/android/reels');
  if (!entry) return null;
  const form = entry.body;
  const manifest = JSON.parse(form.get('manifest'));
  const images = [];
  for (const [name, value] of form.entries()) if (name === 'image') images.push(await idOf(value));
  return { manifest, images };
}

test('removed 出镜 image (preset) blocks the generation request', async () => {
  const client = await loadClient({
    environment: ['env-1'], productPhotos: ['prod-1'],
    excludedAssets: ['host-lin'],
    files: { 'env-1': new File([jpegOf('env-1')], 'env-1.jpg'), 'prod-1': new File([jpegOf('prod-1')], 'prod-1.jpg') },
  });
  await assert.rejects(() => submit(client), { message: '出镜形象已在本条视频移除，请重新选择出镜形象。' });
  assert.equal(await capturedRequest(client.calls), null, 'no generation request may be sent');
});

test('removed 出镜 image (custom photo) blocks the generation request', async () => {
  const client = await loadClient({
    environment: ['env-1'], productPhotos: ['prod-1'], portraits: ['portrait-1'],
    excludedAssets: ['portrait-1'],
    files: {
      'env-1': new File([jpegOf('env-1')], 'env-1.jpg'), 'prod-1': new File([jpegOf('prod-1')], 'prod-1.jpg'),
      'portrait-1': new File([jpegOf('portrait-1')], 'portrait-1.jpg'),
    },
  });
  await assert.rejects(() => submit(client, { ...INPUT, avatarId: 'portrait-1' }), { message: '出镜形象已在本条视频移除，请重新选择出镜形象。' });
  assert.equal(await capturedRequest(client.calls), null, 'no generation request may be sent');
});

test('APIMart mode rejects a multi-image selection instead of truncating it', async () => {
  const client = await loadClient({
    environment: ['env-1', 'env-2'], productPhotos: ['prod-1'], apimartVideo: true,
    files: {
      'env-1': new File([jpegOf('env-1')], 'env-1.jpg'), 'env-2': new File([jpegOf('env-2')], 'env-2.jpg'),
      'prod-1': new File([jpegOf('prod-1')], 'prod-1.jpg'),
    },
  });
  await assert.rejects(() => submit(client), { message: 'APIMart 出片每次只使用一张门店图和一张产品图，请先移除多余素材再提交。' });
  assert.equal(await capturedRequest(client.calls), null, 'no generation request may be sent');
});

test('APIMart mode sends exactly one environment and one product image', async () => {
  const client = await loadClient({
    environment: ['env-1'], productPhotos: ['prod-1'], apimartVideo: true,
    files: { 'env-1': new File([jpegOf('env-1')], 'env-1.jpg'), 'prod-1': new File([jpegOf('prod-1')], 'prod-1.jpg') },
  });
  const job = await submit(client);
  assert.equal(job.id, 'job-captured');
  const request = await capturedRequest(client.calls);
  assert.equal(request.manifest.environmentCount, 1);
  assert.equal(request.manifest.productCount, 1);
  assert.equal(request.manifest.preset, 'host-lin');
  assert.equal(request.manifest.cloudMediaConsent, true);
  assert.deepEqual(request.images, ['env-1', 'prod-1'], 'preset presenter adds no uploaded avatar file');
});

test('non-APIMart mode keeps the full multi-image list in the request', async () => {
  const client = await loadClient({
    environment: ['env-1', 'env-2'], productPhotos: ['prod-1'], portraits: ['portrait-1'],
    files: {
      'env-1': new File([jpegOf('env-1')], 'env-1.jpg'), 'env-2': new File([jpegOf('env-2')], 'env-2.jpg'),
      'prod-1': new File([jpegOf('prod-1')], 'prod-1.jpg'), 'portrait-1': new File([jpegOf('portrait-1')], 'portrait-1.jpg'),
    },
  });
  await submit(client, { ...INPUT, avatarId: 'portrait-1' });
  const request = await capturedRequest(client.calls);
  assert.equal(request.manifest.environmentCount, 2);
  assert.equal(request.manifest.productCount, 1);
  assert.equal(request.manifest.preset, undefined);
  assert.deepEqual(request.images, ['env-1', 'env-2', 'prod-1', 'portrait-1']);
});

test('step-5 exclusions filter the request image list for environment and product', async () => {
  const client = await loadClient({
    environment: ['env-1', 'env-2'], productPhotos: ['prod-1', 'prod-2'],
    excludedAssets: ['env-2'],
    files: {
      'env-1': new File([jpegOf('env-1')], 'env-1.jpg'), 'env-2': new File([jpegOf('env-2')], 'env-2.jpg'),
      'prod-1': new File([jpegOf('prod-1')], 'prod-1.jpg'), 'prod-2': new File([jpegOf('prod-2')], 'prod-2.jpg'),
      'portrait-x': new File([jpegOf('portrait-x')], 'portrait-x.jpg'),
    },
  });
  await submit(client, { ...INPUT, avatarId: 'portrait-x' });
  const request = await capturedRequest(client.calls);
  assert.equal(request.manifest.environmentCount, 1);
  assert.equal(request.manifest.productCount, 2);
  assert.deepEqual(request.images, ['env-1', 'prod-1', 'prod-2', 'portrait-x']);
});

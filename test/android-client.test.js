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
const CATALOG = { avatars: [{ id: 'host-lin', name: '内置形象', saved: false }],
  templates: require('../server/templates').listTemplates('http://127.0.0.1:8791') };

const jpegOf = id => new Blob([Buffer.from([0xff, 0xd8, 0xff, ...Buffer.from(id, 'utf8')])], { type: 'image/jpeg' });
const idOf = async part => Buffer.from(await part.arrayBuffer()).subarray(3).toString('utf8');

async function loadClient({ environment, productPhotos, portraits = [], imageRequests = {}, excludedAssets = [], apimartVideo = false, files,
  deleteResponse, submitReel, mockImages, confirm = () => true, preview = false, storage = new Map() }) {
  if (!storage.has('stellar-android-workspace-v1')) storage.set('stellar-android-workspace-v1', JSON.stringify({
    environment, products: [{ id: 'product-1', name: '测试菜', detail: '细节', photos: productPhotos }],
    portraits, imageRequests, draft: { excludedAssets }, settings: null,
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
    location: preview ? new URL('http://127.0.0.1:8791') : { origin: 'https://appassets.androidplatform.net' },
    window: { confirm },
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
              const transaction = { objectStore: () => ({
                get: id => ({ result: fileStore.get(id) }),
                put: (file, id) => { fileStore.set(id, file); return { result: id }; },
              }) };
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
      if (mockImages) return mockImages(address, options);
      if (deleteResponse && address === ENDPOINT + '/api/jobs/old-job' && options.method === 'DELETE') return deleteResponse;
      if (address === ENDPOINT + '/api/android/capabilities') return Response.json({ apimartVideo, accents: [] });
      if (address === ENDPOINT + '/api/android/reels') return submitReel ? submitReel(options) : Response.json({ id: 'job-captured' });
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

for (const fee of [null, 100]) test(`product image retry and restart reuse the accepted task (fee ${fee})`, async () => {
  const storage = new Map();
  const submissions = [];
  let uploads = 0, polls = 0, downloads = 0, confirmations = 0, consent = false;
  const options = {
    storage, files: { dish: new File([jpegOf('dish')], 'camera-reference.jpg') },
    confirm(text) { confirmations++; assert.match(text, /产品实拍图/); return consent; },
    async mockImages(url, request) {
      if (url.endsWith('/android/capabilities')) return Response.json({ imageAI: true, imageEditAI: true, walletBilling: fee && { imageFen: fee } });
      if (url.endsWith('/assets?kind=product')) {
        uploads++;
        assert.equal(await idOf(request.body.get('image')), 'dish');
        assert.equal(request.body.get('image').type, 'image/jpeg');
        return Response.json({ id: 'service-photo' });
      }
      if (url.endsWith('/studio/images')) {
        submissions.push(request.headers['Idempotency-Key']);
        assert.deepEqual(JSON.parse(request.body), { prompt: '菜品实拍', kind: 'product', referenceId: 'service-photo', ...(fee ? { walletQuoteFen: fee } : {}) });
        if (submissions.length === 1) throw new Error('lost acceptance response');
        return Response.json({ id: 'accepted' });
      }
      if (url.endsWith('/studio/images/accepted')) {
        if (++polls === 1) throw new Error('poll disconnected');
        return Response.json({ state: 'READY', image: { url: ENDPOINT + '/studio-image/accepted.jpg' } });
      }
      assert.equal(url, ENDPOINT + '/studio-image/accepted.jpg');
      downloads++;
      return new Response(jpegOf('generated'));
    },
  };
  const submit = client => client.request('/studio/images', { method: 'POST', body: JSON.stringify({ kind: 'product', prompt: '菜品实拍', referenceId: 'dish' }) });
  let client = await loadClient(options);
  await assert.rejects(submit(client), /已取消/);
  assert.equal(uploads, 0);
  consent = true;
  await assert.rejects(submit(client), /lost acceptance response/);
  client = await loadClient(options);
  const [accepted, duplicate] = await Promise.all([submit(client), submit(client)]);
  assert.equal(accepted.id, 'accepted');
  assert.equal(duplicate.id, 'accepted');
  assert.equal(uploads, 1);
  assert.equal(submissions.length, 2);
  assert.ok(submissions[0]);
  assert.equal(submissions[1], submissions[0]);
  await assert.rejects(client.request('/studio/images/accepted'), /poll disconnected/);
  client = await loadClient(options);
  assert.equal((await submit(client)).id, 'accepted');
  assert.equal(submissions.length, 2);
  assert.equal(confirmations, 2, 'one denial and one acceptance');
  const results = await Promise.all([client.request('/studio/images/accepted'), client.request('/studio/images/accepted')]);
  assert.equal(results[0].state, 'READY');
  assert.equal(results[0].image.id, results[1].image.id);
  assert.equal(downloads, 1);
});

test('a terminal image failure allows a new avatar generation with a fresh key', async () => {
  const keys = [];
  const client = await loadClient({ mockImages: async (url, options) => {
    if (url.endsWith('/android/capabilities')) return Response.json({ imageAI: true });
    if (url.endsWith('/studio/images')) {
      keys.push(options.headers['Idempotency-Key']);
      return Response.json({ id: 'avatar-' + keys.length });
    }
    return Response.json({ state: 'FAILED', error: '上游失败' });
  } });
  const submit = () => client.request('/studio/images', { method: 'POST', body: JSON.stringify({ kind: 'avatar', prompt: '虚构主持人' }) });
  assert.equal((await submit()).id, 'avatar-1');
  assert.equal((await client.request('/studio/images/avatar-1')).state, 'FAILED');
  assert.equal((await submit()).id, 'avatar-2');
  assert.notEqual(keys[0], keys[1]);
});
test('deleting a remote work accepts an empty success and keeps server errors visible', async () => {
  const client = await loadClient({ deleteResponse: new Response(null, { status: 204 }) });
  assert.equal(await client.request('/jobs/old-job', { method: 'DELETE' }), null);
  const refused = await loadClient({ deleteResponse: Response.json({ message: '任务尚未完成' }, { status: 409 }) });
  await assert.rejects(refused.request('/jobs/old-job', { method: 'DELETE' }), { status: 409, message: '任务尚未完成' });
});
async function submit(client, input = INPUT) {
  return client.request('/jobs', { method: 'POST', body: JSON.stringify(input) });
}
test('a lost generation response reuses its key until the server confirms the work was deleted', async () => {
  const keys = [];
  const client = await loadClient({
    environment: ['env'], productPhotos: ['dish'],
    files: { env: new File([jpegOf('env')], 'env.jpg'), dish: new File([jpegOf('dish')], 'dish.jpg') },
    submitReel(options) {
      keys.push(options.headers['Idempotency-Key']);
      if (keys.length === 1) throw new Error('network interrupted');
      if (keys.length === 2) return Response.json({ message: '该作品已删除' }, { status: 410 });
      return Response.json({ id: 'new-work' });
    },
  });
  await assert.rejects(submit(client), /network interrupted/);
  await assert.rejects(submit(client), { status: 410 });
  assert.equal((await submit(client)).id, 'new-work');
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2], 'a new user submission gets its own key after confirmed deletion');
});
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

test('Magi-2 uses this service generated avatar without uploading the local portrait', async () => {
  const remoteId = '5cd2e081-4f4b-4bb0-8c0d-bf480f346800';
  for (const [record, allowed] of [
    [{ asset: 'local-portrait', kind: 'avatar', origin: ENDPOINT }, true],
    [{ asset: 'local-portrait', kind: 'avatar' }, true], // Saved before origin tracking.
    [{ asset: 'local-portrait', kind: 'avatar', origin: 'https://other.test' }, false],
    [{ asset: 'local-portrait', kind: 'product', origin: ENDPOINT }, false],
    [null, false],
  ]) {
    const client = await loadClient({
      environment: ['env'], productPhotos: ['prod'], portraits: ['local-portrait'], apimartVideo: true,
      imageRequests: record ? { [remoteId]: record } : {},
      files: { env: jpegOf('env'), prod: jpegOf('prod') },
    });
    const submitted = submit(client, { ...INPUT, avatarId: 'local-portrait' });
    if (!allowed) {
      await assert.rejects(submitted, /当前出片服务生成的 AI 出镜形象/);
      assert.equal(await capturedRequest(client.calls), null);
      continue;
    }
    await submitted;
    const { manifest, images } = await capturedRequest(client.calls);
    assert.equal(manifest.generatedAvatarId, remoteId);
    assert.equal(manifest.preset, undefined);
    assert.deepEqual(images, ['env', 'prod']);
  }
});

test('no-presenter mode (avatarMode: none) submits only environment and product photos', async () => {
  const client = await loadClient({
    environment: ['env-1'], productPhotos: ['prod-1'], apimartVideo: true,
    files: { 'env-1': new File([jpegOf('env-1')], 'env-1.jpg'), 'prod-1': new File([jpegOf('prod-1')], 'prod-1.jpg') },
  });
  const job = await submit(client, { ...INPUT, avatarId: '', avatarMode: 'none' });
  assert.equal(job.id, 'job-captured');
  const request = await capturedRequest(client.calls);
  assert.equal(request.manifest.avatarMode, 'none');
  assert.equal(request.manifest.preset, undefined);
  assert.deepEqual(request.images, ['env-1', 'prod-1']);
});

const presenterInput = {
  ...INPUT, templateId: 'food-host-guide-v1', environmentId: 'env-b', productPhotoId: 'dish-b',
  shop: '塘西小馆', dish: '炖豆腐', detail: '使用北豆腐', address: '塘西街一号', intro: '一楼散座',
  presenterCopy: '今天在塘西小馆看一看这份炖豆腐。',
  storyboard: '另一个店的旧草稿',
};
const presenterFiles = Object.fromEntries(['env-a','env-b','dish-a','dish-b','portrait'].map(id => [id, jpegOf(id)]));
const presenterPhotos = { environment: ['env-a', 'env-b'], productPhotos: ['dish-a', 'dish-b'], portraits: ['portrait'], files: presenterFiles };

test('presenter preview uses selected photos and facts, retries with the original key and reopens its signed work', async () => {
  const storage = new Map(), keys = [], photoSets = [], manifests = [];
  const finished = { id: 'b6d7c388-ae77-4683-b1fb-f6625cb6a9fe', state:'READY', generationKind:'presenter-preview', videoUrl:'/media/real/output.mp4?token=local' };
  const options = { ...presenterPhotos, storage, preview: true,
    confirm() { throw new Error('local preset must not require cloud or portrait consent'); },
    async mockImages(address, options) {
      assert.ok(address.startsWith('/api/'), 'loopback must ignore historical cloud credentials');
      if (address === '/api/session') return Response.json({ mode:'preview', token:'phone' });
      assert.equal(options.headers.Authorization,'Bearer phone');
      if (address === '/api/jobs/' + finished.id) return Response.json(finished);
      if (address === '/api/jobs') return Response.json([finished]);
      assert.equal(address, '/api/android/reels');
      const form = options.body;
      photoSets.push(await Promise.all(form.getAll('image').map(idOf)));
      manifests.push(JSON.parse(form.get('manifest')));
      keys.push(options.headers['Idempotency-Key']);
      if (keys.length === 1) throw new Error('lost response');
      return Response.json(finished);
    },
  };
  let client = await loadClient(options);
  await assert.rejects(submit(client,presenterInput), /lost response/);
  client = await loadClient(options);
  assert.equal((await submit(client,presenterInput)).id, finished.id);
  assert.equal(keys[0],keys[1]); assert.ok(keys[0]);
  assert.deepEqual(photoSets[0], ['env-b','dish-b']);
  assert.deepEqual(manifests[0], manifests[1]);
  const first = manifests[0];
  assert.deepEqual([first.templateId, first.shop, first.dish, first.detail, first.presenterCopy, first.preset],
    ['food-host-guide-v1','塘西小馆','炖豆腐','使用北豆腐',presenterInput.presenterCopy,'host-lin']);
  assert.deepEqual([first.address, first.intro], ['塘西街一号','一楼散座']);
  assert.ok(!('storyboard' in first) && !('cloudMediaConsent' in first) && !('walletQuoteFen' in first));
  assert.equal((await client.request('/jobs')).find(j => j.id === finished.id).videoUrl, finished.videoUrl);
  assert.equal((await client.request('/jobs/' + finished.id)).generationKind, 'presenter-preview');
  await submit(client,{...presenterInput, environmentId:'env-a', productPhotoId:'dish-a', avatarId:'portrait', portraitConsent:true, shop:'南山茶室', dish:'岩茶', detail:'', address:'', intro:'', presenterCopy:''});
  assert.notEqual(keys[2],keys[0]); assert.deepEqual(photoSets[2], ['env-a','dish-a','portrait']);
  assert.deepEqual([manifests[2].shop,manifests[2].dish,manifests[2].portraitConsent], ['南山茶室','岩茶',true]);
  assert.ok(!manifests[2].presenterCopy && !manifests[2].preset);
  assert.ok(!manifests[2].address && !manifests[2].intro);
});

test('paid checkout quotes 15, 30 and 60 second videos from videoPrices', async () => {
  const confirms = [];
  const manifests = [];
  const prices = { 15: 990, 30: 1990, 60: 3990 };
  const client = await loadClient({
    environment: ['env-1'], productPhotos: ['prod-1'],
    files: { 'env-1': new File([jpegOf('env-1')], 'env-1.jpg'), 'prod-1': new File([jpegOf('prod-1')], 'prod-1.jpg') },
    confirm(text) { confirms.push(text); return true; },
    mockImages: async (url, options) => {
      if (url.endsWith('/android/capabilities')) return Response.json({ apimartVideo: true, walletBilling: { imageFen: 100, videoFen: 990, videoPrices: prices, presenterVideoFen: 990 } });
      manifests.push(JSON.parse(options.body.get('manifest')));
      return Response.json({ id: 'paid-' + manifests.length });
    },
  });
  const base = { ...INPUT, avatarMode: 'none', avatarId: '' };
  for (const [seconds, fen] of Object.entries(prices)) {
    await submit(client, { ...base, duration: Number(seconds), storyboard: `开场｜口播「时长${seconds}秒。」` });
    assert.equal(manifests.at(-1).duration, Number(seconds));
    assert.equal(manifests.at(-1).walletQuoteFen, fen);
  }
  await submit(client, { ...base, storyboard: '开场｜口播「默认十五秒。」' });
  assert.equal(manifests.at(-1).duration, 15);
  assert.equal(manifests.at(-1).walletQuoteFen, 990);
  assert.ok(confirms.some(text => text.includes('生成 15 秒视频：¥9.90')));
  assert.ok(confirms.some(text => text.includes('生成 30 秒视频：¥19.90')));
  assert.ok(confirms.some(text => text.includes('生成 60 秒视频：¥39.90')));
  await assert.rejects(submit(client, { ...base, duration: 45, storyboard: '开场｜口播「不支持的时长。」' }), /45 秒付费视频暂未开放/);
  assert.equal(manifests.length, 4);
});

test('presenter cloud submissions require service, current consent and the presenter-specific quote', async () => {
  const calls=[],confirmations=[]; let cloud=false, allow=false;
  const client = await loadClient({ ...presenterPhotos,
    confirm(question) { confirmations.push(question); return allow; },
    mockImages: async (url,options) => {
      assert.ok(url.startsWith(ENDPOINT));
      if (url.endsWith('/android/capabilities')) return Response.json({apimartVideo:cloud,walletBilling:{presenterVideoFen:990,videoFen:null}});
      calls.push({ form:options.body, headers:options.headers });
      return Response.json({id:'cloud-test'});
    },
  });
  await assert.rejects(submit(client,presenterInput), /Magi-2|云端/);
  cloud=true;
  await assert.rejects(submit(client,{...presenterInput,avatarId:'portrait'}), /肖像|授权/);
  await assert.rejects(submit(client,{...presenterInput,avatarId:'portrait',portraitConsent:true}), /取消/);
  assert.equal(calls.length,0);
  allow=true;
  assert.equal((await submit(client,{...presenterInput,avatarId:'portrait',portraitConsent:true})).id,'cloud-test');
  const manifest=JSON.parse(calls[0].form.get('manifest'));
  assert.ok(confirmations.some(text => text.includes('9.90')));
  assert.ok(confirmations.some(text => text.includes('APIMart')));
  assert.deepEqual([manifest.cloudMediaConsent,manifest.portraitConsent,manifest.walletQuoteFen],[true,true,990]);
  assert.equal(manifest.duration, undefined);
  assert.deepEqual(await Promise.all(calls[0].form.getAll('image').map(idOf)),['env-b','dish-b','portrait']);
  await submit(client,{...presenterInput,avatarId:'portrait',portraitConsent:true,duration:60,presenterCopy:'再看一分钟也不会改成六十秒。'});
  const longer = JSON.parse(calls[1].form.get('manifest'));
  assert.equal(longer.walletQuoteFen, 990);
  assert.equal(longer.duration, undefined);
});

test('each bundled template uses its current selection, never a demo movie, including empty-copy requests', async () => {
  const seen = [];
  const client = await loadClient({ ...presenterPhotos, preview:true, mockImages: async (url, options) => {
    if (url === '/api/session') return Response.json({mode:'preview', token:'local'});
    assert.equal(url, '/api/android/reels');
    const form = options.body, manifest = JSON.parse(form.get('manifest'));
    assert.deepEqual(await Promise.all(form.getAll('image').map(idOf)), ['env-a','dish-b']);
    assert.equal(manifest.shop,'苏堤小馆');
    assert.ok(!Object.hasOwn(manifest,'cloudMediaConsent'));
    seen.push(manifest);
    return Response.json({id:'session-work-' + seen.length});
  } });
  for (const template of CATALOG.templates) {
    const job = await submit(client,{...presenterInput, templateId:template.id, shop:'苏堤小馆', presenterCopy:'', storyboard:'',
      avatarMode:template.presenterRemix ? 'custom' : 'none', environmentId:'env-a'});
    assert.equal(job.id,'session-work-' + seen.length);
    const manifest = seen.at(-1);
    assert.equal(manifest.templateId, template.id);
    assert.equal(manifest[template.presenterRemix ? 'presenterCopy' : 'templateCopy'], '');
    assert.equal(manifest.preset, template.presenterRemix ? 'host-lin' : undefined);
  }
  assert.equal(seen.length, CATALOG.templates.length);
  const demo = await submit(client,{...presenterInput, templateId:''});
  assert.match(demo.id,/^demo-/);
  assert.match((await client.request('/jobs/' + demo.id)).title,/^示例/);
});

test('switching stores clears an unbound legacy product instead of selecting it for another merchant', async () => {
  const storage = new Map([['stellar-android-workspace-v1',JSON.stringify({
    storePresets:[{id:'a',name:'甲店',environmentIds:[]},{id:'b',name:'乙店',environmentIds:[]}],
    activeStoreId:'a', store:{name:'甲店'}, products:[{id:'legacy',name:'旧菜',photos:['dish-a']}],
    draft:{productId:'legacy'},
  })]]);
  const client = await loadClient({storage});
  const result = await client.request('/studio/store-presets/select',{method:'POST',body:JSON.stringify({id:'b'})});
  assert.equal(result.product,null);
  assert.equal(JSON.parse(storage.get('stellar-android-workspace-v1')).draft.productId,'');
});

test('preview renewal resubmits the same request key, and a non-preview session cannot submit media', async () => {
  for (const mode of ['preview','android']) {
    const storage = new Map([['stellar-preview-template-session-v1','expired']]), attempts=[];
    const client = await loadClient({...presenterPhotos,preview:true,storage,mockImages: async (url,options) => {
      if (url === '/api/session') return Response.json({mode,token:'renewed'});
      assert.equal(url,'/api/android/reels');
      attempts.push(options.headers);
      return options.headers.Authorization === 'Bearer expired' ? Response.json({message:'expired'},{status:401}) : Response.json({id:'recovered'});
    }});
    if (mode === 'preview') {
      assert.equal((await submit(client,presenterInput)).id,'recovered');
      assert.equal(attempts.length,2);
      assert.equal(attempts[0]['Idempotency-Key'],attempts[1]['Idempotency-Key']);
    } else {
      await assert.rejects(submit(client,presenterInput),/预览|本机/);
      assert.equal(attempts.length,1);
    }
  }
});

test('template submissions reject removed or ambiguous photos and incomplete presenter choices before upload', async () => {
  const client = await loadClient({...presenterPhotos, preview:true, excludedAssets:['env-a'],
    mockImages:() => {throw new Error('unexpected upload');}});
  for (const [overrides,reason] of [
    [{environmentId:'env-a'},/门店环境图/], [{productPhotoId:undefined},/产品图/],
    [{avatarId:'',avatarMode:'none'},/出镜人物/], [{avatarId:'portrait'},/肖像/],
  ]) await assert.rejects(submit(client,{...presenterInput,...overrides}),reason);
  assert.deepEqual(client.calls.map(x=>x.address),['/catalog.json']);
});

test('a selected template drafts from the current merchant without propagating a previous merchant description', async () => {
  const storage = new Map([['stellar-android-workspace-v1',JSON.stringify({
    store:{name:'昨日饺子馆',intro:'旧店独家陈设'},products:[{id:'old',name:'饺子',detail:'旧店特色',photos:[]}],
  })]]);
  const client = await loadClient({storage,preview:true,mockImages:() => {throw Error('unexpected network');}});
  const body={templateId:'food-host-guide-v1',shopName:'新铺子',dishName:'红茶',intro:'二楼有茶座',highlight:'店内冲泡',idea:'介绍一下'};
  const draft=await client.request('/draft',{method:'POST',body:JSON.stringify(body)});
  assert.match(draft.storyboard,/新铺子/);assert.match(draft.storyboard,/二楼有茶座/);assert.match(draft.storyboard,/红茶/);
  assert.doesNotMatch(draft.storyboard,/昨日|独家|饺子/);
  const next=await client.request('/draft',{method:'POST',body:JSON.stringify({...body,variant:1})});
  assert.notEqual(next.storyboard,draft.storyboard);
});

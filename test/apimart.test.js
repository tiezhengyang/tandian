const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, writeFile, readFile, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createApimart, reelPrompt } = require('../server/apimart');

const key = 'mock-not-a-real-key';
const root = 'https://api.apimart.ai/v1';
const image = 'https://getapib.org/f/image/example.jpg';
const video = 'https://upload.apimart.ai/f/video/example.mp4';
const env = { APIMART_API_KEY: key, APIMART_VIDEO_ENABLED: '1' };
const json = value => Response.json(value);

test('uploads a normalized JPEG with explicit 3-day retention, submits three references and downloads without credentials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-apimart-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const photo = join(dir, 'source.jpg');
  const output = join(dir, 'result.mp4');
  await writeFile(photo, Buffer.from([255, 216, 255, 217]));
  const calls = [];
  const apimart = createApimart(env, { pause: async () => {}, fetch: async (url, options) => {
    const target = String(url);
    calls.push(target);
    assert.equal(options.redirect, 'error');
    if (target === root + '/uploads/images?retention_days=3') {
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, 'Bearer ' + key);
      assert.equal(options.body.get('file').type, 'image/jpeg');
      return json({ url: image, retention_days: 3 });
    }
    if (target === root + '/videos/generations') {
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'magi-2');
      assert.equal(body.aspect_ratio, '9:16');
      assert.equal(body.resolution, '1080p');
      assert.equal(body.generate_audio, true);
      assert.equal(body.duration, 8);
      assert.equal(body.omni_reference_task_type, 'reference');
      assert.deepEqual(body.image_with_roles, Array(3).fill({ url: image, role: 'reference_image' }));
      assert.match(body.prompt, /@Image1.*@Image2.*@Image3/s);
      return json({ code: 200, data: [{ task_id: 'task-abc_123' }] });
    }
    if (target === root + '/tasks/task-abc_123') {
      const step = calls.filter(x => x === target).length;
      const status = ['pending', 'processing', 'completed'][step - 1];
      return json({ code: 200, data: { status, ...(status === 'completed' ? { result: { videos: [{ url: [video] }] } } : {}) } });
    }
    assert.equal(target, video);
    assert.equal(options.headers?.Authorization, undefined);
    return new Response('test-bytes', { headers: { 'content-type': 'video/mp4' } });
  } });
  const urls = [];
  for (let i = 0; i < 3; i++) urls.push(await apimart.upload(photo));
  const prompt = reelPrompt({ facts: { shop: '青岛测试店', dish: '虾' }, lines: ['看看这道菜'], language: 'zh' });
  assert.equal(await apimart.submit(urls, prompt), 'task-abc_123');
  await apimart.download(await apimart.wait('task-abc_123'), output);
  assert.equal(await readFile(output, 'utf8'), 'test-bytes');
  assert.equal(calls.length, 8);
});

test('MAGI-2 accepts only 4 to 30 whole seconds', () => {
  for (const duration of [4, 15, 30]) {
    assert.equal(createApimart({ ...env, APIMART_VIDEO_SECONDS: String(duration) }).duration, duration);
  }
  for (const duration of [3, 4.5, 31]) {
    assert.throws(() => createApimart({ ...env, APIMART_VIDEO_SECONDS: String(duration) }), /4–30/);
  }
});

test('outstanding or temporarily unreachable tasks keep their original IDs at the polling deadline', async () => {
  for (const reachable of [true, false]) {
    let clock = 0;
    const api = createApimart(env, {
      now: () => clock, pause: async () => { clock += 12 * 60 * 1000; },
      fetch: async url => {
        assert.equal(url, root + '/tasks/original-id');
        if (!reachable) throw new Error('temporary network outage');
        return json({ data: { status: 'processing' } });
      },
    });
    await assert.rejects(api.wait('original-id'), { code: 'APIMART_TASK_PENDING' });
  }
});

test('defaults to disabled and rejects unconfigured CDN, malformed task and unconfirmed billing without leaking secrets', async () => {
  assert.equal(createApimart({ APIMART_API_KEY: key }), null);
  assert.throws(() => createApimart({ APIMART_VIDEO_ENABLED: '1' }), /APIMART_API_KEY/);
  const api = createApimart(env, { fetch: async () => json({ data: { status: 'failed', error: { message: key } } }) });
  await assert.rejects(api.download('https://evil.example/movie.mp4', 'unused'), /来源/);
  await assert.rejects(api.wait('../query'), /编号/);
  await assert.rejects(api.wait('task-failed'), error => error.message.includes('未生成') && !error.message.includes(key));
});

test('a temporary CDN outage keeps an accepted video recoverable', async () => {
  const api = createApimart(env, { fetch: async (url, options) => {
    assert.equal(url, video);
    assert.equal(options.headers?.Authorization, undefined);
    return new Response(null, { status: 503 });
  } });
  await assert.rejects(api.download(video, 'unused'), { code: 'APIMART_TASK_PENDING' });
});

test('does not continue to a video purchase after APIMart reports charged upload overage', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-apimart-billing-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const photo = join(dir, 'source.jpg');
  await writeFile(photo, Buffer.from([255, 216, 255, 217]));
  const api = createApimart(env, { fetch: async () => json({ url: image, retention_days: 3, overage: { charged: true } }) });
  await assert.rejects(api.upload(photo), /付费上传/);
});

test('submits the edited storyboard intact in the selected landscape format', async () => {
  const storyboard = '开场：低机位推进；口播「今天来看小炒黄牛肉。」\n结尾：老式钵碗的近景，保留环境声。';
  const prompt = reelPrompt({ facts: { shop: '测试店', dish: '黄牛肉' }, storyboard, aspectRatio: '16:9', language: 'zh' });
  const api = createApimart(env, { fetch: async (_url, { body }) => {
    const request = JSON.parse(body);
    assert.equal(request.aspect_ratio, '16:9');
    assert.equal(request.duration, 15);
    assert.ok(request.prompt.includes(storyboard));
    return json({ data: [{ task_id: 'landscape-one' }] });
  } });
  await assert.rejects(api.submit([image, image, image], prompt, '16:9', 3), /4–30/);
  assert.equal(await api.submit([image, image, image], prompt, '16:9', 15), 'landscape-one');
});

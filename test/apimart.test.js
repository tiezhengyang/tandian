const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, writeFile, readFile, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createApimart, reelPrompt } = require('../server/apimart');

const key = 'mock-not-a-real-key';
const root = 'https://api.apimart.ai/v1';
const image = 'https://upload.apimart.ai/f/image/example.jpg';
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
      assert.equal(body.model, 'kling-v4-flash');
      assert.equal(body.aspect_ratio, '9:16');
      assert.equal(body.resolution, '720p');
      assert.equal(body.duration, 8);
      assert.equal(body.omni_reference_task_type, 'reference');
      assert.deepEqual(body.image_with_roles, Array(3).fill({ url: image, role: 'reference_image' }));
      assert.match(body.prompt, /@Image1.*@Image2.*@Image3/s);
      return json({ code: 200, data: [{ task_id: 'task-abc_123' }] });
    }
    if (target === root + '/tasks/task-abc_123') {
      return json({ code: 200, data: calls.filter(x => x === target).length === 1
        ? { status: 'processing' } : { status: 'completed', result: { videos: [{ url: [video] }] } } });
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
  assert.equal(calls.length, 7);
});

test('defaults to disabled and rejects unconfigured CDN, malformed task and unconfirmed billing without leaking secrets', async () => {
  assert.equal(createApimart({ APIMART_API_KEY: key }), null);
  assert.throws(() => createApimart({ APIMART_VIDEO_ENABLED: '1' }), /APIMART_API_KEY/);
  const api = createApimart(env, { fetch: async () => json({ data: { status: 'failed', error: { message: key } } }) });
  await assert.rejects(api.download('https://evil.example/movie.mp4', 'unused'), /来源/);
  await assert.rejects(api.wait('../query'), /编号/);
  await assert.rejects(api.wait('task-failed'), error => error.message.includes('未生成') && !error.message.includes(key));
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
    assert.ok(request.prompt.includes(storyboard));
    return json({ data: [{ task_id: 'landscape-one' }] });
  } });
  assert.equal(await api.submit([image, image, image], prompt, '16:9'), 'landscape-one');
});

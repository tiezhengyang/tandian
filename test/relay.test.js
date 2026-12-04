const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createRelay, createApimartCreative } = require('../server/relay');

const env = {
  AI_RELAY_API_KEY: 'test-credential',
  AI_RELAY_BASE_URL: 'https://relay.example/v1/',
  AI_RELAY_CHAT_MODEL: 'test-chat',
  AI_RELAY_IMAGE_MODEL: 'test-image',
  AI_RELAY_IMAGE_EDIT_MODEL: 'test-edit',
  AI_RELAY_TTS_MODEL: 'test-speech',
  AI_RELAY_VOICE: 'voice-one',
  AI_RELAY_VOICE_YUE: 'voice-cantonese',
  AI_RELAY_DASHSCOPE_BASE_URL: 'https://relay.example/api/v1',
  AI_RELAY_AVATAR_MODEL: 'test-avatar',
  AI_RELAY_MEDIA_ORIGINS: 'https://cdn.relay.example',
};

test('relay sends each capability to its configured endpoint and keeps credentials off media requests', async () => {
  const wav = Buffer.from('524946462400000057415645', 'hex');
  const fixture = Buffer.from('test image');
  const cdn = 'https://cdn.relay.example/item';
  const seen = [];
  const relay = createRelay(env, async (input, options) => {
    const url = new URL(input);
    seen.push(url.pathname);
    assert.equal(options.redirect, 'error');
    if (url.origin === new URL(cdn).origin) {
      assert.equal(options.headers?.Authorization, undefined);
      return new Response(fixture);
    }
    assert.equal(options.headers.Authorization, 'Bearer test-credential');
    if (url.pathname === '/v1/images/edits') {
      assert.equal(options.body.get('model'), 'test-edit');
      assert.deepEqual(Buffer.from(await options.body.get('image').arrayBuffer()), fixture);
      assert.equal(options.headers['Content-Type'], undefined);
      return Response.json({ data: [{ url: cdn }] });
    }
    if (url.pathname === '/api/v1/tasks/123') {
      return Response.json({ output: { task_status: 'SUCCEEDED', results: { video_url: cdn } } });
    }
    const body = JSON.parse(options.body);
    if (url.pathname === '/v1/chat/completions') {
      assert.equal(body.model, 'test-chat');
      return Response.json({ choices: [{ message: { content: '```json\n{"lines":["a","b","c"]}\n```' } }] });
    }
    if (url.pathname === '/v1/images/generations') {
      assert.equal(body.model, 'test-image');
      return Response.json({ data: [{ b64_json: fixture.toString('base64') }] });
    }
    if (url.pathname === '/v1/audio/speech') {
      assert.equal(body.model, 'test-speech');
      assert.equal(body.voice, 'voice-cantonese');
      assert.equal(body.response_format, 'wav');
      return new Response(wav);
    }
    assert.equal(url.pathname, '/api/v1/services/aigc/image2video/video-synthesis');
    assert.equal(options.headers['X-DashScope-Async'], 'enable');
    assert.equal(body.model, 'test-avatar');
    assert.equal(body.input.audio_url, 'https://app.example/audio.wav');
    return Response.json({ output: { task_id: '123' } });
  });
  assert.deepEqual(JSON.parse(await relay.chat([{ role: 'user', content: 'sample' }])), { lines: ['a', 'b', 'c'] });
  assert.deepEqual(await relay.image('sample'), fixture);
  assert.deepEqual(await relay.image('sample edit', fixture.toString('base64')), fixture);
  const folder = await mkdtemp(join(tmpdir(), 'stellar-relay-test-'));
  try {
    const target = join(folder, 'voice.wav');
    await relay.speech('sample', target, { id: 'natural', cloudRate: 0 }, 'yue');
    assert.deepEqual(await readFile(target), wav);
    await rm(target);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  const id = await relay.submitAvatar('https://app.example/person.jpg', 'https://app.example/audio.wav');
  assert.equal(id, '123');
  const status = await relay.avatarTask(id);
  assert.deepEqual(await relay.media(status.results.video_url, 32), fixture);
  await assert.rejects(relay.media('https://other.example/item', 32), /未配置的媒体域名/);
  assert.equal(seen.length, 8);
});

test('relay requires HTTPS and reports HTTP failures without echoing provider response bodies', async () => {
  assert.throws(() => createRelay({ ...env, AI_RELAY_BASE_URL: 'http://relay.example' }), /HTTPS/);
  const relay = createRelay(env, () => new Response('secret-details', { status: 401 }));
  await assert.rejects(relay.chat([]), { message: 'AI 中转站返回 HTTP 401。' });
});

test('APIMart creative polling retries reads only and rejects untrusted image results', async () => {
  const settings = { APIMART_CREATIVE_ENABLED: '1', APIMART_API_KEY: 'test-credential' };
  assert.equal(createApimartCreative({}), null);
  assert.throws(() => createApimartCreative({ APIMART_CREATIVE_ENABLED: '1' }), /APIMART_API_KEY/);
  let reads = 0;
  const service = createApimartCreative(settings, async (url, options) => {
    assert.equal(url, 'https://api.apimart.ai/v1/tasks/known_task');
    assert.equal(options.method, 'GET');
    if (++reads === 1) return new Response('', { status: 503 });
    if (reads === 2) return Response.json({ code: 200, data: { status: 'processing' } });
    return Response.json({ code: 200, data: { status: 'completed', result: { images: [{ url: ['https://unknown.example/result.jpeg'] }] } } });
  }, async () => {});
  await assert.rejects(service.waitImage('known_task'), /域名/);
  assert.equal(reads, 3);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApimartFetch } = require('../server/apimart-telemetry');
const { createApimart } = require('../server/apimart');
const { createApimartCreative } = require('../server/relay');

test('APIMart counts each failed HTTP or network attempt across generation, polling and media without reporting request data', async () => {
  const env = { APIMART_API_KEY: 'fixture-key', APIMART_VIDEO_ENABLED: '1', APIMART_CREATIVE_ENABLED: '1' };
  const videoUrl = 'https://upload.apimart.ai/out.mp4';
  const imageUrl = 'https://getapib.org/out.jpg?key=fixture';
  const disconnected = new TypeError('simulated connection failure');
  const finishedImage = () => Response.json({ data: { status: 'completed', result: { images: [{ url: [imageUrl] }] } } });
  const steps = [
    new Response(null, { status: 402 }), new Response(null, { status: 503 }),
    Response.json({ data: { status: 'completed', result: { videos: [{ url: videoUrl }] } } }),
    disconnected, Response.json({ code: 403 }), finishedImage(), new Response(null, { status: 502 }),
    finishedImage(), new Response('image-bytes'),
  ];
  const events = [];
  const observed = createApimartFetch(async () => {
    assert.ok(steps.length);
    const reply = steps.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  }, (...data) => events.push(data));
  const video = createApimart(env, { fetch: observed, pause: async () => {} });
  const creative = createApimartCreative(env, observed, async () => {});
  await assert.rejects(video.submit([videoUrl, imageUrl], 'fixture prompt'), /额度不足/);
  assert.equal(events.length, 1);
  assert.equal(await video.wait('video-example'), videoUrl);
  assert.equal(events.length, 2);
  await assert.rejects(creative.chat([]), error => error === disconnected);
  assert.equal(events.length, 3);
  await assert.rejects(creative.submitImage('product', 'fixture prompt'), error => error.status === 403);
  assert.equal(events.length, 3);
  assert.equal((await creative.waitImage('image-example')).toString(), 'image-bytes');
  assert.deepEqual(events, [[], [], [], []]);
  assert.equal(steps.length, 0);
});

test('a metrics failure does not replace the original response, error or retry behavior', async t => {
  const logged = t.mock.method(console, 'error', () => {});
  const rejected = new Error('transport disconnected');
  const unavailable = new Response(null, { status: 429 });
  const steps = [unavailable, rejected];
  const observed = createApimartFetch(async () => {
    const item = steps.shift();
    if (item instanceof Error) throw item;
    return item;
  }, () => { throw new Error('test metrics unavailable'); });
  assert.equal(await observed('https://example.invalid'), unavailable);
  await assert.rejects(observed('https://example.invalid'), error => error === rejected);
  assert.equal(logged.mock.callCount(), 2);
});

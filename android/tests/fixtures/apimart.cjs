const fs = require('node:fs');
const assert = require('node:assert/strict');
const api = 'https://api.apimart.ai/v1';
const cdn = 'https://upload.apimart.ai/f/';
let images = 0;
globalThis.fetch = async (url, options) => {
  const address = String(url);
  assert.equal(options.redirect, 'error');
  if (address.startsWith(api)) assert.equal(options.headers.Authorization, 'Bearer ' + process.env.APIMART_API_KEY);
  fs.appendFileSync(process.env.STELLAR_MOCK_CALLS, address + '\n');
  if (address === api + '/images/generations') {
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'gpt-image-2.6-flare');
    assert.equal(body.size, '3:4');
    assert.equal(body.image_urls, undefined);
    return Response.json({ data: [{ task_id: 'mock-generated-avatar' }] });
  }
  if (address === api + '/tasks/mock-generated-avatar') {
    return Response.json({ data: { status: 'completed', result: { images: [{ url: [cdn + 'avatar.jpg'] }] } } });
  }
  if (address === cdn + 'avatar.jpg') {
    assert.equal(options.headers?.Authorization, undefined);
    return new Response(fs.readFileSync('miniprogram/assets/host-cafe.jpg'), { headers: { 'Content-Type': 'image/jpeg' } });
  }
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
    assert.deepEqual(body.image_with_roles.map(r => r.url), [1,2,3].map(i => cdn + 'image/ref-' + i + '.jpg'));
    return Response.json({ data: [{ task_id: 'task-mock-one' }] });
  }
  if (address === api + '/tasks/task-mock-one') return Response.json({ data: { status: 'completed', result: { videos: [{ url: [cdn + 'video/test.mp4'] }] } } });
  assert.equal(address, cdn + 'video/test.mp4');
  assert.equal(options.headers?.Authorization, undefined);
  return new Response(fs.readFileSync(process.env.STELLAR_MOCK_VIDEO), { headers: { 'Content-Type': 'video/mp4' } });
};

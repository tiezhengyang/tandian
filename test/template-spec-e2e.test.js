const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { findTemplate } = require('../server/templates');
const { generationPlan } = require('../server/template-generation');
const { storyboardText } = require('../server/creative-text');

test('viral-food-15s provides a 4-beat productionSpec and storyboard visualCue + shotDirections pass losslessly into Magi-2', async t => {
  const viral = findTemplate('viral-food-15s');
  assert.equal(viral.duration, 15);
  assert.equal(viral.productionSpec.shots.length, 4);
  const plan = generationPlan(viral, 15, '9:16', true);
  assert.deepEqual(plan.shots.map(s => [s.start, s.end, s.beatLabel]), [
    [0, 3, '黄金3秒钩子'],
    [3, 7.5, '爆品高光特写'],
    [7.5, 12, '堂食空间沉浸'],
    [12, 15, '招牌回扣收尾'],
  ]);

  const sb = storyboardText('突出现烤牛肉汁水', ['开场句', '门店句', '产品句'], viral.order, {
    template: viral,
    visualCue: '暖金炭火逆光勾勒牛肉焦点，手势自然',
    shotDirections: ['出镜人微笑报出松林小馆', '近景推拍滋滋雪花牛小排', '横移展现暖灯木屋堂食', '微俯拍定格餐盘与门面氛围'],
    avatarMode: 'custom',
  });
  assert.match(sb, /导演画面提示：暖金炭火逆光/);
  assert.match(sb, /执行画面：出镜人微笑报出松林小馆/);

  const dir = await mkdtemp(join(tmpdir(), 'stellar-e2e-spec-'));
  Object.assign(process.env, { APP_MODE: 'android', DATA_DIR: dir, PUBLIC_BASE_URL: 'https://spec.invalid',
    SESSION_SECRET: 'a-local-session-secret-only-for-spec-tests', ANDROID_ACCESS_CODE: 'local-spec-access-code',
    APIMART_VIDEO_ENABLED: '1', APIMART_CREATIVE_ENABLED: '1', APIMART_API_KEY: 'test-only', APIMART_VIDEO_SECONDS: '15',
    ALIPAY_ENABLED: '0', VIDEO_JOB_CONCURRENCY: '1', LIVE_USER_RENDER_LIMIT: '20' });
  const ff = (args) => execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args]);
  const jpg = ff(['-f', 'lavfi', '-i', 'color=c=orange:s=64x64', '-frames:v', '1', '-c:v', 'mjpeg', '-f', 'image2pipe', '-']);
  const clip = join(dir, 'result.mp4');
  ff(['-f', 'lavfi', '-i', 'color=c=teal:s=128x224:r=30', '-f', 'lavfi', '-i', 'sine=frequency=400', '-t', '15', '-c:v', 'libx264', '-threads', '1', '-c:a', 'aac', clip]);
  const movie = await readFile(clip);
  const seenPrompts = [];
  const client = global.fetch;
  t.mock.method(global, 'fetch', async (url, options = {}) => {
    const u = new URL(url);
    if (u.hostname === 'upload.apimart.ai') return new Response(movie, { headers: { 'content-type': 'video/mp4' } });
    if (u.pathname === '/v1/chat/completions') {
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        lines: ['来松林小馆看这道招牌牛小排。', '木屋暖光坐感舒适好拍照。', '果木现烤雪花牛肉奶香四溢。'],
        visualCue: '暖焦糖炭火光照，突出牛排油脂光泽',
        shotDirections: ['门口暖光达人微笑开场', '微距推进雪花牛肉表面滋滋油光', '横移带过木屋吧台与坐席', '微俯拍整盘牛小排定格收尾'],
      }) } }] });
    }
    if (u.pathname === '/v1/uploads/images') return Response.json({ retention_days: 3, url: 'https://upload.apimart.ai/ref.jpg' });
    if (u.pathname === '/v1/videos/generations') {
      seenPrompts.push(JSON.parse(options.body).prompt);
      return Response.json({ data: [{ task_id: 'spec-task-1' }] });
    }
    return Response.json({ data: { status: 'completed', result: { videos: [{ url: ['https://upload.apimart.ai/output.mp4'] }] } } });
  });
  const { app } = require('../server/index');
  const { db } = require('../server/db');
  const media = require('../server/render');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(done => server.close(done)); await media.drain(); db.close(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const local = 'http://127.0.0.1:' + server.address().port;
  const session = await (await client(local + '/api/session', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ androidCode: process.env.ANDROID_ACCESS_CODE, installation: randomUUID() }) })).json();
  const headers = { Authorization: 'Bearer ' + session.token };

  const draftRes = await client(local + '/api/android/storyboard', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ templateId: 'viral-food-15s', shop: '松林小馆', dish: '雪花牛小排', detail: '果木现烤奶香浓郁', idea: '突出炭火与牛肉' }),
  });
  assert.equal(draftRes.status, 200);
  const drafted = await draftRes.json();
  assert.equal(drafted.visualCue, '暖焦糖炭火光照，突出牛排油脂光泽');
  assert.equal(drafted.shotDirections.length, 4);

  const form = new FormData();
  form.set('manifest', JSON.stringify({
    templateId: 'viral-food-15s', shop: '松林小馆', dish: '雪花牛小排', detail: '果木现烤奶香浓郁',
    environmentCount: 1, productCount: 1, cloudMediaConsent: true, portraitConsent: true, aspectRatio: '9:16',
    templateCopy: drafted.templateCopy, visualCue: drafted.visualCue, shotDirections: drafted.shotDirections,
    storyboard: drafted.storyboard,
  }));
  for (let i = 0; i < 3; i++) form.append('image', new Blob([jpg], { type: 'image/jpeg' }), 'img.jpg');
  const badForm = new FormData();
  badForm.set('manifest', JSON.stringify({
    templateId: 'viral-food-15s', shop: '松林小馆', dish: '雪花牛小排', environmentCount: 1, productCount: 1,
    cloudMediaConsent: true, portraitConsent: true, visualCue: 'x'.repeat(201),
  }));
  for (let i = 0; i < 3; i++) badForm.append('image', new Blob([jpg], { type: 'image/jpeg' }), 'img.jpg');
  assert.equal((await client(local + '/api/android/reels', { method: 'POST', headers: { ...headers, 'Idempotency-Key': randomUUID() }, body: badForm })).status, 400);

  const postRes = await client(local + '/api/android/reels', { method: 'POST', headers: { ...headers, 'Idempotency-Key': randomUUID() }, body: form });
  assert.equal(postRes.status, 202);
  const created = await postRes.json();
  for (let i = 0; i < 120; i++) {
    const job = await (await client(local + '/api/jobs/' + created.id, { headers })).json();
    if (job.state === 'READY') break;
    assert.notEqual(job.state, 'FAILED', job.error);
    await delay(100);
  }
  assert.equal(seenPrompts.length, 1);
  assert.match(seenPrompts[0], /暖焦糖炭火光照，突出牛排油脂光泽/);
  assert.match(seenPrompts[0], /Merchant adaptation: 微距推进雪花牛肉表面滋滋油光/);
  assert.match(seenPrompts[0], /Merchant adaptation: 微俯拍整盘牛小排定格收尾/);
});

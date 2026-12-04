const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { listTemplates, findTemplate } = require('../server/templates');
const { generationPlan } = require('../server/template-generation');
const { defaultPresenterCopy } = require('../server/creative-text');
const { reelPrompt } = require('../server/apimart');

test('every catalog template passes its own style, shot order, chosen references and merchant facts into Magi-2', () => {
  const facts = { shop: '青石饰品', dish: '银色项链', detail: '圆形吊坠' };
  for (const { id } of listTemplates('https://catalog.invalid')) {
    const template = findTemplate(id);
    for (const hasPresenter of [true, false]) {
      if (template.presenterRemix && !hasPresenter) continue;
      const plan = generationPlan(template, 8, '9:16', hasPresenter);
      const prompt = reelPrompt({ templateGeneration: plan, facts, templateCopy: '看一看这条项链。', noAvatar: !hasPresenter });
      assert.ok(prompt.includes(template.prompt), id);
      assert.ok(prompt.includes(facts.shop) && prompt.includes(facts.dish) && prompt.includes(facts.detail));
      assert.ok(prompt.includes('看一看这条项链。'));
      assert.deepEqual(plan.order, template.order);
      assert.equal(plan.shots[0].start, 0);
      assert.equal(plan.shots.at(-1).end, plan.duration);
      assert.ok(plan.shots.every((s, i) => s.end > s.start && (!i || s.start === plan.shots[i - 1].end)));
      if (hasPresenter) assert.ok(plan.shots.some(s => s.role === 'presenter' || s.withPresenter), id);
      else assert.ok(!prompt.includes('@Image3'));
      if (template.aiRemix && hasPresenter) assert.match(prompt, /Show the chosen presenter @Image1 speaking on camera in @Image2/);
      assert.doesNotMatch(prompt, /赵刚|金蜓湾|茶饼/);
    }
  }
});

test('unwritten narration speaks the merchant and product without reading filming instructions', () => {
  const facts = { shop: '青石饰品', dish: '银色项链', detail: '禁止屏幕字幕，镜头慢慢推近' };
  for (const language of ['zh', 'en']) {
    const copy = defaultPresenterCopy(facts, language);
    assert.ok(copy.includes(facts.shop) && copy.includes(facts.dish));
    assert.doesNotMatch(copy, /字幕|推近/);
  }
});

test('Android template jobs bind the selected photos, generate missing copy once, retain approved copy and recover without another purchase', { timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-generation-template-'));
  Object.assign(process.env, { APP_MODE: 'android', DATA_DIR: dir, PUBLIC_BASE_URL: 'https://template.invalid',
    SESSION_SECRET: 'a-local-session-secret-only-for-template-tests', ANDROID_ACCESS_CODE: 'local-template-access-code',
    APIMART_VIDEO_ENABLED: '1', APIMART_CREATIVE_ENABLED: '1', APIMART_API_KEY: 'test-only', APIMART_VIDEO_SECONDS: '8',
    ALIPAY_ENABLED: '0', VIDEO_JOB_CONCURRENCY: '1', LIVE_USER_RENDER_LIMIT: '20' });
  const ff = (args, input) => execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-nostdin', ...args], { input });
  const images = [];
  for (const color of ['red', 'lime', 'blue']) images.push(ff(['-f', 'lavfi', '-i', `color=c=${color}:s=64x64`, '-frames:v', '1', '-c:v', 'mjpeg', '-f', 'image2pipe', '-']));
  const clip = join(dir, 'result.mp4');
  ff(['-f', 'lavfi', '-i', 'color=c=teal:s=128x224:r=30', '-f', 'lavfi', '-i', 'sine=frequency=400', '-t', '15', '-c:v', 'libx264', '-threads', '1', '-c:a', 'aac', clip]);
  const movie = await readFile(clip);
  const calls = { text: [], video: [], colors: [] };
  const client = global.fetch;
  t.mock.method(global, 'fetch', async (url, options = {}) => {
    const u = new URL(url);
    if (u.hostname === 'upload.apimart.ai') return new Response(movie, { headers: { 'content-type': 'video/mp4' } });
    assert.equal(u.hostname, 'api.apimart.ai');
    if (u.pathname === '/v1/chat/completions') {
      calls.text.push(JSON.parse(options.body));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ lines: ['一起逛青石饰品。', '先看店内。', '再看这条银色项链。'] }) } }] });
    }
    if (u.pathname === '/v1/uploads/images') {
      const jpg = Buffer.from(await options.body.get('file').arrayBuffer());
      const rgb = ff(['-i', 'pipe:0', '-vf', 'crop=16:16,scale=1:1', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], jpg);
      calls.colors.push([...rgb]);
      return Response.json({ retention_days: 3, url: `https://upload.apimart.ai/ref-${calls.colors.length}.jpg` });
    }
    if (u.pathname === '/v1/videos/generations') {
      calls.video.push(JSON.parse(options.body));
      return Response.json({ data: [{ task_id: 'task-' + calls.video.length }] });
    }
    assert.match(u.pathname, /^\/v1\/tasks\/task-\d+$/);
    return Response.json({ data: { status: 'completed', result: { videos: [{ url: ['https://upload.apimart.ai/output.mp4'] }] } } });
  });
  const { app } = require('../server/index');
  const { db } = require('../server/db');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(done => server.close(done)); db.close(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const local = 'http://127.0.0.1:' + server.address().port;
  const session = await client(local + '/api/session', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ androidCode: process.env.ANDROID_ACCESS_CODE, installation: randomUUID() }) });
  const headers = { Authorization: 'Bearer ' + (await session.json()).token };
  async function submit(manifest, photos, key = randomUUID()) {
    const form = new FormData(); form.set('manifest', JSON.stringify(manifest));
    for (const bytes of photos) form.append('image', new Blob([bytes], { type: 'image/jpeg' }), 'merchant.jpg');
    return client(local + '/api/android/reels', { method: 'POST', headers: { ...headers, 'Idempotency-Key': key }, body: form });
  }
  async function ready(id) {
    for (let i = 0; i < 200; i++) {
      const job = await (await client(local + '/api/jobs/' + id, { headers })).json();
      if (job.state === 'READY') return job;
      assert.notEqual(job.state, 'FAILED', job.error);
      await delay(100);
    }
    assert.fail('render did not finish');
  }
  const facts = { shop: '青石饰品', dish: '银色项链', detail: '禁止屏幕字幕；镜头慢慢推近；'.padEnd(120, '慢'), address: '河滨路二号', intro: '墙上有木格展示架',
    environmentCount: 1, productCount: 1, cloudMediaConsent: true };
  assert.equal(facts.detail.length, 120);
  const presenter = { ...facts, templateId: 'food-host-guide-v1', portraitConsent: true, storyboard: '旧稿：赵刚介绍茶饼', presenterCopy: '' };
  for (const manifest of [{ ...presenter, portraitConsent: false }, { ...presenter, cloudMediaConsent: false },
    { ...presenter, avatarMode: 'none' }, { ...presenter, aspectRatio: '16:9' }, { ...presenter, generatedAvatarId: randomUUID() },
    { ...presenter, detail: facts.detail + '长' }, { ...presenter, address: '长'.repeat(61) }, { ...presenter, intro: '长'.repeat(81) }]) {
    assert.equal((await submit(manifest, images)).status, 400);
  }
  assert.equal(calls.text.length + calls.video.length, 0);
  const tooLongDraft = await client(local + '/api/android/storyboard', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...presenter, idea: '介绍产品', detail: facts.detail + '长' }) });
  assert.equal(tooLongDraft.status, 400);
  const key = randomUUID();
  const pair = await Promise.all([submit(presenter, images, key), submit(presenter, images, key)]);
  for (const r of pair) assert.equal(r.status, 202, await r.clone().text());
  const [a, b] = await Promise.all(pair.map(r => r.json())); assert.equal(a.id, b.id);
  const job = await ready(a.id);
  assert.equal(job.generationKind, 'presenter-magi2');
  assert.equal(job.templateCopy, '一起逛青石饰品。先看店内。再看这条银色项链。');
  assert.equal((await submit(presenter, images, key)).status, 202);
  assert.equal((await submit({ ...presenter, shop: '另一家店' }, images, key)).status, 409);
  assert.equal(calls.text.length, 1); assert.equal(calls.video.length, 1);
  const ai = calls.video[0];
  assert.equal(ai.model, 'magi-2'); assert.equal(ai.duration, 15); assert.equal(ai.generate_audio, true);
  assert.ok(ai.prompt.includes(job.templateCopy)); assert.doesNotMatch(ai.prompt, /旧稿|赵刚|茶饼/);
  for (const value of [facts.detail, facts.address, facts.intro]) {
    assert.ok(ai.prompt.includes(value)); assert.ok(JSON.stringify(calls.text[0]).includes(value));
  }
  assert.match(ai.prompt, /0–8s:[\s\S]*8–11s:[\s\S]*11–15s:/);
  assert.deepEqual(calls.colors.map(rgb => rgb.indexOf(Math.max(...rgb))), [2, 0, 1]);
  assert.ok(JSON.stringify(calls.text[0]).includes(findTemplate(presenter.templateId).prompt));
  assert.match(calls.text[0].messages[0].content, /制作要求只用于安排画面，不要读出/);
  const signed = new URL(job.videoUrl);
  const output = await client(local + signed.pathname + signed.search);
  assert.equal(output.status, 200);
  assert.equal(Buffer.from(await output.arrayBuffer()).toString('ascii', 4, 8), 'ftyp');
  // Simulate a restart after upstream acceptance, before the final local READY transition.
  db.prepare("UPDATE jobs SET state='AVATAR' WHERE id=?").run(a.id);
  const media = require('../server/render'); media.resume(); await media.drain();
  await ready(a.id);
  assert.equal(calls.text.length, 1); assert.equal(calls.video.length, 1);
  const vintage = { ...facts, templateId: 'signature-dish', avatarMode: 'none', storyboard: '开场｜口播「现在看看项链。」\n产品镜头：推进到吊坠。' };
  const manual = await submit(vintage, images.slice(0, 2)); assert.equal(manual.status, 202);
  assert.equal((await ready((await manual.json()).id)).generationKind, 'template-magi2');
  assert.equal(calls.text.length, 1); assert.equal(calls.video.length, 2); assert.equal(calls.video[1].duration, 8);
  assert.ok(calls.video[1].prompt.includes(vintage.storyboard)); assert.ok(calls.video[1].prompt.includes(findTemplate(vintage.templateId).prompt));
  assert.equal(calls.video[1].image_with_roles.length, 2);
  const combined = await submit({ ...vintage, templateCopy: '镜头里是我选择的项链。' }, images.slice(0, 2));
  assert.equal(combined.status, 202);
  await ready((await combined.json()).id);
  assert.match(calls.video[2].prompt, /推进到吊坠/);
  assert.match(calls.video[2].prompt, /镜头里是我选择的项链/);
  assert.doesNotMatch(calls.video[2].prompt, /现在看看项链/);
  assert.equal(calls.text.length, 1);
  const edit = await client(local + '/api/android/storyboard', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...presenter, idea: '重新写一版' }) });
  assert.equal(edit.status, 200, await edit.clone().text());
  assert.equal((await edit.json()).templateCopy, job.templateCopy);
  for (const value of [facts.detail, facts.address, facts.intro]) assert.ok(JSON.stringify(calls.text[1].messages).includes(value));
  assert.equal(calls.text.length, 2); assert.equal(calls.video.length, 3);
});

test('providers offline fallback varies copy by template category, avatarMode and variant, and templatePrompt compiles visualCue & ratio framing', () => {
  const { fallbackTemplateLines } = require('../server/providers');
  const { storyboardText } = require('../server/creative-text');
  const facts = { shop: '炭火小院', dish: '雪花肥牛', detail: '炭火现烤油脂微焦', intro: '老木桌和炭火铜炉' };
  const bbq = findTemplate('bbq-sizzle');
  const slow = findTemplate('cafe-host-story');
  const combo = findTemplate('group-buy-combo');

  const presenterV0 = fallbackTemplateLines(facts, { language: 'zh', productionTemplate: bbq, avatarMode: 'custom', variant: 0 });
  const presenterV1 = fallbackTemplateLines(facts, { language: 'zh', productionTemplate: bbq, avatarMode: 'custom', variant: 1 });
  const noAvatarV0 = fallbackTemplateLines(facts, { language: 'zh', productionTemplate: bbq, avatarMode: 'none', variant: 0 });
  const slowV0 = fallbackTemplateLines(facts, { language: 'zh', productionTemplate: slow, avatarMode: 'none', variant: 0 });
  const comboV0 = fallbackTemplateLines(facts, { language: 'zh', productionTemplate: combo, avatarMode: 'custom', variant: 0 });

  assert.notEqual(presenterV0[0], presenterV1[0]);
  assert.notEqual(presenterV0[0], noAvatarV0[0]);
  assert.notEqual(noAvatarV0[0], slowV0[0]);
  assert.notEqual(presenterV0[0], comboV0[0]);

  const sb = storyboardText('突出炭火与牛肉', presenterV0, bbq.order, {
    template: bbq, visualCue: '特写烤盘滋滋油脂，暖色侧光保留木桌氛围', avatarMode: 'custom',
  });
  assert.match(sb, /导演画面提示：特写烤盘滋滋油脂/);
  assert.match(sb, /开场画面：出镜人/);

  const widePrompt = reelPrompt({
    templateGeneration: generationPlan(combo, 15, '16:9', false),
    facts,
    templateCopy: '一桌满格体验。',
    visualCue: '广角展示整桌套餐与木质桌面',
    shotDirections: ['门前自然光线切入炭火小院', '45度近推满桌肥牛套餐与热气', '平稳拉开交代老木桌聚餐环境'],
    noAvatar: true,
  });
  assert.match(widePrompt, /\[FORMAT & IDENTITY LOCK\]/);
  assert.match(widePrompt, /\[TEMPLATE VISUAL & AUDIO SPEC\]/);
  assert.match(widePrompt, /\[TIME-CODED SHOT EXECUTION\]/);
  assert.match(widePrompt, /\[VOICEOVER TRACK\]/);
  assert.match(widePrompt, /16:9 widescreen horizontal composition/);
  assert.match(widePrompt, /AI-adapted visual direction grounded in this shop and dish: 广角展示整桌套餐与木质桌面/);
  assert.match(widePrompt, /Merchant adaptation: 45度近推满桌肥牛套餐与热气/);
});

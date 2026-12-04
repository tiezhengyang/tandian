// Run from any directory with Node 22+, Python, FFmpeg, playwright-core and Chromium:
// node --test android/tests/check_video_flow.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { mkdtemp, mkdir, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve, sep } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { chromium } = require('playwright-core');

const exec = promisify(execFile);
const root = resolve(__dirname, '../..');
const appOrigin = 'https://appassets.androidplatform.net';
const serviceOrigin = 'https://video-flow.test.invalid';
const deviceCode = 'isolated-browser-video-device-code';

test('Android album inputs create one backend work that plays after reopening the app', { timeout: 120_000 }, async t => {
  const work = await mkdtemp(join(tmpdir(), 'stellar-browser-video-'));
  let browser, backend, exited;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      if (backend && backend.exitCode == null && backend.signalCode == null) {
        backend.kill();
        await exited;
      }
      await rm(work, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  const photos = ['guide-1.jpg', 'guide-2.jpg'].map(name => join(root, 'miniprogram/assets', name));
  const fixture = join(work, 'vendor.mp4');
  const shots = ['0', '1'].map((id) =>
    '[' + id + ':v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[v' + id + ']'
  );
  await Promise.all([
    exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error',
      ...photos.flatMap(photo => ['-loop', '1', '-framerate', '24', '-t', '2', '-i', photo]),
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000',
      '-filter_complex_threads', '1', '-filter_complex', [...shots, '[v0][v1]concat=n=2:v=1:a=0[v]'].join(';'),
      '-map', '[v]', '-map', '2:a', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', fixture]),
    exec(process.env.PYTHON || 'python', ['-c',
      "import sys,pathlib; sys.path.insert(0,'android'); import build; build.prepare_assets(pathlib.Path(sys.argv[1]))", work],
    { cwd: root, env: { ...process.env, LOCALAPPDATA: process.env.LOCALAPPDATA || work, STELLAR_ANDROID_BACKEND_URL: serviceOrigin } }),
  ]);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(done => probe.close(done));
  const loopback = 'http://127.0.0.1:' + port;
  const calls = join(work, 'vendor-calls.txt');
  await writeFile(calls, '');
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:path|systemroot|windir|temp|tmp|home|userprofile|localappdata|ffmpeg|ffprobe)$/i.test(key)));
  backend = spawn(process.execPath, ['--require', join(__dirname, 'fixtures/apimart.cjs'), 'server/index.js'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...system, APP_MODE: 'android', BIND: '127.0.0.1', PORT: String(port), DATA_DIR: join(work, 'runtime'),
      PUBLIC_BASE_URL: serviceOrigin, ANDROID_ACCESS_CODE: deviceCode, SESSION_SECRET: 'isolated-browser-video-session-secret',
      APIMART_VIDEO_ENABLED: '1', APIMART_CREATIVE_ENABLED: '1', APIMART_API_KEY: 'simulated-vendor', APIMART_VIDEO_SECONDS: '4',
      STELLAR_MOCK_VIDEO: fixture, STELLAR_MOCK_CALLS: calls, STELLAR_ASPECT: '9:16' },
  });
  exited = once(backend, 'exit');
  let logs = '';
  for (const stream of [backend.stdout, backend.stderr]) stream.on('data', data => { logs += data; });
  let ready = false;
  for (let i = 0; i < 100 && backend.exitCode == null; i++) {
    if ((await fetch(loopback + '/api/health').catch(() => null))?.ok) { ready = true; break; }
    await delay(100);
  }
  assert.ok(ready, 'Backend did not start: ' + logs);

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const assets = join(work, 'assets/studio');
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === serviceOrigin) {
      const response = await route.fetch({ url: loopback + url.pathname + url.search, maxRedirects: 0 });
      return route.fulfill({ response });
    }
    if (url.origin !== appOrigin) return route.abort();
    const file = resolve(assets, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    assert.ok(file.startsWith(assets + sep));
    return route.fulfill({ path: file });
  });
  await context.addInitScript(origin => {
    window.StellarNative = { setBackend(address) { return address === origin || address === ''; } };
  }, serviceOrigin);
  const page = await context.newPage();
  const errors = [];
  const generations = [];
  let consent = 0;
  page.on('pageerror', err => errors.push(err.message));
  page.on('dialog', async dialog => {
    if (dialog.type() === 'confirm' && dialog.message().includes('APIMart')) {
      consent++;
      return dialog.accept();
    }
    errors.push('Unexpected dialog: ' + dialog.message());
    await dialog.dismiss();
  });
  page.on('request', req => {
    if (req.method() === 'POST' && req.url() === serviceOrigin + '/api/android/reels') generations.push(req);
  });
  page.setDefaultTimeout(10000);
  const click = id => page.locator('#' + id).click();
  await page.goto(appOrigin, { waitUntil: 'domcontentloaded' });
  await click('nav-create');
  await click('quick-login-prompt');
  await page.locator('#auth-service-code').fill(deviceCode);
  await page.locator('#auth-onekey-agree').check();
  await click('auth-service-submit');
  await page.waitForFunction(() => !document.querySelector('#android-auth-dialog').open && window.StellarAndroid.connected());
  assert.equal(await page.evaluate(() => window.StellarAndroid.previewMode), false);
  await page.locator('#quick-shop-name').fill('河岸样片门店');
  await page.locator('#quick-dish-name').fill('招牌甜品');
  for (const [index, kind] of ['env', 'prod'].entries()) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click('quick-' + kind + '-album')]);
    await chooser.setFiles(photos[index]);
    await page.locator('#quick-' + kind + '-strip .shot img').waitFor({ state: 'visible' });
  }
  await click('quick-upload-portrait');
  await page.locator('[data-host-creator-tab="ai"]').click();
  await page.locator('#sheet-host-prompt').fill('成年虚构甜品店讲解员，正面半身，浅色衬衫');
  const portraitJob = page.waitForResponse(r => r.url() === serviceOrigin + '/api/studio/images' && r.request().method() === 'POST');
  await click('sheet-host-generate-btn');
  const portrait = await (await portraitJob).json();
  assert.ok(portrait.id);
  await click('hosts-use-selected');
  await page.getByRole('radio', { name: /我的出镜形象/ }).filter({ visible: true }).waitFor();
  await page.locator('#quick-copy-input').fill('推门进店。今天试试招牌甜品。');
  const accepted = page.waitForResponse(r => r.url() === serviceOrigin + '/api/android/reels' && r.request().method() === 'POST');
  await click('quick-generate');
  const submitted = await accepted;
  assert.equal(submitted.status(), 202, await submitted.text());
  const { id } = await submitted.json();
  assert.match(id, /^[\da-f-]{36}$/i);
  const upload = await new Response(generations[0].postDataBuffer(), {
    headers: { 'Content-Type': generations[0].headers()['content-type'] },
  }).formData();
  assert.equal(JSON.parse(upload.get('manifest')).generatedAvatarId, portrait.id);
  assert.equal(upload.getAll('image').length, 2);
  await page.waitForFunction(() => ['可下载', '生成失败'].includes(document.querySelector('#status').textContent),
    undefined, { timeout: 60000 });
  assert.equal(await page.locator('#status').textContent(), '可下载', await page.locator('#message').textContent() + logs);

  await page.reload({ waitUntil: 'domcontentloaded' });
  const history = page.waitForResponse(r => r.url() === serviceOrigin + '/api/jobs');
  await click('nav-history');
  const works = await (await history).json();
  assert.deepEqual(works.map(job => [job.id, job.state]), [[id, 'READY']]);
  await page.locator('.work-card').filter({ hasText: '河岸样片门店 · 招牌甜品' }).click();
  const player = page.locator('#player');
  await player.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#player').readyState >= 2);
  await player.press('Space');
  await page.waitForFunction(() => {
    const video = document.querySelector('#player');
    const quality = video.getVideoPlaybackQuality();
    return video.currentTime > 2 && video.played.length > 0 && quality.totalVideoFrames - quality.droppedVideoFrames > 1;
  });
  const played = await player.evaluate(v => {
    const quality = v.getVideoPlaybackQuality();
    return { url: v.currentSrc, width: v.videoWidth, height: v.videoHeight,
      duration: v.duration, time: v.currentTime, frames: quality.totalVideoFrames - quality.droppedVideoFrames };
  });
  const media = new URL(played.url);
  assert.equal(media.origin, serviceOrigin);
  assert.equal(media.pathname, '/media/' + id + '/output.mp4');
  assert.ok(media.search);
  assert.deepEqual([played.width, played.height], [1080, 1920]);
  assert.ok(played.duration >= 3.9);
  assert.equal(generations.length, 1);
  assert.equal(consent, 1);
  assert.deepEqual(errors, []);
  const vendorCalls = (await readFile(calls, 'utf8')).split('\n');
  assert.equal(vendorCalls.filter(url => url.endsWith('/images/generations')).length, 1);
  assert.equal(vendorCalls.filter(url => url.endsWith('/videos/generations')).length, 1);
  assert.equal(vendorCalls.filter(url => url.includes('/uploads/images?')).length, 3);
  t.diagnostic(`Signed-in job ${id}: ${played.width}×${played.height}, ${played.duration}s, played ${played.time.toFixed(2)}s, ${played.frames} decoded frames.`);
  if (process.env.STELLAR_BROWSER_EVIDENCE_DIR) {
    const evidenceRoot = resolve(process.env.STELLAR_BROWSER_EVIDENCE_DIR);
    await mkdir(evidenceRoot, { recursive: true });
    const evidence = join(evidenceRoot, id);
    await mkdir(evidence);
    await page.screenshot({ path: join(evidence, 'android-work-playback.png') });
    const file = await fetch(loopback + media.pathname + media.search);
    assert.equal(file.status, 200);
    await writeFile(join(evidence, 'android-work.mp4'), Buffer.from(await file.arrayBuffer()));
  }
});

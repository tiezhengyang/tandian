// Run with node --test android/tests/check_fixed_remix.cjs (requires Chromium, Playwright Core, FFmpeg and OpenSSL).
// STELLAR_MERCHANT_MEDIA_DIR may contain separately licensed shop.jpg, product.jpg and process.mp4.
// STELLAR_FIXED_PHONE_URL optionally tests an already-running loopback dev:phone instance.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const https = require('node:https');
const http = require('node:http');
const { mkdir, mkdtemp, readFile, writeFile, copyFile } = require('node:fs/promises');
const { join, resolve, sep } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { chromium } = require('playwright-core');
const { monitorPlayback, playbackReport } = require('./fixtures/playback.cjs');
const { verifyExampleUpgrade } = require('./fixtures/example-upgrade.cjs');
const exec = promisify(execFile);
const root = resolve(__dirname, '../..');
const ff = (...args) => exec(process.env.FFMPEG || 'ffmpeg', ['-nostdin', '-loglevel', 'error', ...args], {
  encoding: 'buffer', windowsHide: true, maxBuffer: 12 * 1024 * 1024,
});
const source = name => join(root, 'miniprogram/assets/guide-' + name + '.jpg');
const frameBytes = 36 * 64 * 3;
const frames = b => Array.from({length: b.length / frameBytes}, (_, i) => b.subarray(i * frameBytes, (i + 1) * frameBytes));
const distance = (a, b) => {
  let delta = 0;
  for (let i = 0; i < a.length; i++) delta += Math.abs(a[i] - b[i]);
  return delta / a.length;
};
async function decode(file, isInput, maxFrames = 240) {
  const filter = (isInput ? "fps=30,crop=w='min(iw,ih*9/16)':h='min(ih,iw*16/9)'," : '') + 'scale=36:64:flags=area,format=rgb24';
  const { stdout } = await ff('-i', file, '-an', '-vf', filter, '-frames:v', String(maxFrames), '-f', 'rawvideo', 'pipe:1');
  assert.equal(stdout.length % frameBytes, 0);
  return frames(stdout);
}
async function fixture(dir, photoIds) {
  await mkdir(dir);
  const shop = join(dir, 'shop.jpg'), product = join(dir, 'product.jpg'), processClip = join(dir, 'process.mp4');
  await copyFile(source(photoIds[0]), shop);
  await copyFile(source(photoIds[1]), product);
  await ff('-i', source(photoIds[2]), '-vf',
    "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,zoompan=z='1+on/400':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=108:s=360x640:fps=30",
    '-an', '-frames:v', '108', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', processClip);
  return dir;
}
async function compare(file, dir, master) {
  const [out, shop, action, product] = await Promise.all([
    decode(file, false), decode(join(dir, 'shop.jpg'), true), decode(join(dir, 'process.mp4'), true), decode(join(dir, 'product.jpg'), true),
  ]);
  assert.equal(out.length, 240);
  const model = Array.from({length: 240}, (_, i) => i < 72 ? shop[0] : i < 168 ? action[i - 72] : product[0]);
  const residuals = out.map((frame, i) => distance(frame, model[i]));
  const referenceResiduals = out.map((frame, i) => distance(frame, master[i]));
  const maxInputError = Math.max(...residuals);
  assert.ok(maxInputError < 12, 'All 240 frames must match the submitted media: ' + maxInputError);
  assert.ok(referenceResiduals.every((value, i) => value > residuals[i] + 5), 'A frame was closer to the template sample than to the submitted source.');
  assert.ok(distance(out[71], out[72]) > 12 && distance(out[167], out[168]) > 12, 'Both hard cuts must replace the preceding shot.');
  assert.ok(distance(out[72], out[167]) > 1, 'The process shot must retain its original movement.');
  return { frames: 240, cutFrames: [72, 168], maxInputPixelError: +maxInputError.toFixed(2),
    minSamplePixelDistance: +Math.min(...referenceResiduals).toFixed(2) };
}

async function compareRestaurant(file) {
  const plan = require('../../server/templates').findTemplate('restaurant-visit-v1').remix;
  assert.deepEqual(plan.shots.map(shot => shot.endFrame), [105,210,372,450]);
  const out = await decode(file, false, 450);
  assert.equal(out.length, 450);
  const errors = [];
  let first = 0;
  for (const {slot, endFrame:end, motion} of plan.shots) {
    const asset = join(root,'server/template-media','restaurant-visit-example-' + slot + (slot === 'process' ? '.mp4' : '.jpg'));
    let expected;
    if (motion === 'hold') {
      expected = await decode(asset, true);
    } else {
      const count = end - first;
      const startZoom = motion === 'push-in' ? 1 : 1.08;
      const endZoom = motion === 'push-in' ? 1.08 : 1;
      const zoom = startZoom + '+(' + (endZoom - startZoom) + ')*on/' + (count - 1);
      const filter = "crop=w='min(iw,ih*9/16)':h='min(ih,iw*16/9)',scale=720:1280,zoompan=z='" + zoom +
        "':x='iw*(1-1/zoom)/2':y='ih*(1-1/zoom)/2':d=" + count + ':s=360x640:fps=30,scale=36:64:flags=area,format=rgb24';
      const {stdout} = await ff('-i',asset,'-vf',filter,'-frames:v',String(count),'-f','rawvideo','pipe:1');
      expected = frames(stdout);
      assert.ok(distance(out[first], expected[0]) < distance(out[first], expected.at(-1)), 'Wrong zoom start for ' + slot);
      assert.ok(distance(out[end - 1], expected.at(-1)) < distance(out[end - 1], expected[0]), 'Wrong zoom end for ' + slot);
    }
    for (let i = first; i < end; i++) {
      errors.push(distance(out[i], expected[expected.length === 1 ? 0 : i - first]));
    }
    first = end;
  }
  assert.ok(Math.max(...errors) < 15, 'Every output shot must use its selected example media: ' + Math.max(...errors));
  return {frames:450, cutFrames:[105,210,372], maxInputPixelError:+Math.max(...errors).toFixed(2)};
}

test('Android fixed templates accept three or four slots and reopen the rendered works', { timeout: 300_000 }, async t => {
  const runtime = join(root, '.runtime');
  await mkdir(runtime, { recursive: true });
  const work = await mkdtemp(join(runtime, 'fixed-remix-qa-'));
  t.diagnostic('Evidence: ' + work);
  const app = 'https://appassets.androidplatform.net';
  let service;
  const phone = process.env.STELLAR_FIXED_PHONE_URL;
  if (phone) assert.match(phone, /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/);
  const external = [], endpoints = [];
  let backend, stopped, browser, proxy, logs = '', base = phone;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      if (proxy) { proxy.closeAllConnections(); await new Promise(done => proxy.close(done)); }
      if (backend && backend.exitCode === null && !backend.signalCode) { backend.kill(); await stopped; }
    }
  });
  const dirs = [process.env.STELLAR_MERCHANT_MEDIA_DIR || await fixture(join(work, 'sample-merchant'), [1, 2, 3]),
    await fixture(join(work, 'comparison-inputs'), [4, 3, 1])];
  const bundled = join(work, 'assets/studio');
  const audit = join(work, 'server-outbound.txt');
  if (!phone) {
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(done => probe.close(done));
    base = 'http://127.0.0.1:' + port;
    // Let Chromium send file-backed multipart parts on its native network stack.
    // Playwright's route.fetch reconstructs a POST and can omit data from disk-backed file parts.
    const key = join(work, 'localhost.key'), cert = join(work, 'localhost.crt');
    await writeFile(join(work, 'openssl.cnf'), '[req]\ndistinguished_name=dn\n[dn]\ncommonName=localhost\n');
    await exec(process.env.OPENSSL || 'openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
      '-config','openssl.cnf','-subj','/CN=127.0.0.1','-keyout','localhost.key','-out','localhost.crt'], {cwd:work,windowsHide:true});
    proxy = https.createServer({key:await readFile(key),cert:await readFile(cert)}, (req,res) => {
      const upstream = http.request(base + req.url, {method:req.method, headers:req.headers}, reply => {
        res.writeHead(reply.statusCode,reply.headers);
        reply.pipe(res);
      });
      upstream.on('error', err => res.destroy(err));
      req.pipe(upstream);
    });
    proxy.listen(0,'127.0.0.1');
    await once(proxy,'listening');
    service = 'https://127.0.0.1:' + proxy.address().port;
    await exec(process.env.PYTHON || 'python', ['-c',
      "import sys,pathlib;sys.path.insert(0,'android');import build;build.prepare_assets(pathlib.Path(sys.argv[1]))", work],
    { cwd: root, env: { ...process.env, LOCALAPPDATA: process.env.LOCALAPPDATA || work, STELLAR_ANDROID_BACKEND_URL: service } });
    const offline = join(work, 'offline.cjs');
    await writeFile(audit, '');
    await writeFile(offline, "globalThis.fetch=async value=>{const origin=new URL(value.url||value).origin;require('node:fs').appendFileSync(process.env.STELLAR_OUTBOUND_AUDIT,origin+'\\n');throw new Error('Unexpected network request to '+origin)};");
    const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(?:path|systemroot|windir|temp|tmp|home|userprofile|localappdata|ffmpeg|ffprobe)$/i.test(key)));
    backend = spawn(process.execPath, ['--require', offline, 'server/index.js'], { cwd: root, windowsHide: true, stdio: ['ignore','pipe','pipe'],
      env: { ...system, APP_MODE:'android', BIND:'127.0.0.1', PORT:String(port), DATA_DIR:join(work,'data'), PUBLIC_BASE_URL:service,
        ANDROID_ACCESS_CODE:'coffee-test-device', SESSION_SECRET:'isolated-fixed-template-session-secret', STELLAR_OUTBOUND_AUDIT:audit,
        APIMART_VIDEO_ENABLED:'1', APIMART_CREATIVE_ENABLED:'1', APIMART_API_KEY:'isolated-offline-test' } });
    stopped = once(backend, 'exit');
    for (const stream of [backend.stdout, backend.stderr]) stream.on('data', b => { logs += b; });
  }
  for (let i = 0; i < 80; i++) {
    if ((await fetch(base + '/api/health').catch(() => null))?.ok) break;
    if (i === 79 || backend?.exitCode != null) assert.fail('Local service unavailable. ' + logs);
    await delay(150);
  }
  browser = await chromium.launchPersistentContext(join(work, 'browser-profile'), {
    executablePath:process.env.CHROMIUM_EXECUTABLE || undefined, viewport:{width:390,height:844}, serviceWorkers:'block',
    ignoreHTTPSErrors: !phone,
    args: !phone ? ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] : [],
  });
  await browser.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === (phone || service) && url.pathname.startsWith('/api/')) endpoints.push([route.request().method(), url.pathname]);
    if (phone && url.origin === phone) return route.continue();
    if (!phone && url.origin === service) return route.continue();
    if (!phone && url.origin === app) {
      const file = resolve(bundled, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
      assert.ok(file.startsWith(bundled + sep));
      return route.fulfill({ path:file });
    }
    external.push(url.origin);
    return route.abort();
  });
  if (!phone) await browser.addInitScript(origin => { window.StellarNative = {setBackend(value) { return value === '' || value === origin; }}; }, service);
  const page = await browser.newPage(), errors = [], diagnostics = [];
  page.on('console', row => { if (row.type() === 'error') diagnostics.push(row.text()); });
  page.on('requestfailed', req => diagnostics.push(new URL(req.url()).pathname + ' ' + req.failure()?.errorText));
  page.on('pageerror', err => errors.push(err.message));
  const click = id => page.locator('#' + id).click();
  const responseFor = (path, method) => page.waitForResponse(r => r.url() === (phone || service) + '/api/' + path && r.request().method() === method);
  const sample = join(work, 'template.mp4');
  await copyFile(join(root, 'server/template-media/coffee-counter-v1.mp4'), sample);
  const master = await decode(sample, false);
  assert.equal(master.length, 240);
  for (const i of [72, 168]) assert.ok(distance(master[i - 1], master[i]) > 10, 'Template missing cut ' + i);
  await page.goto(phone || app);
  if (!phone) {
    await click('nav-create');
    await click('quick-login-prompt');
    await page.locator('#auth-service-code').fill('coffee-test-device');
    await page.locator('#auth-onekey-agree').check();
    await click('auth-service-submit');
    try { await page.waitForFunction(() => !document.getElementById('android-auth-dialog').open && window.StellarAndroid.connected(), null, {timeout:8000}); }
    catch (error) { throw new Error('Android service login failed. ' + diagnostics.join(' / ') + ' ' + (await page.locator('#android-auth-dialog').innerText()), {cause:error}); }
    await click('nav-templates');
  }
  const results = [];
  const { restaurantTemplate, demoNames } = await page.evaluate(async () => {
    const catalog = await window.StellarAndroid.request('/studio');
    return {
      restaurantTemplate: catalog.templates.find(item => item.id === 'restaurant-visit-v1'),
      demoNames: catalog.templates.filter(item => item.fixedRemix?.exampleMedia).map(item => item.name),
    };
  });
  assert.ok(restaurantTemplate?.fixedRemix?.exampleMedia);
  assert.deepEqual((await page.locator('.template-card h2').allTextContents()).slice(0,demoNames.length),demoNames);
  assert.equal(await page.getByRole('tab',{name:restaurantTemplate.category}).isVisible(), true);
  await page.screenshot({path:join(work,'templates-home.png')});
  const cases = [{ label:'merchant', dir:dirs[0] }, { label:'restaurant', restaurant:true }, { label:'comparison', dir:dirs[1] }];
  for (const [index, {label, dir, restaurant}] of cases.entries()) {
    const templateName = restaurant ? restaurantTemplate.name : '咖啡吧台三镜复刻';
    const templateId = restaurant ? 'restaurant-visit-v1' : 'coffee-counter-v1';
    if (index) await click('nav-templates');
    const playback = {};
    if (restaurant) await monitorPlayback(page, 'template-preview');
    await page.getByRole('button', {name:'播放 · ' + templateName}).click();
    await page.waitForFunction(() => document.getElementById('template-preview').currentTime > 0.15);
    if (restaurant) playback.sample = await playbackReport(page, 'template-preview');
    assert.ok((await page.locator('#template-preview-meta').innerText()).includes(restaurant ? restaurantTemplate.attribution.author : 'Rosatrieu'));
    await click('use-preview');
    await page.locator('#quick-studio').waitFor({ state:'visible' });
    await click('quick-use-footage');
    await page.locator('#fixed-remix').waitFor({ state:'visible' });
    assert.equal(await page.locator('#quick-studio').isVisible(), false);
    assert.deepEqual(await page.locator('#fixed-slots input').evaluateAll(nodes => nodes.map(node => node.id)),
      (restaurant ? ['environment','interior','process','product'] : ['environment','process','product']).map(id => 'fixed-' + id));
    if (restaurant) {
      assert.equal(await page.locator('#fixed-submit').isDisabled(), true);
      const sourceLink = page.locator('#fixed-example-credit a').first();
      assert.equal(await sourceLink.getAttribute('href'), restaurantTemplate.fixedRemix.exampleAttribution.source);
      if (!phone) {
        await sourceLink.click();
        await page.waitForFunction(() => Boolean(document.querySelector('#fixed-example-credit [role="status"]').textContent));
      }
      const mediaLoaded = Promise.all(Object.values(restaurantTemplate.fixedRemix.exampleMedia).map(url =>
        page.waitForResponse(response => new URL(response.url()).pathname === new URL(url, phone || app).pathname && response.ok())));
      await click('fixed-use-examples');
      await mediaLoaded;
      await page.waitForFunction(() => !document.getElementById('fixed-submit').disabled);
      // The example remains editable through the ordinary file picker.
      const interior = page.locator('#fixed-interior');
      const still = interior.locator('xpath=ancestor::div[contains(@class,"fixed-slot")]').locator('img');
      async function replaceInterior(photo) {
        const before = await still.getAttribute('src');
        await interior.setInputFiles(photo);
        await page.waitForFunction(old => !document.getElementById('fixed-submit').disabled &&
          document.getElementById('fixed-interior').closest('.fixed-slot').querySelector('img').src !== old, before);
        return still.evaluate(async image => (await (await fetch(image.src)).blob()).size);
      }
      const customBytes = await replaceInterior(source(2));
      await verifyExampleUpgrade(page, restaurantTemplate, join(root,'server/template-media/restaurant-visit-example-process.mp4'));
      await page.locator('#fixed-remix').waitFor({state:'visible'});
      await page.waitForFunction(() => !document.getElementById('fixed-submit').disabled);
      assert.equal(await still.evaluate(async image => (await (await fetch(image.src)).blob()).size), customBytes);
      const exampleBytes = await replaceInterior(join(root,'server/template-media/restaurant-visit-example-interior.jpg'));
      assert.notEqual(customBytes, exampleBytes);
    } else {
      assert.equal(await page.locator('#fixed-use-examples').isVisible(), false);
    }
    for (const [kind, file] of restaurant ? [] : [['environment','shop.jpg'],['process','process.mp4'],['product','product.jpg']]) {
      await page.waitForFunction(id => !document.getElementById('fixed-' + id).disabled, kind);
      await page.locator('#fixed-' + kind).setInputFiles(join(dir, file));
      await page.waitForFunction(id => !document.getElementById('fixed-' + id).disabled && (
        document.getElementById('fixed-' + id).closest('.fixed-slot').querySelector('img,video')?.getAttribute('src') ||
        document.querySelector('#message:not([hidden]),#render-error:not([hidden])')), kind);
      assert.ok(await page.locator('.fixed-slot').filter({has:page.locator('#fixed-' + kind)}).locator('img,video').getAttribute('src'),
        kind + ': ' + await page.locator('#message,#render-error').allTextContents() + errors.join(','));
    }
    await page.screenshot({path:join(work,label + '-editor.png')});
    const pending = responseFor('template-reels','POST');
    await click('fixed-submit');
    const accepted = await pending;
    assert.equal(accepted.status(), 202, await accepted.text());
    const {id} = await accepted.json();
    const raw = accepted.request();
    const data = await new Response(raw.postDataBuffer(), {headers:{'Content-Type':raw.headers()['content-type']}}).formData();
    const manifest = JSON.parse(data.get('manifest'));
    assert.deepEqual([manifest.templateId, manifest.processClip, manifest.avatarMode], [templateId,true,'none']);
    assert.equal(manifest.interiorCount, restaurant ? 1 : undefined);
    assert.deepEqual(data.getAll('image').map(f => f.name), restaurant
      ? ['environment.jpg','interior.jpg','product.jpg','process.mp4'] : ['environment.jpg','product.jpg','process.mp4']);
    assert.ok(!('generatedAvatarId' in manifest || 'storyboard' in manifest || 'lines' in manifest));
    await page.waitForFunction(() => ['可下载','生成失败'].includes(document.getElementById('status').textContent), null, {timeout:60_000});
    assert.equal(await page.locator('#status').textContent(), '可下载', logs);
    await page.reload();
    const list = responseFor('jobs','GET');
    await click('nav-history');
    const works = await (await list).json();
    assert.ok(works.some(job => job.id === id && job.state === 'READY'));
    if (index) assert.ok(works.some(job => job.id === results[0].id));
    const details = responseFor('jobs/' + id,'GET');
    if (restaurant) await monitorPlayback(page, 'player');
    await page.locator('.work-card').first().click();
    const job = await (await details).json();
    await page.locator('#player').waitFor({state:'visible'});
    await page.waitForFunction(() => document.getElementById('player').readyState >= 2);
    await page.locator('#player').press('Space');
    await page.waitForFunction(() => {const v=document.getElementById('player'); return !v.paused && v.currentTime > 2.7 && v.played.length && v.getVideoPlaybackQuality().totalVideoFrames > 5;});
    const play = await page.locator('#player').evaluate(v => ({width:v.videoWidth,height:v.videoHeight,duration:v.duration,time:v.currentTime}));
    assert.deepEqual([play.width,play.height,play.duration],[1080,1920,restaurant ? 15 : 8]);
    await page.screenshot({path:join(work,label + '-playback.png')});
    if (restaurant) {
      playback.work = await playbackReport(page, 'player');
      for (const report of Object.values(playback)) {
        assert.ok(['loop','ended'].includes(report.done) && report.totalFrames >= 448);
        assert.equal(report.sourceChanges, 0);
        assert.equal(report.events.filter(([name, time]) => name === 'seeking' && time > 0.2).length, 0);
      }
    }
    const media = new URL(job.videoUrl);
    assert.equal(media.origin, phone || service);
    const download = await fetch(base + media.pathname + media.search);
    assert.equal(download.status,200);
    const output = join(work,label + '.mp4');
    await writeFile(output,Buffer.from(await download.arrayBuffer()));
    const measurement = restaurant ? await compareRestaurant(output) : await compare(output,dir,master);
    results.push({id,templateId,label,play,measurement,...(restaurant ? {playback} : {})});
    t.diagnostic(label + ': ' + JSON.stringify(measurement));
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(endpoints.filter(([method,p]) => method === 'POST' && p !== '/api/session'), cases.map(() => ['POST','/api/template-reels']));
  if (!phone) assert.equal(await readFile(audit,'utf8'), '');
  await writeFile(join(work,'receipt.json'),JSON.stringify({mode:phone?'local-phone':'android',supplierCalls:phone?undefined:0,results},null,2));
});

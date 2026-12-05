const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, generateKeyPairSync, sign } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createServer } = require('node:net');
const exec = promisify(execFile);

// Paid checkout must reserve VIDEO_FEN and deliver 15, 30 and 60 second videos.
// 30 seconds is two 15 second provider clips; 60 seconds is three 20 second clips.
const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const merchant = keys(), alipay = keys();
const appId = '2014100900010000', sellerId = '2088000000000000';
const api = 'https://api.apimart.ai/v1';
const cdn = 'https://upload.apimart.ai/f/';
const PRICES = { 15: 990, 30: 1990, 60: 3990 };

const preload = `
const fs = require('node:fs');
const api = ${JSON.stringify(api)};
const cdn = ${JSON.stringify(cdn)};
const clips = { 15: process.env.STELLAR_CLIP_15, 20: process.env.STELLAR_CLIP_20 };
let seq = 0;
globalThis.fetch = async (url, options = {}) => {
  const address = String(url);
  if (address.startsWith(api)) {
    if (address === api + '/uploads/images?retention_days=3') {
      return Response.json({ url: cdn + 'image/ref-mock.jpg', retention_days: 3 });
    }
    if (address === api + '/videos/generations') {
      const body = JSON.parse(options.body);
      const id = 'task-' + body.duration + '-' + (++seq);
      fs.appendFileSync(process.env.STELLAR_MOCK_CALLS, JSON.stringify({ duration: body.duration }) + '\\n');
      return Response.json({ data: [{ task_id: id }] });
    }
    if (address.startsWith(api + '/tasks/')) {
      const id = decodeURIComponent(address.slice((api + '/tasks/').length));
      return Response.json({ data: { status: 'completed', result: { videos: [{ url: [cdn + 'video/' + id + '.mp4'] }] } } });
    }
    throw new Error('unexpected vendor call: ' + address);
  }
  if (address.startsWith(cdn + 'video/')) {
    const id = decodeURIComponent(address.slice((cdn + 'video/').length).replace(/\\.mp4$/, ''));
    const path = clips[Number(id.split('-')[1])];
    if (!path) throw new Error('no clip for ' + id);
    return new Response(fs.readFileSync(path), { headers: { 'Content-Type': 'video/mp4' } });
  }
  throw new Error('unexpected network call: ' + address);
};
`;

const canon = (values, skip) => Object.keys(values).filter(key => !skip.includes(key)).sort().map(key => `${key}=${values[key]}`).join('&');
function signedNotify(orderId, tradeNo, total) {
  const fields = { out_trade_no: orderId, trade_no: tradeNo, app_id: appId, seller_id: sellerId,
    total_amount: total, trade_status: 'TRADE_SUCCESS', sign_type: 'RSA2' };
  fields.sign = sign('RSA-SHA256', Buffer.from(canon(fields, ['sign_type', 'sign'])), alipay.privateKey).toString('base64');
  return new URLSearchParams(fields);
}

test('paid checkout reserves and generates 15, 30 and 60 second videos at the existing prices', { timeout: 300000 }, async t => {
  const dir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'stellar-paid-durations-'));
  let child;
  let exited;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await exited; }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const ffmpeg = process.env.FFMPEG || 'ffmpeg';
  const ffprobe = process.env.FFPROBE || 'ffprobe';
  async function makeClip(seconds) {
    const file = join(dir, `clip-${seconds}.mp4`);
    await exec(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=teal:s=320x180:r=30:d=${seconds}`,
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000', '-t', String(seconds), '-r', '30',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', file]);
    return file;
  }
  const clip15 = await makeClip(15);
  const clip20 = await makeClip(20);
  const calls = join(dir, 'calls.txt');
  await writeFile(join(dir, 'mock.cjs'), preload);
  await writeFile(calls, '');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const access = 'test-only-paid-duration-access';
  const base = 'http://127.0.0.1:' + port;
  const installation = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
  const derived = createHmac('sha256', 'mock-secret-for-paid-duration-test').update('android:' + installation).digest('hex');
  child = spawn(process.execPath, ['--require', join(dir, 'mock.cjs'), 'server/index.js'], {
    env: { ...process.env, APP_MODE: 'android', DATA_DIR: join(dir, 'runtime'), PORT: String(port), BIND: '127.0.0.1',
      PUBLIC_BASE_URL: 'https://stellar-paid-duration.invalid', SESSION_SECRET: 'mock-secret-for-paid-duration-test',
      ANDROID_ACCESS_CODE: access, APIMART_API_KEY: 'mock-key-no-network', APIMART_VIDEO_ENABLED: '1', APIMART_VIDEO_SECONDS: '15',
      ALIPAY_ENABLED: '1', ANDROID_WALLET_BILLING: '1', ALIPAY_APP_ID: appId, ALIPAY_SELLER_ID: sellerId,
      ALIPAY_APP_PRIVATE_KEY: merchant.privateKey, ALIPAY_PUBLIC_KEY: alipay.publicKey,
      ALIPAY_RECHARGE_FEN: '10000', ALIPAY_WALLET_OWNERS: derived,
      LIVE_USER_RENDER_LIMIT: '8', STELLAR_CLIP_15: clip15, STELLAR_CLIP_20: clip20, STELLAR_MOCK_CALLS: calls },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  exited = once(child, 'exit');
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const fetchLocal = (path, options) => fetch(base + path, { ...options, signal: AbortSignal.timeout(20000) });
  let serverReady = false;
  for (let i = 0; i < 60; i++) {
    if ((await fetchLocal('/api/health').catch(() => null))?.ok) { serverReady = true; break; }
    await delay(100);
  }
  assert.equal(serverReady, true, logs);
  const session = await fetchLocal('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ androidCode: access, installation }) });
  assert.equal(session.status, 200, await session.clone().text());
  const { token, walletBilling } = await session.json();
  assert.deepEqual(walletBilling.videoPrices, PRICES);
  assert.equal(walletBilling.videoFen, 990);
  assert.equal(walletBilling.presenterVideoFen, 990);
  const auth = { Authorization: 'Bearer ' + token };
  const wallet = async () => (await fetchLocal('/api/android/alipay/wallet', { headers: auth })).json();
  const photos = await Promise.all(['guide-1.jpg', 'guide-2.jpg'].map(name => readFile(join('miniprogram/assets', name))));
  const submit = (key, manifest) => {
    const form = new FormData();
    form.set('manifest', JSON.stringify(manifest));
    for (const photo of photos) form.append('image', new Blob([photo], { type: 'image/jpeg' }), 'material.jpg');
    return fetchLocal('/api/android/reels', { method: 'POST', headers: { ...auth, 'Idempotency-Key': key }, body: form });
  };
  const manifest = (seconds, quote = PRICES[seconds]) => ({
    shop: '合成测试店', dish: '示例产品', detail: '', environmentCount: 1, productCount: 1,
    preset: 'host-lin', language: 'zh', aspectRatio: '9:16', voice: 'natural', accent: 'standard',
    videoModel: 'standard', storyboard: `开场｜口播「这是${seconds || '默认'}秒探店。」\n产品｜口播「近看这道菜。」`,
    cloudMediaConsent: true, walletQuoteFen: quote, ...(seconds ? { duration: seconds } : {}),
  });
  async function durations() {
    const text = (await readFile(calls, 'utf8')).trim();
    return text ? text.split('\n').map(line => JSON.parse(line).duration) : [];
  }
  async function terminalJob(id) {
    for (let i = 0; i < 240; i++) {
      const job = await (await fetchLocal('/api/jobs/' + id, { headers: auth })).json();
      if (['READY', 'FAILED'].includes(job.state)) return job;
      await delay(250);
    }
    throw new Error('Job did not finish: ' + logs);
  }
  async function videoSeconds(job) {
    const signed = new URL(job.videoUrl);
    const response = await fetchLocal(signed.pathname + signed.search);
    assert.equal(response.status, 200, await response.clone().text());
    const file = join(dir, job.id + '.mp4');
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
    const { stdout } = await exec(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file]);
    return Number(stdout.trim());
  }

  assert.deepEqual(await wallet(), { balanceFen: 0, spentFen: 0, heldFen: 0, pendingOrderId: null });
  for (const seconds of [15, 30, 60]) {
    const poor = await submit('paid-poor-' + seconds, manifest(seconds));
    assert.equal(poor.status, 402, await poor.clone().text());
  }
  assert.equal(await readFile(calls, 'utf8'), '');
  assert.deepEqual(await wallet(), { balanceFen: 0, spentFen: 0, heldFen: 0, pendingOrderId: null });

  const order = await fetchLocal('/api/android/alipay/orders', { method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': '01234567-89ab-4def-bbbb-000000000001' },
    body: JSON.stringify({ amountFen: 10000, termsVersion: 'stellar-recharge-v1' }) });
  assert.equal(order.status, 200, await order.clone().text());
  const { orderId } = await order.json();
  const notify = await fetchLocal('/api/android/alipay/notify', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: signedNotify(orderId, '20261205000000000060', '100.00') });
  assert.equal(await notify.text(), 'success');
  assert.equal((await wallet()).balanceFen, 10000);

  const wrongPrice = await submit('paid-wrong-price', manifest(30, 990));
  assert.equal(wrongPrice.status, 409, await wrongPrice.clone().text());
  const unsupported = await submit('paid-unsupported', manifest(45, 3990));
  assert.equal(unsupported.status, 503, await unsupported.clone().text());
  assert.match((await unsupported.json()).message, /45 秒付费视频暂未开放/);
  const coffee = await submit('paid-coffee-8s', { ...manifest(15), templateId: 'coffee-counter-v1', presenterCopy: '欢迎来看看。' });
  assert.equal(coffee.status, 503, await coffee.clone().text());
  assert.equal((await wallet()).balanceFen, 10000);
  assert.deepEqual(await durations(), []);

  let spent = 0;
  for (const seconds of [15, 30, 60]) {
    const accepted = await submit('paid-generate-' + seconds, manifest(seconds));
    assert.equal(accepted.status, 202, await accepted.clone().text());
    const queued = await accepted.json();
    assert.deepEqual(await wallet(), { balanceFen: 10000 - spent - PRICES[seconds], spentFen: spent, heldFen: PRICES[seconds], pendingOrderId: null });
    const ready = await terminalJob(queued.id);
    assert.equal(ready.state, 'READY', ready.error || logs);
    const length = await videoSeconds(ready);
    assert.ok(Math.abs(length - seconds) <= 0.25, `expected ${seconds}s, got ${length}`);
    spent += PRICES[seconds];
    assert.deepEqual(await wallet(), { balanceFen: 10000 - spent, spentFen: spent, heldFen: 0, pendingOrderId: null });
  }
  assert.deepEqual(await durations(), [15, 15, 15, 20, 20, 20]);

  const presenter = await submit('paid-presenter-stays-15', {
    ...manifest(15), duration: 60, templateId: 'food-host-guide-v1', presenterCopy: '欢迎来本店看看。', walletQuoteFen: 990,
  });
  assert.equal(presenter.status, 202, await presenter.clone().text());
  assert.equal((await wallet()).heldFen, 990);
  const presenterJob = await terminalJob((await presenter.json()).id);
  assert.equal(presenterJob.state, 'READY', presenterJob.error || logs);
  const presenterLength = await videoSeconds(presenterJob);
  assert.ok(Math.abs(presenterLength - 15) <= 0.25, `presenter stayed ${presenterLength}s`);
  assert.deepEqual(await durations(), [15, 15, 15, 20, 20, 20, 15]);
  assert.deepEqual(await wallet(), { balanceFen: 10000 - spent - 990, spentFen: spent + 990, heldFen: 0, pendingOrderId: null });
});

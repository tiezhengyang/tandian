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

// Full wallet lifecycle on the real server with mock data:
// order + signed notify credit the balance (Alipay gateway is replaced by local test keys),
// APIMart is replaced by an in-process fetch mock (no network, no paid call),
// then: reserve on submit, bill on READY, release on FAILED, wallet refresh after each step.
// The vendor outage is armed by writing STELLAR_MOCK_FAIL (the server process polls it per call).
const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const merchant = keys(), alipay = keys();
const appId = '2014100900010000', sellerId = '2088000000000000';
const api = 'https://api.apimart.ai/v1';
const cdn = 'https://upload.apimart.ai/f/';

const preload = `
const fs = require('node:fs');
const api = ${JSON.stringify(api)};
const cdn = ${JSON.stringify(cdn)};
let failSubmit = false;
const vendorDown = () => failSubmit || (process.env.STELLAR_MOCK_FAIL && fs.existsSync(process.env.STELLAR_MOCK_FAIL));
globalThis.fetch = async (url, options) => {
  const address = String(url);
  fs.appendFileSync(process.env.STELLAR_MOCK_CALLS, address + '\\n');
  if (address.startsWith(api)) {
    if (address === api + '/uploads/images?retention_days=3') {
      return Response.json({ url: cdn + 'image/ref-mock.jpg', retention_days: 3 });
    }
    if (address === api + '/videos/generations') {
      if (vendorDown()) return new Response('mock vendor outage', { status: 500 });
      return Response.json({ data: [{ task_id: 'task-wallet-mock' }] });
    }
    if (address === api + '/tasks/task-wallet-mock') {
      return Response.json({ data: { status: 'completed', result: { videos: [{ url: [cdn + 'video/wallet.mp4'] }] } } });
    }
    throw new Error('unexpected vendor call: ' + address);
  }
  if (address === cdn + 'video/wallet.mp4') {
    const override = process.env.STELLAR_MOCK_OUTPUT;
    const path = fs.existsSync(override) ? fs.readFileSync(override, 'utf8') : process.env.STELLAR_MOCK_VIDEO;
    return new Response(fs.readFileSync(path), { headers: { 'Content-Type': 'video/mp4' } });
  }
  throw new Error('unexpected network call: ' + address);
};
globalThis.__setFailSubmit = value => { failSubmit = value; };
`;

const canon = (values, skip) => Object.keys(values).filter(k => !skip.includes(k)).sort().map(k => `${k}=${values[k]}`).join('&');
function signedNotify(orderId, tradeNo, total) {
  const fields = { out_trade_no: orderId, trade_no: tradeNo, app_id: appId, seller_id: sellerId,
    total_amount: total, trade_status: 'TRADE_SUCCESS', sign_type: 'RSA2' };
  fields.sign = sign('RSA-SHA256', Buffer.from(canon(fields, ['sign_type', 'sign'])), alipay.privateKey).toString('base64');
  return new URLSearchParams(fields);
}

for (const presenter of [false, true]) test(`wallet reserves, bills READY and releases FAILED for ${presenter ? 'a fixed 15s presenter template with an 8s default' : 'standard video'}`, { timeout: 300000 }, async t => {
  const dir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'stellar-wallet-flow-'));
  let child;
  let exited;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await exited; }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  // The mock vendor video must satisfy the paid 15s output check (±0.25s).
  const clip = join(dir, 'mock-video.mp4');
  await exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=360x640:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000', '-t', '15', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', clip]);
  const script = join(dir, 'mock.cjs');
  const calls = join(dir, 'calls.txt');
  await writeFile(script, preload);
  await writeFile(calls, '');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));
  const access = 'test-only-wallet-access';
  const base = 'http://127.0.0.1:' + port;
  const installation = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  // The server refuses to boot without an explicit owner allowlist, so enroll the
  // installation-derived owner up front; non-enrolled behavior is covered by alipay.test.js.
  const derived = createHmac('sha256', 'mock-secret-for-wallet-flow-test-only').update('android:' + installation).digest('hex');
  assert.match(derived, /^[a-f0-9]{64}$/);
  const failFile = join(dir, 'vendor-fail');
  const mockOutput = join(dir, 'vendor-output');
  child = spawn(process.execPath, ['--require', script, 'server/index.js'], {
    env: { ...process.env, APP_MODE: 'android', DATA_DIR: join(dir, 'runtime'), PORT: String(port), BIND: '127.0.0.1',
      PUBLIC_BASE_URL: 'https://stellar-wallet-test.invalid', SESSION_SECRET: 'mock-secret-for-wallet-flow-test-only',
      ANDROID_ACCESS_CODE: access, APIMART_API_KEY: 'mock-key-no-network', APIMART_VIDEO_ENABLED: '1', APIMART_VIDEO_SECONDS: presenter ? '8' : '15',
      ALIPAY_ENABLED: '1', ANDROID_WALLET_BILLING: '1', ALIPAY_APP_ID: appId, ALIPAY_SELLER_ID: sellerId,
      ALIPAY_APP_PRIVATE_KEY: merchant.privateKey, ALIPAY_PUBLIC_KEY: alipay.publicKey,
      ALIPAY_RECHARGE_FEN: '1000', ALIPAY_WALLET_OWNERS: derived,
      LIVE_USER_RENDER_LIMIT: '4', STELLAR_MOCK_VIDEO: clip, STELLAR_MOCK_CALLS: calls, STELLAR_MOCK_FAIL: failFile,
      STELLAR_MOCK_OUTPUT: mockOutput },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  exited = once(child, 'exit');
  let logs = '';
  child.stdout.on('data', x => { logs += x; });
  child.stderr.on('data', x => { logs += x; });
  const fetchLocal = (path, options) => fetch(base + path, { ...options, signal: AbortSignal.timeout(15000) });
  let serverReady = false;
  for (let i = 0; i < 60; i++) {
    if ((await fetchLocal('/api/health').catch(() => null))?.ok) { serverReady = true; break; }
    await delay(100);
  }
  assert.equal(serverReady, true, logs);
  const session = await fetchLocal('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ androidCode: access, installation }) });
  assert.equal(session.status, 200, await session.clone().text());
  const { token, walletBilling, alipayRecharge } = await session.json();
  assert.deepEqual(walletBilling, { imageFen: 100, videoFen: presenter ? null : 990, videoPrices: { 15: 990, 30: 1990, 60: 3990 }, presenterVideoFen: 990 });
  assert.equal(alipayRecharge.enabled, true);
  assert.equal(alipayRecharge.amountFen, 1000);
  const reauthorized = { Authorization: 'Bearer ' + token };
  const wallet = async () => (await fetchLocal('/api/android/alipay/wallet', { headers: reauthorized })).json();
  async function terminalJob(id) {
    for (let i = 0; i < 240; i++) {
      const job = await (await fetchLocal('/api/jobs/' + id, { headers: reauthorized })).json();
      if (['READY', 'FAILED'].includes(job.state)) return job;
      await delay(250);
    }
    throw new Error('Job did not finish: ' + logs);
  }
  assert.deepEqual(await wallet(), { balanceFen: 0, spentFen: 0, heldFen: 0, pendingOrderId: null });

  // 1) Insufficient balance: submit before any credit -> 402, no job, no vendor call.
  const screenshot = join(dir, 'material.jpg');
  await exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=384x640',
    '-f', 'lavfi', '-i', 'testsrc2=s=320x384', '-filter_complex_threads', '1', '-filter_complex',
    '[0:v][1:v]overlay=32:96,drawbox=x=24:y=18:w=42:h=9:color=black:t=fill,drawbox=x=330:y=18:w=27:h=9:color=black:t=fill,drawbox=x=145:y=612:w=94:h=5:color=black:t=fill',
    '-frames:v', '1', '-threads', '1', '-q:v', '2', screenshot]);
  const photos = await Promise.all([screenshot, join('miniprogram/assets', 'guide-2.jpg')].map(path => readFile(path)));
  const submit = (key, manifest) => {
    const form = new FormData();
    form.set('manifest', JSON.stringify(manifest));
    for (const photo of photos) form.append('image', new Blob([photo], { type: 'image/jpeg' }), 'material.jpg');
    return fetchLocal('/api/android/reels', { method: 'POST', headers: { ...reauthorized, 'Idempotency-Key': key }, body: form });
  };
  const manifest = { shop: '合成测试店', dish: '示例产品', detail: '', environmentCount: 1, productCount: 1,
    preset: 'host-lin', language: 'zh', aspectRatio: '9:16', voice: 'natural', accent: 'standard',
    videoModel: 'standard', storyboard: '开场｜口播「看看这家店。」\n产品｜口播「近一点看这道菜。」',
    cloudMediaConsent: true, walletQuoteFen: 990, ...(presenter ? { templateId: 'food-host-guide-v1', presenterCopy: '欢迎来本店看看。' } : {}) };
  if (presenter) {
    assert.equal((await submit('wallet-coffee-unsupported', { ...manifest, templateId: 'coffee-counter-v1' })).status, 503);
    assert.equal((await submit('wallet-presenter-bad-price', { ...manifest, walletQuoteFen: 0 })).status, 409);
  }
  const poor = await submit('wallet-flow-key-0001', manifest);
  assert.equal(poor.status, 402, await poor.clone().text());
  assert.equal((await poor.json()).message, '可用余额不足，请先充值。');
  assert.deepEqual(await wallet(), { balanceFen: 0, spentFen: 0, heldFen: 0, pendingOrderId: null });
  assert.equal(await readFile(calls, 'utf8'), '', 'no vendor call before a funded order');

  // 2) Credit ¥10.00 through the signed notify path (mock Alipay, no gateway).
  const orderKey = '01234567-89ab-4def-aaaa-000000000001';
  const order = await fetchLocal('/api/android/alipay/orders', { method: 'POST',
    headers: { ...reauthorized, 'Content-Type': 'application/json', 'Idempotency-Key': orderKey },
    body: JSON.stringify({ amountFen: 1000, termsVersion: 'stellar-recharge-v1' }) });
  assert.equal(order.status, 200, await order.clone().text());
  const { orderId } = await order.json();
  const notify = await fetchLocal('/api/android/alipay/notify', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: signedNotify(orderId, '20261126000000000010', '10.00') });
  assert.equal(await notify.text(), 'success');
  assert.deepEqual(await wallet(), { balanceFen: 1000, spentFen: 0, heldFen: 0, pendingOrderId: null });

  // 3) Submit with funds: 202, ¥9.90 reserved, balance ¥0.10.
  const accepted = await submit('wallet-flow-key-0001', manifest);
  assert.equal(accepted.status, 202, await accepted.clone().text());
  const job = await accepted.json();
  assert.equal(job.state, 'QUEUED');
  assert.deepEqual(await wallet(), { balanceFen: 10, spentFen: 0, heldFen: 990, pendingOrderId: null });

  // 4) Duplicate submission: same key + same content replays; same key + other content is rejected.
  const replay = await submit('wallet-flow-key-0001', manifest);
  assert.equal(replay.status, 202);
  assert.equal((await replay.json()).id, job.id);
  const collision = await submit('wallet-flow-key-0001', { ...manifest, storyboard: '开场｜口播「另一版文案，完全不同的内容。」' });
  assert.equal(collision.status, 409, await collision.clone().text());
  assert.equal((await collision.json()).message, '此请求编号已用于另一条作品。');
  assert.deepEqual(await wallet(), { balanceFen: 10, spentFen: 0, heldFen: 990, pendingOrderId: null });

  // 5) Success: mock vendor delivers a 15s MP4 -> READY bills the reserved amount once.
  const ready = await terminalJob(job.id);
  assert.equal(ready.state, 'READY', logs);
  const preflight = await fetchLocal('/api/jobs/' + job.id, { method: 'OPTIONS', headers: {
    Origin: 'https://appassets.androidplatform.net', 'Access-Control-Request-Method': 'DELETE',
    'Access-Control-Request-Headers': 'authorization',
  } });
  assert.equal(preflight.status, 204);
  assert.ok(preflight.headers.get('Access-Control-Allow-Methods').split(/,\s*/).includes('DELETE'));
  const deleteWork = id => fetchLocal('/api/jobs/' + id, { method: 'DELETE', headers: reauthorized });
  assert.equal((await deleteWork(job.id)).status, 204);
  assert.equal((await deleteWork(job.id)).status, 204, 'retry after a lost deletion response');
  assert.equal((await fetchLocal('/api/jobs/' + job.id, { headers: reauthorized })).status, 404);
  const signedVideo = new URL(ready.videoUrl);
  assert.equal((await fetchLocal(signedVideo.pathname + signedVideo.search)).status, 404);
  assert.equal((await submit('wallet-flow-key-0001', manifest)).status, 410);
  assert.deepEqual(await (await fetchLocal('/api/jobs', { headers: reauthorized })).json(), []);
  assert.deepEqual(await wallet(), { balanceFen: 10, spentFen: 990, heldFen: 0, pendingOrderId: null });

  // 6) Failure: vendor outage on the next job -> FAILED releases the reservation.
  // The first order leaves only ¥0.10, so fund a second ¥10 order first; the ¥9.90
  // reservation must then leave ¥0.20 available while it is held.
  const orderKey2 = '01234567-89ab-4def-aaaa-000000000002';
  const order2 = await fetchLocal('/api/android/alipay/orders', { method: 'POST',
    headers: { ...reauthorized, 'Content-Type': 'application/json', 'Idempotency-Key': orderKey2 },
    body: JSON.stringify({ amountFen: 1000, termsVersion: 'stellar-recharge-v1' }) });
  assert.equal(order2.status, 200, await order2.clone().text());
  const { orderId: orderId2 } = await order2.json();
  const notify2 = await fetchLocal('/api/android/alipay/notify', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: signedNotify(orderId2, '20261126000000000011', '10.00') });
  assert.equal(await notify2.text(), 'success');
  assert.deepEqual(await wallet(), { balanceFen: 1010, spentFen: 990, heldFen: 0, pendingOrderId: null });
  // Arm the mock vendor outage, submit, then restore it.
  await writeFile(failFile, '1');
  const failKey = 'wallet-flow-key-0002';
  const failedAspect = presenter ? '9:16' : '16:9';
  const failed = await submit(failKey, { ...manifest, aspectRatio: failedAspect, storyboard: '开场｜口播「失败释放测试文案。」' });
  assert.equal(failed.status, 202, await failed.clone().text());
  const failJob = await failed.json();
  assert.equal(failJob.aspectRatio, failedAspect);
  assert.notEqual(failJob.id, job.id);
  assert.deepEqual(await wallet(), { balanceFen: 20, spentFen: 990, heldFen: 990, pendingOrderId: null });
  assert.equal((await terminalJob(failJob.id)).state, 'FAILED', logs);
  assert.equal((await deleteWork(failJob.id)).status, 204);
  assert.deepEqual(await wallet(), { balanceFen: 1010, spentFen: 990, heldFen: 0, pendingOrderId: null });
  await rm(failFile, { force: true });

  // Both media failures have the requested duration but must release the reservation.
  for (const { name, audioInput, audioOutput, error } of [
    { name: 'no-audio', audioInput: [], audioOutput: ['-an'], error: /缺少音轨/ },
    { name: 'silent', audioInput: ['-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono'],
      audioOutput: ['-map', '1:a:0', '-c:a', 'aac', '-shortest'], error: /静音/ },
  ]) {
    const badClip = join(dir, name + '.mp4');
    await exec(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-i', clip, ...audioInput,
      '-map', '0:v:0', '-c:v', 'copy', ...audioOutput, badClip]);
    await writeFile(mockOutput, badClip);
    const response = await submit('wallet-flow-' + name, manifest);
    assert.equal(response.status, 202, await response.clone().text());
    const finished = await terminalJob((await response.json()).id);
    assert.equal(finished.state, 'FAILED', logs);
    assert.match(finished.error, error);
    assert.equal(finished.videoUrl, null);
    assert.deepEqual(await wallet(), { balanceFen: 1010, spentFen: 990, heldFen: 0, pendingOrderId: null });
  }

  // The two deleted tasks still count toward the four-task rolling limit.
  assert.equal((await submit('wallet-flow-after-limit', manifest)).status, 429);

  // Only the mocked vendor endpoints were ever contacted.
  const requests = (await readFile(calls, 'utf8')).trim().split('\n');
  assert.ok(requests.every(url => url.startsWith(api) || url.startsWith(cdn)), requests.join(' '));
  assert.equal(requests.filter(url => url.endsWith('/videos/generations')).length, 4);
});

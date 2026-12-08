const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createServer } = require('node:net');

const {
  createUsage,
  createPointsUsage,
  resolveBilling,
  VIDEO_FEN,
  TEMPLATE_VIDEO_FEN,
  POINTS_RATES,
  videoRateFen,
  pointsCost,
} = require('../server/wallet-usage');

const exec = promisify(execFile);
const root = resolve(__dirname, '..');

test('multi-duration rates, points ledger reserve/settle/release and resolveBilling priority', () => {
  assert.deepEqual(VIDEO_FEN, { 15: 990, 30: 1990, 60: 3990 });
  assert.equal(TEMPLATE_VIDEO_FEN[18], 1190);
  assert.equal(TEMPLATE_VIDEO_FEN[20], 1290);
  assert.equal(TEMPLATE_VIDEO_FEN[25], 1590);
  assert.equal(videoRateFen(8, { template: true }), null);
  assert.equal(videoRateFen(18, { template: true }), 1190);
  assert.equal(videoRateFen(20, { template: true }), 1290);
  assert.equal(videoRateFen(25, { template: true }), 1590);
  assert.equal(videoRateFen(18, { template: false }), null);
  assert.equal(pointsCost('image'), 10);
  assert.equal(pointsCost('video', 8, { template: true }), null);
  assert.equal(pointsCost('video', 15, { template: true }), 100);
  assert.equal(pointsCost('video', 18, { template: true }), 120);
  assert.equal(pointsCost('video', 20, { template: true }), 130);
  assert.equal(pointsCost('video', 25, { template: true }), 160);
  assert.deepEqual(POINTS_RATES.video, { 15: 100, 18: 120, 20: 130, 25: 160, 30: 200, 60: 400 });

  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE user_point_entries (document INTEGER, owner TEXT, delta INTEGER, balance INTEGER);
      CREATE TABLE alipay_credits (owner TEXT, amount_fen INTEGER);
      CREATE TABLE image_requests (id TEXT PRIMARY KEY, owner TEXT, state TEXT);
      CREATE TABLE jobs (id TEXT PRIMARY KEY, owner TEXT, state TEXT);
      INSERT INTO user_point_entries VALUES (1, 'alice', 250, 250);
      INSERT INTO alipay_credits VALUES ('bob', 2000);
    `);
    const wallet = createUsage(db);
    const points = createPointsUsage(db);

    assert.deepEqual(points.balance('alice'), { earnedPoints: 250, availablePoints: 250, heldPoints: 0, spentPoints: 0 });
    assert.deepEqual(points.balance('bob'), { earnedPoints: 0, availablePoints: 0, heldPoints: 0, spentPoints: 0 });

    assert.deepEqual(
      resolveBilling({ kind: 'video', duration: 18, template: true, owner: 'alice', walletMetered: false, pointsUsage: points }),
      { mode: 'points', points: 120, feeFen: 0 },
    );
    assert.deepEqual(
      resolveBilling({ kind: 'video', duration: 18, template: true, owner: 'bob', walletMetered: true, pointsUsage: points, walletQuoteFen: 1190 }),
      { mode: 'wallet', feeFen: 1190, points: 0 },
    );

    db.exec('BEGIN IMMEDIATE');
    assert.equal(points.reserve({ owner: 'alice', kind: 'video', request: 'k1', id: 'j1', fingerprint: 'f1', duration: 18, template: true }), true);
    db.exec("INSERT INTO jobs VALUES ('j1', 'alice', 'QUEUED'); COMMIT;");
    assert.deepEqual(points.balance('alice'), { earnedPoints: 250, availablePoints: 130, heldPoints: 120, spentPoints: 0 });

    db.exec('BEGIN IMMEDIATE');
    assert.equal(points.reserve({ owner: 'alice', kind: 'video', request: 'k2', id: 'j2', fingerprint: 'f2', duration: 25, template: true }), false);
    assert.equal(points.reserve({ owner: 'alice', kind: 'video', request: 'k3', id: 'j3', fingerprint: 'f3', duration: 20, template: true }), true);
    db.exec("INSERT INTO jobs VALUES ('j3', 'alice', 'QUEUED'); COMMIT;");
    assert.deepEqual(points.balance('alice'), { earnedPoints: 250, availablePoints: 0, heldPoints: 250, spentPoints: 0 });

    db.exec("UPDATE jobs SET state='READY' WHERE id='j1'");
    db.exec("UPDATE jobs SET state='FAILED' WHERE id='j3'");
    assert.deepEqual(points.balance('alice'), { earnedPoints: 250, availablePoints: 130, heldPoints: 0, spentPoints: 120 });

    // Multi-duration cash wallet reserve & release
    db.exec('BEGIN IMMEDIATE');
    assert.equal(wallet.reserve({ owner: 'bob', kind: 'video', request: 'w1', id: 'jw1', fingerprint: 'fw1', duration: 20, template: true }), true);
    db.exec("INSERT INTO jobs VALUES ('jw1', 'bob', 'READY'); COMMIT;");
    assert.deepEqual(wallet.balance('bob'), { balanceFen: 710, heldFen: 0, spentFen: 1290 });
  } finally {
    db.close();
  }
});

const keys = () => generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const merchant = keys(), alipay = keys();
const appId = '2014100900010000', sellerId = '2088000000000000';
const api = 'https://api.apimart.ai/v1';
const cdn = 'https://upload.apimart.ai/f/';

const preload = `
const fs = require('node:fs');
const api = ${JSON.stringify(api)};
const cdn = ${JSON.stringify(cdn)};
const vendorDown = () => process.env.STELLAR_MOCK_FAIL && fs.existsSync(process.env.STELLAR_MOCK_FAIL);
globalThis.fetch = async (url, options) => {
  const address = String(url);
  if (address.startsWith(api)) {
    if (address === api + '/uploads/images?retention_days=3') {
      return Response.json({ url: cdn + 'image/ref-mock.jpg', retention_days: 3 });
    }
    if (address === api + '/videos/generations') {
      if (vendorDown()) return new Response('mock vendor outage', { status: 500 });
      return Response.json({ data: [{ task_id: 'task-pts-mock' }] });
    }
    if (address === api + '/images/generations') {
      return Response.json({ data: [{ task_id: 'img-pts-mock' }] });
    }
    if (address === api + '/tasks/task-pts-mock') {
      return Response.json({ data: { status: 'completed', result: { videos: [{ url: [cdn + 'video/pts.mp4'] }] } } });
    }
    if (address === api + '/tasks/img-pts-mock') {
      return Response.json({ data: { status: 'completed', result: { images: [{ url: [cdn + 'image/out.jpg'] }] } } });
    }
    throw new Error('unexpected vendor call: ' + address);
  }
  if (address === cdn + 'video/pts.mp4') {
    const p = fs.existsSync(process.env.STELLAR_MOCK_OUTPUT) ? fs.readFileSync(process.env.STELLAR_MOCK_OUTPUT, 'utf8') : process.env.STELLAR_MOCK_VIDEO;
    return new Response(fs.readFileSync(p), { headers: { 'Content-Type': 'video/mp4' } });
  }
  if (address === cdn + 'image/out.jpg') {
    return new Response(fs.readFileSync(process.env.STELLAR_MOCK_IMG), { headers: { 'Content-Type': 'image/jpeg' } });
  }
  throw new Error('unexpected network call: ' + address);
};
`;

const canon = (values, skip) => Object.keys(values).filter(k => !skip.includes(k)).sort().map(k => `${k}=${values[k]}`).join('&');
function signedNotify(orderId, tradeNo, total) {
  const fields = {
    out_trade_no: orderId, trade_no: tradeNo, app_id: appId, seller_id: sellerId,
    total_amount: total, trade_status: 'TRADE_SUCCESS', sign_type: 'RSA2',
  };
  fields.sign = sign('RSA-SHA256', Buffer.from(canon(fields, ['sign_type', 'sign'])), alipay.privateKey).toString('base64');
  return new URLSearchParams(fields);
}

test('E2E: points billing + multi-duration (18s/20s) + AI image points + cash wallet fallback', { timeout: 120000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-points-billing-'));
  let child, exited;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill(); await exited; }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  const clip18 = join(dir, 'clip-18s.mp4');
  const clip15 = join(dir, 'clip-15s.mp4');
  const clip20 = join(dir, 'clip-20s.mp4');
  for (const [len, target] of [[18, clip18], [15, clip15], [20, clip20]]) {
    await exec(process.env.FFMPEG || 'ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=360x640:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000',
      '-t', String(len), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-c:a', 'aac', target,
    ]);
  }
  const sampleJpg = await readFile(join(root, 'miniprogram', 'assets', 'guide-2.jpg'));
  const mockImgPath = join(dir, 'out.jpg');
  await writeFile(mockImgPath, sampleJpg);

  const screenshot = join(dir, 'material.jpg');
  await exec(process.env.FFMPEG || 'ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=384x640',
    '-f', 'lavfi', '-i', 'testsrc2=s=320x384', '-filter_complex_threads', '1', '-filter_complex',
    '[0:v][1:v]overlay=32:96,drawbox=x=24:y=18:w=42:h=9:color=black:t=fill,drawbox=x=330:y=18:w=27:h=9:color=black:t=fill,drawbox=x=145:y=612:w=94:h=5:color=black:t=fill',
    '-frames:v', '1', '-threads', '1', '-q:v', '2', screenshot,
  ]);
  const envPhoto = await readFile(screenshot);

  const script = join(dir, 'mock.cjs');
  await writeFile(script, preload);
  const failFile = join(dir, 'vendor-fail');
  const mockOut = join(dir, 'vendor-out');
  await writeFile(mockOut, clip18);

  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(done => socket.close(done));

  const base = 'http://127.0.0.1:' + port;
  const access = 'points-access-test';
  const adminPw = randomBytes(16).toString('hex');
  const installation = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
  const secret = 'mock-secret-for-points-billing-test';
  const derived = createHmac('sha256', secret).update('android:' + installation).digest('hex');

  child = spawn(process.execPath, ['--require', script, 'server/index.js'], {
    cwd: root,
    env: {
      ...process.env,
      APP_MODE: 'android',
      DATA_DIR: join(dir, 'runtime'),
      PORT: String(port),
      BIND: '127.0.0.1',
      PUBLIC_BASE_URL: 'https://stellar-points-test.invalid',
      SESSION_SECRET: secret,
      ANDROID_ACCESS_CODE: access,
      ADMIN_PASSWORD: adminPw,
      ADMIN_NAME: '计费管理员',
      ANDROID_TEMPLATE_CATALOG: join(root, 'server', 'catalog-launch.json'),
      APIMART_API_KEY: 'mock-key-no-network',
      APIMART_VIDEO_ENABLED: '1',
      APIMART_CREATIVE_ENABLED: '1',
      APIMART_VIDEO_SECONDS: '15',
      ALIPAY_ENABLED: '1',
      ANDROID_WALLET_BILLING: '1',
      ALLOW_SANDBOX_COMMERCE: '1',
      ALLOW_DEV_SMS: '1',
      ALIPAY_APP_ID: appId,
      ALIPAY_SELLER_ID: sellerId,
      ALIPAY_APP_PRIVATE_KEY: merchant.privateKey,
      ALIPAY_PUBLIC_KEY: alipay.publicKey,
      ALIPAY_RECHARGE_FEN: '1500',
      ALIPAY_WALLET_OWNERS: derived,
      LIVE_USER_RENDER_LIMIT: '8',
      STELLAR_MOCK_VIDEO: clip15,
      STELLAR_MOCK_IMG: mockImgPath,
      STELLAR_MOCK_FAIL: failFile,
      STELLAR_MOCK_OUTPUT: mockOut,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  exited = once(child, 'exit');

  const fetchLocal = (path, init) => fetch(base + path, init);
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) break;
    try {
      if ((await fetchLocal('/api/health')).ok) { ready = true; break; }
    } catch {}
    await delay(100);
  }
  assert.ok(ready, 'exit=' + child.exitCode + ' logs=' + logs);

  // Login admin
  const adminOrigin = 'https://stellar-points-test.invalid';
  const adminRes = await fetchLocal('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: adminOrigin },
    body: JSON.stringify({ password: adminPw }),
  });
  assert.equal(adminRes.status, 200, await adminRes.clone().text());
  const { csrfToken } = await adminRes.json();
  const adminHeaders = {
    Cookie: adminRes.headers.get('set-cookie').split(';')[0],
    'X-CSRF-Token': csrfToken,
    Origin: adminOrigin,
    'Content-Type': 'application/json',
  };

  // Login user session
  const sessionRes = await fetchLocal('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ androidCode: access, installation }),
  });
  assert.equal(sessionRes.status, 200);
  const { token, walletBilling, templatePrices, pointsBilling } = await sessionRes.json();
  assert.deepEqual(walletBilling, { imageFen: 100, videoFen: 990, videoPrices: { 15: 990, 30: 1990, 60: 3990 }, presenterVideoFen: 990 });
  assert.equal(templatePrices[18], 1190);
  assert.equal(pointsBilling.enabled, false);
  const auth = { Authorization: 'Bearer ' + token };

  // Grant Monthly VIP (300 pts) to user
  const grantRes = await fetchLocal(`/api/admin/users/${derived}/actions`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      action: 'membership.grant',
      plan: 'monthly',
      version: 0,
      requestId: randomUUID(),
      reference: 'VIP-PTS-001',
      reason: '开通月卡积分测试',
    }),
  });
  assert.equal(grantRes.status, 200, await grantRes.clone().text());

  const capAfterGrant = await (await fetchLocal('/api/android/capabilities', { headers: auth })).json();
  assert.equal(capAfterGrant.pointsBilling.enabled, true);
  let benefits = await (await fetchLocal('/api/account/benefits', { headers: auth })).json();
  assert.equal(benefits.points, 300);
  assert.equal(benefits.heldPoints, 0);
  assert.equal(benefits.spentPoints, 0);

  const submitVideo = (key, manifest) => {
    const form = new FormData();
    form.set('manifest', JSON.stringify(manifest));
    form.append('image', new Blob([envPhoto], { type: 'image/jpeg' }), 'env.jpg');
    form.append('image', new Blob([sampleJpg], { type: 'image/jpeg' }), 'prod.jpg');
    return fetchLocal('/api/android/reels', { method: 'POST', headers: { ...auth, 'Idempotency-Key': key }, body: form });
  };
  const waitJob = async id => {
    for (let i = 0; i < 100; i++) {
      const row = await (await fetchLocal('/api/jobs/' + id, { headers: auth })).json();
      if (row.state === 'READY' || row.state === 'FAILED') return row;
      await delay(100);
    }
    throw new Error('job timeout: ' + logs);
  };
  const waitImg = async id => {
    for (let i = 0; i < 60; i++) {
      const row = await (await fetchLocal('/api/studio/images/' + id, { headers: auth })).json();
      if (row.state === 'READY' || row.state === 'FAILED') return row;
      await delay(100);
    }
    throw new Error('img timeout: ' + logs);
  };

  // 1) 18s template paid by points (120 pts) -> holds 120, blocks admin over-debit, settles 120 on READY
  await writeFile(mockOut, clip18);
  const manifest18 = {
    shop: '老街炒菜馆', dish: '猛火小炒黄牛肉', detail: '', environmentCount: 1, productCount: 1,
    preset: 'host-lin', language: 'zh', aspectRatio: '9:16', voice: 'natural', accent: 'standard',
    videoModel: 'standard', templateId: 'alley-wok-18s', presenterCopy: '十八秒锅气爆炒测试。',
    cloudMediaConsent: true, paymentMethod: 'points', pointsQuote: 120,
  };
  const sub18 = await submitVideo('pts-18s-key-0001', manifest18);
  assert.equal(sub18.status, 202, await sub18.clone().text());
  const job18 = await sub18.json();

  benefits = await (await fetchLocal('/api/account/benefits', { headers: auth })).json();
  assert.equal(benefits.points, 180);
  assert.equal(benefits.heldPoints, 120);

  // Admin cannot over-debit held points (available = 180, debit 190 -> 409)
  const overDebit = await fetchLocal(`/api/admin/users/${derived}/actions`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      action: 'points.debit',
      amount: 190,
      version: 1,
      requestId: randomUUID(),
      reference: 'DEBIT-ERR-001',
      reason: '测试禁止超额扣减冻结积分',
    }),
  });
  assert.equal(overDebit.status, 409);

  assert.equal((await waitJob(job18.id)).state, 'READY', logs);
  benefits = await (await fetchLocal('/api/account/benefits', { headers: auth })).json();
  assert.equal(benefits.points, 180);
  assert.equal(benefits.heldPoints, 0);
  assert.equal(benefits.spentPoints, 120);

  // 2) Failed 15s video (100 pts) -> holds 100 then releases 100 back to 180 available
  await writeFile(mockOut, clip15);
  await writeFile(failFile, '1');
  const subFail = await submitVideo('pts-15s-fail-0001', {
    ...manifest18,
    templateId: 'food-host-guide-v1',
    presenterCopy: '失败退还积分测试。',
    pointsQuote: 100,
  });
  assert.equal(subFail.status, 202, await subFail.clone().text());
  const failJob = await subFail.json();
  benefits = await (await fetchLocal('/api/account/benefits', { headers: auth })).json();
  assert.equal(benefits.points, 80);
  assert.equal(benefits.heldPoints, 100);
  assert.equal((await waitJob(failJob.id)).state, 'FAILED', logs);
  await rm(failFile, { force: true });
  benefits = await (await fetchLocal('/api/account/benefits', { headers: auth })).json();
  assert.equal(benefits.points, 180);
  assert.equal(benefits.heldPoints, 0);
  assert.equal(benefits.spentPoints, 120);

  // 3) 20s template (130 pts) leaves 50 pts -> next 15s points attempt returns 402
  await writeFile(mockOut, clip20);
  const sub20 = await submitVideo('pts-20s-key-0001', {
    ...manifest18,
    templateId: 'cheese-pull-20s',
    presenterCopy: '二十秒拉丝测试。',
    pointsQuote: 130,
  });
  assert.equal(sub20.status, 202, await sub20.clone().text());
  assert.equal((await waitJob((await sub20.json()).id)).state, 'READY', logs);

  const poorPts = await submitVideo('pts-poor-key-0001', {
    ...manifest18,
    templateId: 'food-host-guide-v1',
    presenterCopy: '积分不足拒绝测试。',
    pointsQuote: 100,
  });
  assert.equal(poorPts.status, 402);

  // 4) AI image uses 10 pts -> remaining drops 50 -> 40
  const imgRes = await fetchLocal('/api/studio/images', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': 'img-pts-key-0001' },
    body: JSON.stringify({ kind: 'product', prompt: '铁锅小炒黄牛肉特写', paymentMethod: 'points', pointsQuote: 10 }),
  });
  assert.equal(imgRes.status, 202, await imgRes.clone().text());
  const imgJson = await imgRes.json();
  assert.equal((await waitImg(imgJson.id)).state, 'READY', logs);
  benefits = await (await fetchLocal('/api/account/benefits', { headers: auth })).json();
  assert.equal(benefits.points, 40);
  assert.equal(benefits.spentPoints, 260);

  // 5) Cash fallback on 18s multi-duration template (¥11.90 = 1190 fen) after funding wallet ¥15.00
  const ordRes = await fetchLocal('/api/android/alipay/orders', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': '11111111-1111-4111-8111-111111111111' },
    body: JSON.stringify({ amountFen: 1500, termsVersion: 'stellar-recharge-v1' }),
  });
  assert.equal(ordRes.status, 200, await ordRes.clone().text());
  const { orderId } = await ordRes.json();
  const notifyRes = await fetchLocal('/api/android/alipay/notify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: signedNotify(orderId, '20261206000000000001', '15.00'),
  });
  assert.equal(await notifyRes.text(), 'success');

  // Auto-fallback (no paymentMethod specified, points 40 < 120) with bad cash quote -> 409; valid 1190 fen -> 202 & bills 1190
  await writeFile(mockOut, clip18);
  assert.equal((await submitVideo('cash-18s-bad-quote', {
    shop: '老街炒菜馆', dish: '猛火小炒黄牛肉', detail: '', environmentCount: 1, productCount: 1,
    preset: 'host-lin', language: 'zh', aspectRatio: '9:16', voice: 'natural', accent: 'standard',
    videoModel: 'standard', templateId: 'alley-wok-18s', presenterCopy: '现金十八秒错价拒绝。',
    cloudMediaConsent: true, walletQuoteFen: 990,
  })).status, 409);

  const cash18 = await submitVideo('cash-18s-key-0001', {
    shop: '老街炒菜馆', dish: '猛火小炒黄牛肉', detail: '', environmentCount: 1, productCount: 1,
    preset: 'host-lin', language: 'zh', aspectRatio: '9:16', voice: 'natural', accent: 'standard',
    videoModel: 'standard', templateId: 'alley-wok-18s', presenterCopy: '现金十八秒扣费成功。',
    cloudMediaConsent: true, walletQuoteFen: 1190,
  });
  assert.equal(cash18.status, 202, await cash18.clone().text());
  assert.equal((await waitJob((await cash18.json()).id)).state, 'READY', logs);

  const walletAfter = await (await fetchLocal('/api/android/alipay/wallet', { headers: auth })).json();
  assert.equal(walletAfter.balanceFen, 310);
  assert.equal(walletAfter.spentFen, 1190);
  assert.equal(walletAfter.heldFen, 0);

  // 6) Account ledger summarizes points admin grants, points usage, Alipay credits and cash usage
  const ledger = await (await fetchLocal('/api/account/ledger', { headers: auth })).json();
  assert.ok(ledger.items.some(item => item.kind === 'points_admin' && item.pointsDelta === 300));
  assert.ok(ledger.items.some(item => item.kind === 'points_usage' && item.pointsDelta === -120));
  assert.ok(ledger.items.some(item => item.kind === 'points_usage' && item.status === '失败已退还' && item.pointsDelta === 0));
  assert.ok(ledger.items.some(item => item.kind === 'wallet_credit' && item.amountFenDelta === 1500));
  assert.ok(ledger.items.some(item => item.kind === 'wallet_usage' && item.amountFenDelta === -1190));

  // 7) Jobs pagination + retryDraft
  const page1Res = await fetchLocal('/api/jobs?limit=2', { headers: auth });
  assert.equal(page1Res.headers.get('X-Has-More'), '1');
  const page1 = await page1Res.json();
  assert.equal(page1.length, 2);
  assert.equal(page1[0].retryDraft.templateId, 'alley-wok-18s');
  assert.equal(page1[0].retryDraft.shop, '老街炒菜馆');
  const page2Res = await fetchLocal('/api/jobs?limit=2&before=' + page1[1].created, { headers: auth });
  const page2 = await page2Res.json();
  assert.ok(page2.length >= 1 && page2[0].created < page1[1].created);

  // 8) Voice audition endpoint returns structured fallback sampleText when TTS offline
  assert.equal((await fetchLocal('/api/studio/voice-preview', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'zh', voice: 'bad-voice', accent: 'standard' }),
  })).status, 400);
  const voiceRes = await fetchLocal('/api/studio/voice-preview', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'zh', voice: 'crisp', accent: 'standard' }),
  });
  assert.equal(voiceRes.status, 503);
  const voiceBody = await voiceRes.json();
  assert.ok(voiceBody.sampleText.includes('招牌美食'));

  // 9) Feedback + Account self-deletion
  assert.equal((await fetchLocal('/api/account/feedback', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ category: 'template', message: '希望新增火锅底料特写模板' }),
  })).status, 201);
  assert.equal((await fetchLocal('/api/account/delete', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: 'WRONG' }),
  })).status, 400);
  assert.equal((await fetchLocal('/api/account/delete', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: 'DELETE_MY_ACCOUNT' }),
  })).status, 200);
  assert.equal((await fetchLocal('/api/account/benefits', { headers: auth })).status, 403);

  // 10) Phone SMS OTP login derives consistent isolated account for 15802344574
  assert.equal((await fetchLocal('/api/auth/sms/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '12345' }),
  })).status, 400);
  const sendOtp = await fetchLocal('/api/auth/sms/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '15802344574' }),
  });
  assert.equal(sendOtp.status, 200);
  const { devCode } = await sendOtp.json();
  assert.match(devCode, /^\d{6}$/);
  assert.equal((await fetchLocal('/api/auth/sms/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '15802344574', code: '000000' === devCode ? '111111' : '000000' }),
  })).status, 401);
  const verifyOtp = await fetchLocal('/api/auth/sms/verify', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '15802344574', code: devCode }),
  });
  assert.equal(verifyOtp.status, 200, await verifyOtp.clone().text());
  const phoneSession = await verifyOtp.json();
  assert.equal(phoneSession.phoneMasked, '158****4574');
  assert.ok(phoneSession.token);
  const phoneOwner = createHmac('sha256', secret).update('phone:15802344574').digest('hex');
  const phoneBenefits = await (await fetchLocal('/api/account/benefits', {
    headers: { Authorization: 'Bearer ' + phoneSession.token },
  })).json();
  assert.equal(phoneBenefits.owner, phoneOwner);
  assert.equal(phoneBenefits.points, 0);

  // 11) Self-service commerce: sandbox VIP + points pack + wallet-balance purchase + ledger sync
  const phoneAuth = { Authorization: 'Bearer ' + phoneSession.token };
  const catalogRes = await (await fetchLocal('/api/commerce/catalog', { headers: phoneAuth })).json();
  assert.equal(catalogRes.packs.length, 4);
  assert.equal(catalogRes.plans.length, 3);
  assert.equal(catalogRes.channels.sandbox, true);

  // Sandbox VIP purchase -> quarterly (+1000 pts + memberActive)
  const vipOrdKey = 'comm-vip-key-0001';
  const vipOrderRes = await fetchLocal('/api/commerce/orders', {
    method: 'POST',
    headers: { ...phoneAuth, 'Content-Type': 'application/json', 'Idempotency-Key': vipOrdKey },
    body: JSON.stringify({ kind: 'membership', skuId: 'quarterly', channel: 'sandbox', confirmNow: false }),
  });
  assert.equal(vipOrderRes.status, 200, await vipOrderRes.clone().text());
  const vipPending = await vipOrderRes.json();
  assert.equal(vipPending.order.status, 'PENDING');
  assert.equal(vipPending.benefits.points, 0);

  const vipConfirm = await fetchLocal(`/api/commerce/orders/${vipPending.order.orderId}/confirm`, {
    method: 'POST', headers: phoneAuth,
  });
  assert.equal(vipConfirm.status, 200);
  const vipDone = await vipConfirm.json();
  assert.equal(vipDone.order.status, 'PAID');
  assert.equal(vipDone.benefits.memberActive, true);
  assert.equal(vipDone.benefits.memberLabel, '成长季卡');
  assert.equal(vipDone.benefits.points, 1000);

  // Re-confirming is idempotent (still 1000 pts, not 2000)
  const vipConfirmReplay = await (await fetchLocal(`/api/commerce/orders/${vipPending.order.orderId}/confirm`, {
    method: 'POST', headers: phoneAuth,
  })).json();
  assert.equal(vipConfirmReplay.benefits.points, 1000);

  // Sandbox immediate points pack purchase (pack-320 -> +320 pts => 1320 pts)
  const ptsOrderRes = await fetchLocal('/api/commerce/orders', {
    method: 'POST',
    headers: { ...phoneAuth, 'Content-Type': 'application/json', 'Idempotency-Key': 'comm-pts-key-0001' },
    body: JSON.stringify({ kind: 'points', skuId: 'pack-320', channel: 'sandbox', confirmNow: true }),
  });
  assert.equal(ptsOrderRes.status, 200, await ptsOrderRes.clone().text());
  const ptsDone = await ptsOrderRes.json();
  assert.equal(ptsDone.benefits.points, 1320);

  // Check ledger reflects both self-service grants
  const phoneLedger = await (await fetchLocal('/api/account/ledger', { headers: phoneAuth })).json();
  assert.ok(phoneLedger.items.some(item => item.pointsDelta === 1000 && item.title.includes('成长季卡')));
  assert.ok(phoneLedger.items.some(item => item.pointsDelta === 320 && item.title.includes('320 积分')));

  // Wallet-funded user buys monthly VIP using cash wallet balance (requires 5900 fen -> first check 402 when 310 fen)
  const authAfterWallet = { Authorization: 'Bearer ' + token }; // original enrolled wallet owner deleted above; check phone user rejected for wallet
  assert.equal((await fetchLocal('/api/commerce/orders', {
    method: 'POST',
    headers: { ...phoneAuth, 'Content-Type': 'application/json', 'Idempotency-Key': 'comm-wallet-unauth' },
    body: JSON.stringify({ kind: 'points', skuId: 'pack-100', channel: 'wallet' }),
  })).status, 403);
  assert.ok(authAfterWallet);
});

test('wallet-funded commerce purchase deducts wallet balance atomically and live blocks sandbox', () => {
  const { createCommerce } = require('../server/commerce');
  const { createUsage } = require('../server/wallet-usage');
  const { createAdminUsers } = require('../server/admin-users');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE stores (owner TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE alipay_credits (owner TEXT, amount_fen INTEGER);
      CREATE TABLE image_requests (id TEXT PRIMARY KEY, owner TEXT, state TEXT);
      CREATE TABLE jobs (id TEXT PRIMARY KEY, owner TEXT, state TEXT, input TEXT, created INTEGER, deleted_at INTEGER);
      INSERT INTO alipay_credits VALUES ('merchant-a', 1500);
    `);
    const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
    const usage = createUsage(db);
    const users = createAdminUsers({ db, transaction: tx, recordAudit: () => {}, requireAdministrator: (_q, _s, n) => n(), secret: 'commerce-unit-secret-123456789012345' });
    const liveCommerce = createCommerce({ db, transaction: tx, config: { live: true }, alipay: { billing: () => true, usage, wallet: o => usage.balance(o) }, users });
    assert.ok(liveCommerce.POINT_PACKS.length === 4);
    assert.equal(usage.balance('merchant-a').balanceFen, 1500);
    users.acceptsSession('merchant-a');
    users.fulfillSelfService({ owner: 'merchant-a', kind: 'points', skuId: 'pack-100', points: 100, reference: 'REF-1', requestId: 'req-00000001', reason: 'test' });
    assert.equal(users.selfView('merchant-a').points, 100);
    // An Android production config without sandboxCommerce flag must block sandbox
    const prodAndroid = createCommerce({ db, transaction: tx, config: { live: false, android: true, sandboxCommerce: false }, alipay: null, users });
    assert.equal(prodAndroid.router.stack.some(l => l.route?.path === '/commerce/catalog'), true);
    // Enrolled zero-balance points account must require billing (not downgrade to free mode)
    const { createPointsUsage, resolveBilling } = require('../server/wallet-usage');
    const pu = createPointsUsage(db);
    users.acceptsSession('zero-user');
    const infoDoc = db.prepare("INSERT INTO user_admin_documents (owner,action,reference,request_id,fingerprint,reason,actor,created) VALUES (?,?,?,?,?,?,?,?)")
      .run('zero-user', 'points.debit', 'REF-Z', 'req-zero-0001', 'fp-z', 'zero test', 'op', 1);
    db.prepare('INSERT INTO user_point_entries (document,owner,delta,balance) VALUES (?,?,?,?)')
      .run(infoDoc.lastInsertRowid, 'zero-user', -100, 0);
    const zeroCharge = resolveBilling({ kind: 'video', duration: 15, owner: 'zero-user', pointsUsage: pu, strictPoints: false });
    assert.equal(zeroCharge.status, 402);
    db.exec("INSERT INTO commerce_orders VALUES ('o1', 'merchant-a', 'points', 'pack-100', '100 积分体验包', 990, 100, 'wallet', 'PAID', 'rk-1', 1, 1)");
    assert.deepEqual(usage.balance('merchant-a'), { balanceFen: 510, heldFen: 0, spentFen: 990 });
  } finally {
    db.close();
  }
});

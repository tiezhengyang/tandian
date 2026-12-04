const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } = require('node:crypto');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');
const { TERMS, NOTIFY_PATH } = require('../server/alipay');

const root = resolve(__dirname, '..');
const origin = 'https://admin-flow.invalid';
const alipayPath = '/api/android/alipay';
const orderPayload = { amountFen: 1000, termsVersion: TERMS };
const keys = () => generateKeyPairSync('rsa', {
  modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

async function start(env) {
  const bootstrap = `
    global.fetch = async () => { throw new Error('External provider disabled in admin tests'); };
    require('alipay-sdk').AlipaySdk.prototype.exec = async () => { throw new Error('External trade query disabled'); };
    const { app, startQueue } = require('./server/index');
    const server = app.listen(0, '127.0.0.1', () => { startQueue(); process.send(server.address().port); });
  `;
  const child = spawn(process.execPath, ['-e', bootstrap], {
    cwd: root, env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
  });
  let logs = '';
  child.stderr.on('data', chunk => { logs += chunk; });
  const exited = once(child, 'exit');
  const port = await Promise.race([
    once(child, 'message').then(([value]) => value),
    exited.then(() => { throw new Error('Server exited during startup: ' + logs); }),
  ]);
  return {
    base: 'http://127.0.0.1:' + port,
    async stop() { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; },
  };
}

test('admin service controls survive restart, preserve accepted work and guard metered operations', { timeout: 45000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tandian-admin-flow-'));
  const platform = keys();
  const installation = randomUUID();
  const secret = randomBytes(32).toString('hex');
  const owner = createHmac('sha256', secret).update('android:' + installation).digest('hex');
  const env = {
    PATH: process.env.PATH || '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    DATA_DIR: dir, BIND: '127.0.0.1', PUBLIC_BASE_URL: origin, APP_MODE: 'android',
    SESSION_SECRET: secret, ANDROID_ACCESS_CODE: randomBytes(20).toString('hex'),
    ADMIN_PASSWORD: randomBytes(20).toString('hex'), ADMIN_OPERATOR_PASSWORD: randomBytes(20).toString('hex'),
    ADMIN_NAME: '值班管理员', ADMIN_OPERATOR_NAME: '值班运营',
    APIMART_API_KEY: 'offline-only', APIMART_VIDEO_ENABLED: '1', APIMART_VIDEO_SECONDS: '15', APIMART_CREATIVE_ENABLED: '1',
    ALIPAY_ENABLED: '1', ANDROID_WALLET_BILLING: '1', ALIPAY_WALLET_OWNERS: owner, ALIPAY_RECHARGE_FEN: '1000',
    ALIPAY_APP_ID: '2014100900010000', ALIPAY_SELLER_ID: '2088000000000000',
    ALIPAY_PUBLIC_KEY: platform.publicKey, ALIPAY_APP_PRIVATE_KEY: keys().privateKey,
  };
  let server, db;
  t.after(async () => {
    if (server) await server.stop();
    db?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  server = await start(env);
  db = new DatabaseSync(join(dir, 'studio.sqlite'));
  const call = (path, headers = {}, method = 'GET', body) => fetch(server.base + path, {
    method, headers: { Origin: origin, ...headers }, body, signal: AbortSignal.timeout(10000),
  });
  const change = (path, headers, data, method = 'POST') =>
    call(path, { ...headers, 'Content-Type': 'application/json' }, method, JSON.stringify(data));
  async function result(response, status = 200) {
    const reply = await response;
    const body = await reply.json();
    assert.equal(reply.status, status, JSON.stringify(body));
    return body;
  }
  async function adminLogin(password) {
    const reply = await change('/api/admin/login', {}, { password });
    const { csrfToken } = await result(reply);
    return { Cookie: reply.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': csrfToken };
  }
  let admin = await adminLogin(env.ADMIN_PASSWORD);
  const operator = await adminLogin(env.ADMIN_OPERATOR_PASSWORD);
  const session = await result(change('/api/session', {}, { androidCode: env.ANDROID_ACCESS_CODE, installation }));
  const shop = { Authorization: 'Bearer ' + session.token };
  assert.equal((await call('/api/admin/orders', shop)).status, 401);
  assert.equal((await call('/api/jobs', admin)).status, 401);
  const set = (key, enabled, version, staff = admin) =>
    change('/api/admin/controls/' + key, staff, { enabled, version, reason: '联测服务维护' }, 'PUT');
  const orderKey = randomUUID();
  const order = (key) => change(alipayPath + '/orders', { ...shop, 'Idempotency-Key': key }, orderPayload);
  const { orderId } = await result(order(orderKey));

  // Historical records are deliberately seeded without submitting a video or image to a vendor.
  const image = { kind: 'product', prompt: '产品照片', walletQuoteFen: 100 };
  const imgId = randomUUID(), imgKey = randomUUID(), jobId = randomUUID(), jobKey = randomUUID();
  const manifest = { shop: '测试门店', dish: '测试菜', environmentCount: 1, productCount: 1, preset: 'host-lin',
    lines: ['开场', '过程', '上桌'], cloudMediaConsent: true, walletQuoteFen: 990 };
  const images = await Promise.all(['guide-1.jpg', 'guide-2.jpg'].map(file => readFile(join(root, 'miniprogram/assets', file))));
  const fingerprint = createHash('sha256').update(JSON.stringify(manifest));
  for (const bytes of images) fingerprint.update(createHash('sha256').update(bytes).digest());
  db.prepare('INSERT INTO jobs (id,owner,request,input,state,created,updated) VALUES (?,?,?,?,?,?,?)')
    .run(jobId, owner, jobKey, JSON.stringify({ facts: manifest, fingerprint: fingerprint.digest('hex') }), 'FAILED', Date.now(), Date.now());
  db.prepare('INSERT INTO image_requests (id,owner,kind,created,state,request,fingerprint) VALUES (?,?,?,?,?,?,?)')
    .run(imgId, owner, image.kind, Date.now(), 'FAILED', imgKey, createHash('sha256')
      .update(JSON.stringify([image.kind, image.prompt, null])).digest('hex'));
  function video(key) {
    const form = new FormData();
    form.set('manifest', JSON.stringify(manifest));
    for (const bytes of images) form.append('image', new Blob([bytes], { type: 'image/jpeg' }), 'photo.jpg');
    return call('/api/android/reels', { ...shop, 'Idempotency-Key': key }, 'POST', form);
  }
  const requestImage = key => change('/api/studio/images', { ...shop, 'Idempotency-Key': key }, image);

  const initial = await result(call('/api/admin/controls', operator));
  assert.deepEqual([initial.payment.enabled,initial.payment.version,initial.payment.availability.available], [true,0,true]);
  await result(set('payment', false, 0, operator), 403);
  await result(set('payment', false, 0, { Cookie: admin.Cookie }), 403);
  await result(set('payment', false, 0));
  await result(set('generation', false, 0));
  await result(set('generation', true, 0), 409);
  assert.equal((await result(order(orderKey))).orderId, orderId);
  const fields = { out_trade_no: orderId, trade_no: '20261126000000000010', app_id: env.ALIPAY_APP_ID,
    seller_id: env.ALIPAY_SELLER_ID, total_amount: '10.00', trade_status: 'TRADE_SUCCESS' };
  const canonical = Object.keys(fields).sort().map(key => key + '=' + fields[key]).join('&');
  const notice = new URLSearchParams({ ...fields, sign_type: 'RSA2', sign: sign('RSA-SHA256', Buffer.from(canonical), platform.privateKey).toString('base64') });
  const notified = await call(NOTIFY_PATH, { 'Content-Type': 'application/x-www-form-urlencoded' }, 'POST', notice);
  assert.equal(await notified.text(), 'success');
  assert.equal((await result(call(alipayPath + '/orders/' + orderId, shop))).status, 'CREDITED');
  await result(order(randomUUID()), 503);
  assert.equal((await result(video(jobKey), 202)).id, jobId);
  assert.equal((await result(requestImage(imgKey), 202)).id, imgId);
  assert.equal((await result(call('/api/jobs/' + jobId, shop))).state, 'FAILED');
  assert.equal((await result(call('/api/studio/images/' + imgId, shop))).state, 'FAILED');
  assert.match((await result(video(randomUUID()), 503)).message, /暂停/);
  assert.match((await result(requestImage(randomUUID()), 503)).message, /暂停/);
  const wallet = await result(call(alipayPath + '/wallet', shop));
  assert.deepEqual(wallet, { balanceFen: 1000, heldFen: 0, spentFen: 0, pendingOrderId: null });
  assert.equal(db.prepare('SELECT count(*) AS n FROM wallet_usage').get().n, 0);

  const ticket = { status: 'resolved', reason: '商家确认收悉', requestId: randomUUID(), version: 0 };
  const support = () => change('/api/admin/orders/' + orderId + '/support', operator, ticket);
  assert.equal((await result(support())).history[0].role, 'operator');
  assert.equal((await result(support())).history.length, 1);
  const review = await result(change('/api/admin/jobs/' + jobId + '/review', operator, { ...ticket, status: 'open', requestId: randomUUID() }));
  assert.equal(review.item.caseStatus, 'open');
  await server.stop();
  server = await start(env);
  assert.equal((await call('/api/admin/controls', admin)).status, 401);
  admin = await adminLogin(env.ADMIN_PASSWORD);
  const persisted = await result(call('/api/admin/controls', admin));
  for (const key of ['payment','generation']) {
    assert.deepEqual([persisted[key].enabled,persisted[key].version,persisted[key].availability.available],[false,1,true]);
  }
  await result(set('payment', true, 1));
  await result(set('generation', true, 1));
  assert.notEqual((await result(order(randomUUID()))).orderId, orderId);
  const resumedImage = await result(requestImage(randomUUID()), 202);
  let state;
  for (let i = 0; i < 50; i++) {
    state = (await result(call('/api/studio/images/' + resumedImage.id, shop))).state;
    if (state === 'FAILED') break;
    await delay(20);
  }
  assert.equal(state, 'FAILED', 'The offline provider failure should release the resumed image reservation');
  const resumedWallet = await result(call(alipayPath + '/wallet', shop));
  assert.deepEqual([resumedWallet.balanceFen, resumedWallet.heldFen, resumedWallet.spentFen], [1000, 0, 0]);
  const overview = await result(call('/api/admin/overview', admin));
  assert.equal(overview.health.upstreamErrors7d, 1, 'Only the resumed image reached the simulated failing provider');
  const audit = await result(call('/api/admin/audit', admin));
  assert.equal(audit.total, 6);
  assert.deepEqual(audit.items.filter(item => item.role === 'admin').map(item => item.action),
    ['service.resume', 'service.resume', 'service.pause', 'service.pause']);
  assert.deepEqual(audit.items.filter(item => item.role === 'operator').map(item => item.action), ['review', 'support']);
});

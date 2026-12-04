const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHmac, generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');

test('holding one finished video withdraws prior media URLs and preserves settled usage until and after release', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tandian-delivery-'));
  const origin = 'https://delivery-test.invalid';
  const installation = randomUUID();
  const secret = randomBytes(32).toString('hex');
  const owner = createHmac('sha256', secret).update('android:' + installation).digest('hex');
  const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const settings = {
    APP_MODE: 'android', DATA_DIR: dir, BIND: '127.0.0.1', PUBLIC_BASE_URL: origin, SESSION_SECRET: secret,
    ANDROID_ACCESS_CODE: randomBytes(20).toString('hex'), ADMIN_PASSWORD: randomBytes(20).toString('hex'),
    ADMIN_OPERATOR_PASSWORD: randomBytes(20).toString('hex'), ALIPAY_ENABLED: '1', ANDROID_WALLET_BILLING: '1',
    ALIPAY_WALLET_OWNERS: owner, ALIPAY_RECHARGE_FEN: '2000', ALIPAY_APP_ID: '2014100900010000',
    ALIPAY_SELLER_ID: '2088000000000000', ALIPAY_PUBLIC_KEY: keys().publicKey, ALIPAY_APP_PRIVATE_KEY: keys().privateKey,
    ALIPAY_PUBLIC_KEY_FILE: '', ALIPAY_APP_PRIVATE_KEY_FILE: '',
  };
  const prior = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  let server, db;
  t.after(async () => {
    if (server) await new Promise(done => server.close(done));
    db?.close();
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const { app } = require('../server/index');
  db = require('../server/db').db;
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const local = 'http://127.0.0.1:' + server.address().port;
  const call = (path, headers = {}, method = 'GET', data) => {
    const target = new URL(path, origin);
    return fetch(local + target.pathname + target.search, {
      method, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data),
    });
  };
  async function staff(password) {
    const reply = await call('/api/admin/login', {}, 'POST', { password });
    assert.equal(reply.status, 200);
    return { Cookie: reply.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': (await reply.json()).csrfToken };
  }
  const admin = await staff(settings.ADMIN_PASSWORD), operator = await staff(settings.ADMIN_OPERATOR_PASSWORD);
  const session = await call('/api/session', {}, 'POST', { androidCode: settings.ANDROID_ACCESS_CODE, installation });
  const merchant = { Authorization: 'Bearer ' + (await session.json()).token };
  const id = randomUUID(), otherId = randomUUID(), pendingId = randomUUID(), orderId = randomUUID();
  const created = Date.now();
  const insert = db.prepare('INSERT INTO jobs(id,owner,request,input,state,created,updated) VALUES(?,?,?,?,?,?,?)');
  for (const [job, state] of [[id, 'READY'], [otherId, 'READY'], [pendingId, 'REVIEW']]) {
    insert.run(job, owner, randomUUID(), JSON.stringify({ facts: { shop: '示例店', dish: '面' } }), state, created, created);
  }
  const jobDir = join(dir, 'jobs', id);
  await mkdir(jobDir, { recursive: true });
  for (const name of ['output.mp4', 'preview.webm', 'poster.jpg']) await writeFile(join(jobDir, name), 'fixture-' + name);
  db.prepare(`INSERT INTO alipay_orders (id,owner,amount_fen,app_id,seller_id,terms,order_str,created,expires,status)
    VALUES (?,?,2000,?,?,'terms','fixture',?,?,'CREDITED')`).run(orderId, owner, settings.ALIPAY_APP_ID, settings.ALIPAY_SELLER_ID, created, created);
  db.prepare('INSERT INTO alipay_credits VALUES(?,?,?,2000,?)').run(orderId, '20261126000000000011', owner, created);
  db.prepare('INSERT INTO wallet_usage VALUES(?,?,?,?,?,990)').run(owner, 'video', randomUUID(), id, 'existing');
  const wallet = async () => (await call('/api/android/alipay/wallet', merchant)).json();
  const balance = await wallet();
  assert.deepEqual([balance.balanceFen, balance.spentFen, balance.heldFen], [1010, 990, 0]);
  const job = async jobId => (await call('/api/jobs/' + jobId, merchant)).json();
  const before = await job(id);
  const links = [before.videoUrl, before.previewUrl, before.posterUrl];
  for (const link of links) assert.equal((await call(link)).status, 200);
  const path = '/api/admin/jobs/' + id + '/delivery';
  const set = (held, version, who = admin, reason = '核对成片标识') => call(path, who, 'PUT', { held, version, reason });
  assert.deepEqual(await (await call(path, operator)).json(), { held: false, version: 0 });
  assert.equal((await call('/api/admin/jobs/' + pendingId + '/delivery', admin, 'PUT', {
    held: true, version: 0, reason: '等待自动审核',
  })).status, 409);
  assert.equal((await set(true, 0, operator)).status, 403);
  assert.equal((await set(true, 0, admin, 'Bearer sample-token')).status, 400);
  assert.deepEqual(await (await set(true, 0)).json(), { held: true, version: 1 });
  const held = await job(id);
  assert.deepEqual([held.state, held.deliveryHeld, held.videoUrl, held.previewUrl, held.posterUrl], ['READY', true, null, null, null]);
  for (const link of links) assert.equal((await call(link)).status, 404);
  assert.equal((await call('/api/admin/jobs/' + id + '/media', merchant)).status, 401);
  assert.equal(await (await call('/api/admin/jobs/' + id + '/media', operator)).text(), 'fixture-output.mp4');
  const missingVideo = (await job(otherId)).videoUrl;
  const stats = async () => (await (await call('/api/admin/overview', admin)).json()).health;
  assert.equal((await stats()).downloadFailures7d, 0);
  assert.equal((await call(new URL(missingVideo).pathname)).status, 404);
  assert.equal((await stats()).downloadFailures7d, 0);
  assert.ok((await call(missingVideo)).status >= 400);
  assert.equal((await stats()).downloadFailures7d, 1);
  assert.deepEqual(await wallet(), balance);
  assert.equal((await set(false, 0)).status, 409);
  assert.deepEqual(await (await set(false, 1)).json(), { held: false, version: 2 });
  const released = await job(id);
  assert.equal(released.state, 'READY');
  assert.ok(!released.deliveryHeld);
  assert.equal((await call(released.videoUrl)).status, 200);
  assert.deepEqual(await wallet(), balance);
  const detail = await (await call('/api/admin/jobs/' + id, admin)).json();
  assert.deepEqual(detail.history.map(note => [note.action, note.role, note.details.version]), [
    ['delivery.release', 'admin', 2], ['delivery.hold', 'admin', 1],
  ]);
});

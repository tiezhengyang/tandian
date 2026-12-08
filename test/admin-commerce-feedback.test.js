const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');

function withEnv(overrides) {
  const previous = {};
  for (const [k, v] of Object.entries(overrides)) {
    previous[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

function purgeServerModules() {
  for (const id of Object.keys(require.cache)) {
    if (id.includes(`${join('tandian', 'server')}`)) delete require.cache[id];
  }
}

test('admin integrates commerce orders, points usage, SMS verified phone, feedback workflow and account deletion audit', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tandian-admin-full-'));
  const adminPassword = 'admin-secret-password-2026-verify';
  const restore = withEnv({
    APP_MODE: 'android',
    PORT: '8799',
    BIND: '127.0.0.1',
    PUBLIC_BASE_URL: 'https://test-admin.invalid',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    ANDROID_ACCESS_CODE: 'android-code-0123456789abcdef',
    APIMART_VIDEO_ENABLED: '1',
    APIMART_CREATIVE_ENABLED: '1',
    APIMART_API_KEY: 'test-apimart-key-0123456789abcdef',
    APIMART_VIDEO_SECONDS: '15',
    ADMIN_PASSWORD: adminPassword,
    ALLOW_DEV_SMS: undefined,
    DATA_DIR: dir,
  });
  purgeServerModules();

  const { db } = require('../server/db');
  const { app } = require('../server/index');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const config = require('../server/config');
  config.base = base;

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(dir, { recursive: true, force: true });
    purgeServerModules();
    restore();
  });

  const phone = '15802344574';
  const sms = (action, fields = {}) => fetch(base + '/api/auth/sms/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, ...fields }),
  });
  assert.equal((await sms('send')).status, 503);
  assert.equal((await sms('verify', { code: '123456' })).status, 503);

  // The local simulator provides test codes without sending SMS.
  config.localSimulatorOrigin = base;
  const sendRes = await sms('send');
  assert.equal(sendRes.status, 200);
  const { devCode } = await sendRes.json();
  const verifyRes = await sms('verify', { code: devCode });
  assert.equal(verifyRes.status, 200);
  const { token: userToken } = await verifyRes.json();
  const userHeaders = { Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' };

  // 2. User purchases VIP membership via sandbox commerce order
  const orderCreate = await fetch(base + '/api/commerce/orders', {
    method: 'POST',
    headers: { ...userHeaders, 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ kind: 'membership', skuId: 'quarterly', channel: 'sandbox' }),
  });
  assert.equal(orderCreate.status, 200);
  const { order } = await orderCreate.json();
  const confirmRes = await fetch(base + `/api/commerce/orders/${order.orderId}/confirm`, {
    method: 'POST',
    headers: userHeaders,
  });
  assert.equal(confirmRes.status, 200);

  // 3. User inserts a job & image and reserves points via points_usage directly + submits feedback
  const fbRes = await fetch(base + '/api/account/feedback', {
    method: 'POST',
    headers: userHeaders,
    body: JSON.stringify({ category: 'billing', message: '想确认季度会员积分扣减是否在后台可见' }),
  });
  assert.equal(fbRes.status, 201);
  const fbCreated = await fbRes.json();

  const benefits = await fetch(base + '/api/account/benefits', { headers: userHeaders }).then(r => r.json());
  const owner = benefits.owner;
  const videoId = randomUUID();
  const now = Date.now();
  db.prepare('INSERT INTO jobs (id,owner,request,input,state,created,updated) VALUES (?,?,?,?,?,?,?)')
    .run(videoId, owner, randomUUID(), JSON.stringify({ facts: { shop: '测试餐馆', dish: '招牌牛排' }, templateName: '美食探店15秒' }), 'READY', now - 2000, now);
  db.prepare('INSERT INTO points_usage (target_id,owner,kind,request,fingerprint,points) VALUES (?,?,?,?,?,?)')
    .run(videoId, owner, 'video', randomUUID(), randomUUID(), 100);

  // 4. Admin logs in
  const adminOrigin = 'https://test-admin.invalid';
  const adminLogin = await fetch(base + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: adminOrigin },
    body: JSON.stringify({ username: '', password: adminPassword }),
  });
  assert.equal(adminLogin.status, 200);
  const cookie = adminLogin.headers.getSetCookie()[0].split(';')[0];
  const { csrfToken } = await adminLogin.json();
  const adminGet = path => fetch(base + '/api/admin/' + path, { headers: { Cookie: cookie } }).then(async r => ({ status: r.status, data: await r.json() }));
  const adminPost = (path, body) => fetch(base + '/api/admin/' + path, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: adminOrigin, 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async r => ({ status: r.status, data: await r.json() }));

  // Verify commerce_orders visible in overview & orders list/detail
  const overview = await adminGet('overview?period=all');
  assert.equal(overview.status, 200);
  assert.equal(overview.data.orderCount, 1);
  assert.deepEqual(overview.data.commerceSummary, { paidFen: 14900, pointsGranted: 1000, paidCount: 1 });

  const orders = await adminGet('orders?status=PAID');
  assert.equal(orders.data.total, 1);
  assert.equal(orders.data.items[0].id, order.orderId);
  assert.equal(orders.data.items[0].kind, 'commerce_membership');
  const orderDetail = await adminGet(`orders/${order.orderId}`);
  assert.equal(orderDetail.data.item.skuTitle, '成长季卡');
  assert.equal(orderDetail.data.item.pointsGranted, 1000);

  // Verify points_usage visible in job detail + admin force-fail refunds held points
  const jobDetail = await adminGet(`jobs/${videoId}`);
  assert.equal(jobDetail.data.item.pointsCost, 100);
  assert.equal(jobDetail.data.item.feeState, 'spent');

  const stuckId = randomUUID();
  db.prepare('INSERT INTO jobs (id,owner,request,input,state,created,updated,provider_id) VALUES (?,?,?,?,?,?,?,?)')
    .run(stuckId, owner, randomUUID(), JSON.stringify({ aspectRatio: '9:16', templateCopy: '测试卡死台词', facts: { shop: '测试餐馆', dish: '酸菜鱼' } }), 'AVATAR', now - 1000, now, 'apimart:stuck-001');
  db.prepare('INSERT INTO points_usage (target_id,owner,kind,request,fingerprint,points) VALUES (?,?,?,?,?,?)')
    .run(stuckId, owner, 'video', randomUUID(), randomUUID(), 120);
  assert.equal((await adminGet(`users/${owner}`)).data.item.heldPoints, 120);

  const failRes = await adminPost(`jobs/${stuckId}/fail`, { reason: '上游任务超时卡死，人工终止并退还积分', requestId: randomUUID() });
  assert.equal(failRes.status, 200);
  assert.equal(failRes.data.item.state, 'FAILED');
  assert.equal(failRes.data.item.feeState, 'released');
  assert.equal(failRes.data.item.providerId, 'apimart:stuck-001');
  assert.equal(failRes.data.item.scriptPreview, '测试卡死台词');
  assert.equal((await adminGet(`users/${owner}`)).data.item.heldPoints, 0);
  assert.equal((await adminGet(`users/${owner}`)).data.item.points, 900);

  // Verify SMS phone user lookup & contactMasked + usage summary
  const usersList = await adminGet('users?q=4574');
  assert.equal(usersList.data.total, 1);
  assert.equal(usersList.data.items[0].contactMasked, '158****4574');
  assert.equal(usersList.data.items[0].contactSource, '短信验证码登录已核验');
  assert.doesNotMatch(JSON.stringify(usersList.data), /15802344574/);

  const userDetail = await adminGet(`users/${owner}`);
  assert.equal(userDetail.data.item.earnedPoints, 1000);
  assert.equal(userDetail.data.item.spentPoints, 100);
  assert.equal(userDetail.data.item.points, 900);
  assert.equal(userDetail.data.usage.length, 2);
  assert.ok(userDetail.data.usage.some(u => u.id === videoId && u.amount === 100));
  assert.ok(userDetail.data.usage.some(u => u.id === stuckId && u.state === 'FAILED'));

  // Audited contact reveal returns full phone
  const revealed = await adminPost(`users/${owner}/contact/reveal`, { reason: '运营回访核对订单', contactVersion: 1 });
  assert.equal(revealed.status, 200);
  assert.equal(revealed.data.phone, phone);

  // Verify feedback list & resolve + client visible status
  const fbList = await adminGet('feedback?status=open');
  assert.equal(fbList.data.openCount, 1);
  assert.equal(fbList.data.items[0].id, fbCreated.id);

  const resolvedFb = await adminPost(`feedback/${fbCreated.id}/resolve`, { status: 'resolved', note: '已在后台任务明细中支持积分扣减查看' });
  assert.equal(resolvedFb.status, 200);
  assert.equal(resolvedFb.data.item.status, 'resolved');

  const clientFb = await fetch(base + '/api/account/feedback', { headers: userHeaders }).then(r => r.json());
  assert.equal(clientFb.items[0].status, 'resolved');
  assert.equal(clientFb.items[0].adminNote, '已在后台任务明细中支持积分扣减查看');

  // Verify account deletion audit action Chinese label
  const delRes = await fetch(base + '/api/account/delete', {
    method: 'POST',
    headers: userHeaders,
    body: JSON.stringify({ confirm: 'DELETE_MY_ACCOUNT' }),
  });
  assert.equal(delRes.status, 200);
  const audit = await adminGet('audit?q=注销');
  assert.ok(audit.data.items.some(row => row.action === 'account.delete' && row.actionLabel === '用户注销账号'));
});

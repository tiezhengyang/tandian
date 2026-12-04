const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign, verify } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const express = require('express');
const { createPayment, mountPaymentNotifications, mountPaymentAccount, NOTIFY_PATH, TERMS } = require('../server/alipay');

const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const merchant = keys(), alipay = keys();
const owner = 'a'.repeat(64), other = 'b'.repeat(64), appId = '2014100900010000', sellerId = '2088000000000000';
const env = { ALIPAY_ENABLED: '1', ALIPAY_APP_ID: appId, ALIPAY_SELLER_ID: sellerId,
  ALIPAY_APP_PRIVATE_KEY: merchant.privateKey, ALIPAY_PUBLIC_KEY: alipay.publicKey,
  ALIPAY_RECHARGE_FEN: '199', ALIPAY_WALLET_OWNERS: owner };
const key = '01234567-89ab-4def-aaaa-000000000000';
const canon = (values, skip) => Object.keys(values).filter(k => !skip.includes(k)).sort().map(k => `${k}=${values[k]}`).join('&');
function signed(orderId, overrides = {}) {
  const fields = { out_trade_no: orderId, trade_no: '20261126000000000001', app_id: appId, seller_id: sellerId,
    total_amount: '1.99', trade_status: 'TRADE_SUCCESS', sign_type: 'RSA2', ...overrides };
  fields.sign = sign('RSA-SHA256', Buffer.from(canon(fields, ['sign_type', 'sign'])), alipay.privateKey).toString('base64');
  return new URLSearchParams(fields);
}

async function fixture(t, extraEnv, query) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(`CREATE TABLE image_requests(id TEXT PRIMARY KEY, owner TEXT NOT NULL, state TEXT NOT NULL);
    CREATE TABLE jobs(id TEXT PRIMARY KEY, owner TEXT NOT NULL, state TEXT NOT NULL);`);
  const payment = createPayment({ db, env: { ...env, ...extraEnv }, publicBase: 'https://merchant.example', query });
  const app = express();
  app.use(express.json());
  mountPaymentNotifications(app, payment);
  app.use((req, res, next) => {
    req.owner = req.get('test-owner');
    if (![owner, other].includes(req.owner)) return res.sendStatus(401);
    next();
  });
  mountPaymentAccount(app, payment);
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
  const req = (path, options) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options);
  const order = (body = {}, idempotencyKey = key) => req('/api/android/alipay/orders', { method: 'POST', headers: {
    'test-owner': owner, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey,
  }, body: JSON.stringify({ amountFen: 199, termsVersion: TERMS, ...body }) });
  return { req, order, payment, db };
}

test('production switch fails closed without complete keys and permitted owners', () => {
  assert.equal(createPayment({ env: {} }), null);
  assert.throws(() => createPayment({ env: { ...env, ALIPAY_WALLET_OWNERS: '' }, publicBase: 'https://merchant.example' }), /ALIPAY_WALLET_OWNERS/);
  assert.throws(() => createPayment({ env: { ...env, ALIPAY_PUBLIC_KEY: merchant.publicKey }, publicBase: 'https://merchant.example' }), /different/);
});

test('App Pay order is RSA2 signed, merchant-priced, owner-scoped, and idempotent', async t => {
  const { req, order } = await fixture(t);
  assert.equal((await order({ amountFen: 1 })).status, 409);
  assert.equal((await order({ termsVersion: 'old' })).status, 409);
  const first = await order();
  assert.equal(first.status, 200);
  const result = await first.json();
  assert.deepEqual(await (await order()).json(), result);
  assert.deepEqual(await (await order({}, '01234567-89ab-4def-aaaa-000000000001')).json(), result);
  const params = Object.fromEntries(new URLSearchParams(result.orderStr));
  assert.equal(params.app_id, appId);
  assert.equal(params.method, 'alipay.trade.app.pay');
  assert.equal(params.sign_type, 'RSA2');
  assert.equal(params.notify_url, 'https://merchant.example' + NOTIFY_PATH);
  const biz = JSON.parse(params.biz_content);
  assert.equal(biz.out_trade_no, result.orderId);
  assert.equal(biz.total_amount, '1.99');
  assert.equal(biz.product_code, 'QUICK_MSECURITY_PAY');
  assert(verify('RSA-SHA256', Buffer.from(canon(params, ['sign'])), merchant.publicKey, Buffer.from(params.sign, 'base64')));
  assert.equal((await req('/api/android/alipay/orders/' + result.orderId, { headers: { 'test-owner': other } })).status, 404);
});

test('only a matching signed notification credits balance, once under parallel delivery', async t => {
  const { req, order } = await fixture(t);
  const { orderId } = await (await order()).json();
  const notify = body => req(NOTIFY_PATH, { method: 'POST', body }).then(res => res.text());
  const forged = signed(orderId); forged.set('total_amount', '999.99');
  const duplicateField = signed(orderId); duplicateField.append('app_id', appId);
  for (const body of [forged, duplicateField, signed(orderId, { total_amount: '2.00' }), signed(orderId, { seller_id: '2088000000000011' }), signed(orderId, { app_id: '2014100900010022' })]) {
    assert.equal(await notify(body), 'failure');
  }
  const wallet = () => req('/api/android/alipay/wallet', { headers: { 'test-owner': owner } }).then(res => res.json());
  assert.equal((await wallet()).balanceFen, 0);
  assert.deepEqual(await Promise.all(Array.from({ length: 8 }, () => notify(signed(orderId)))), Array(8).fill('success'));
  assert.equal((await wallet()).balanceFen, 199);
  const second = await (await order({}, '01234567-89ab-4def-aaaa-000000000002')).json();
  assert.notEqual(second.orderId, orderId);
  assert.equal(await notify(signed(second.orderId)), 'failure');
  assert.equal((await wallet()).balanceFen, 199);
});

test('active query uses the same ledger and does not credit mismatched responses', async t => {
  let calls = 0;
  const { req, order } = await fixture(t, {}, async id => ({ code: '10000', out_trade_no: id,
    trade_status: 'TRADE_FINISHED', trade_no: '20261126000000000023', total_amount: ++calls === 1 ? '1.98' : '1.99' }));
  const { orderId } = await (await order()).json();
  const status = () => req('/api/android/alipay/orders/' + orderId, { headers: { 'test-owner': owner } });
  assert.equal((await status()).status, 502);
  const result = await (await status()).json();
  assert.deepEqual(result, { orderId, status: 'CREDITED', balanceFen: 199 });
  assert.deepEqual(await (await status()).json(), result);
  assert.equal(calls, 2);
});

test('a signed retry, order replay and polling never affirm or repair an inconsistent credit', async t => {
  let gatewayQueries=0;
  const {req,order,db}=await fixture(t,{},async()=>{gatewayQueries++;throw new Error('unexpected query');});
  const {orderId}=await(await order()).json();
  const notify=()=>req(NOTIFY_PATH,{method:'POST',body:signed(orderId)}).then(r=>r.text());
  const poll=()=>req('/api/android/alipay/orders/'+orderId,{headers:{'test-owner':owner}});
  const trade='20261126000000000001';
  for (const [status,creditOwner,fen] of [['CREDITED',other,199],['CREDITED',owner,229],
    ['PENDING',owner,199],['CLOSED',owner,199],['CREDITED',null,0]]) {
    db.prepare('DELETE FROM alipay_credits WHERE order_id=?').run(orderId);
    db.prepare('UPDATE alipay_orders SET status=? WHERE id=?').run(status,orderId);
    if (creditOwner) db.prepare('INSERT INTO alipay_credits VALUES (?,?,?,?,?)').run(orderId,trade,creditOwner,fen,Date.now());
    const before=db.prepare('SELECT total_changes() AS n').get().n;
    assert.equal(await notify(),'failure');
    for (const response of [await poll(),await order()]) {
      assert.equal(response.status,409);
      assert.equal((await response.json()).code,'PAYMENT_RECONCILIATION_REQUIRED');
    }
    assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
  }
  assert.equal(gatewayQueries,0);
});

test('polling rechecks the ledger when another writer changes it during the gateway request',async t=>{
  let database;
  const {req,order,db}=await fixture(t,{},async id=>{
    database.prepare('INSERT INTO alipay_credits VALUES (?,?,?,?,?)').run(id,'20261126000000000023',other,199,Date.now());
    return {code:'10000',out_trade_no:id,trade_status:'TRADE_SUCCESS',trade_no:'20261126000000000023',total_amount:'1.99'};
  });
  database=db;
  const {orderId}=await(await order()).json();
  const response=await req('/api/android/alipay/orders/'+orderId,{headers:{'test-owner':owner}});
  assert.equal(response.status,409);
  assert.equal((await response.json()).code,'PAYMENT_RECONCILIATION_REQUIRED');
  assert.deepEqual({...db.prepare('SELECT owner,amount_fen FROM alipay_credits WHERE order_id=?').get(orderId)},{owner:other,amount_fen:199});
  assert.equal(db.prepare('SELECT status FROM alipay_orders WHERE id=?').get(orderId).status,'PENDING');
});

test('SDK rejects an invalid gateway response signature before wallet credit', async t => {
  const { dirname } = require('node:path');
  const urllib = require(require.resolve('urllib', { paths: [dirname(require.resolve('alipay-sdk'))] }));
  let gatewayCalls = 0;
  let orderId;
  // The pinned SDK uses the CommonJS module's separate default export.
  t.mock.method(urllib.default, 'request', async url => {
    const gateway = new URL(url);
    assert.equal(gateway.origin + gateway.pathname, 'https://openapi.alipay.com/gateway.do');
    assert.equal(gateway.searchParams.get('method'), 'alipay.trade.query');
    const response = JSON.stringify({ code: '10000', out_trade_no: orderId,
      trade_status: 'TRADE_SUCCESS', trade_no: '20261126000000000042', total_amount: '1.99' });
    const signingKey = ++gatewayCalls === 1 ? merchant.privateKey : alipay.privateKey;
    const signature = sign('RSA-SHA256', Buffer.from(response), signingKey).toString('base64');
    return { status: 200, headers: {}, data: `{"alipay_trade_query_response":${response},"sign":"${signature}"}` };
  });
  const { req, order, payment } = await fixture(t);
  ({ orderId } = await (await order()).json());
  const status = () => req('/api/android/alipay/orders/' + orderId, { headers: { 'test-owner': owner } });
  assert.equal((await status()).status, 502);
  assert.equal(payment.wallet(owner).balanceFen, 0);
  assert.deepEqual(await (await status()).json(), { orderId, status: 'CREDITED', balanceFen: 199 });
  assert.equal(gatewayCalls, 2);
});

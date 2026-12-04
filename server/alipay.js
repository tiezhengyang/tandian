const express = require('express');
const { AlipaySdk } = require('alipay-sdk');
const { createPrivateKey, createPublicKey, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createUsage, RATES } = require('./wallet-usage');
const { paymentPaused } = require('./admin-controls');

const NOTIFY_PATH = '/api/android/alipay/notify';
const TERMS = 'stellar-recharge-v1';
const PREFIX = '/api/android/alipay';
const ID = /^[a-f0-9]{32}$/;
const REQUEST = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const OPEN_MS = 15 * 60000;
const GRACE_MS = 5 * 60000;
const success = new Set(['TRADE_SUCCESS', 'TRADE_FINISHED']);
const cents = n => `${Math.floor(n / 100)}.${String(n % 100).padStart(2, '0')}`;
function asFen(value) {
  if (typeof value !== 'string' || !/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) return NaN;
  const [major, fraction = ''] = value.split('.');
  return Number(major) * 100 + Number(fraction.padEnd(2, '0'));
}
function shanghaiTime(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
}
function configuredKey(env, name, convert) {
  try {
    if (env[name] && env[name + '_FILE']) throw new Error();
    const pem = env[name + '_FILE'] ? readFileSync(env[name + '_FILE'], 'utf8') : env[name];
    if (!pem) throw new Error();
    const key = convert(pem.replace(/\\n/g, '\n'));
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) throw new Error();
    return key;
  } catch { throw new Error(`${name} or ${name}_FILE must provide an RSA key of at least 2048 bits`); }
}

function createPayment({ db, env = process.env, publicBase, query, allowNewOrders = () => true }) {
  if (env.ALIPAY_ENABLED !== '1') return null;
  const appId = env.ALIPAY_APP_ID;
  const sellerId = env.ALIPAY_SELLER_ID;
  if (!/^\d{16}$/.test(appId || '')) throw new Error('Invalid ALIPAY_APP_ID (not the activation credential)');
  if (!/^2088\d{12}$/.test(sellerId || '')) throw new Error('Invalid ALIPAY_SELLER_ID');
  const amountFen = Number(env.ALIPAY_RECHARGE_FEN);
  if (!/^[1-9]\d{0,6}$/.test(env.ALIPAY_RECHARGE_FEN || '') || amountFen > 100000) throw new Error('ALIPAY_RECHARGE_FEN must be 1–100000 integer fen');
  const owners = new Set((env.ALIPAY_WALLET_OWNERS || '').split(',').map(owner => owner.trim()).filter(Boolean));
  if (!owners.size || [...owners].some(owner => !/^[a-f0-9]{64}$/.test(owner))) throw new Error('ALIPAY_WALLET_OWNERS requires explicitly enrolled Android wallet owners');
  const base = new URL(publicBase);
  if (base.protocol !== 'https:' || base.origin !== publicBase) throw new Error('App Pay requires canonical HTTPS PUBLIC_BASE_URL');
  const privateKey = configuredKey(env, 'ALIPAY_APP_PRIVATE_KEY', createPrivateKey);
  const publicKey = configuredKey(env, 'ALIPAY_PUBLIC_KEY', createPublicKey);
  if (createPublicKey(privateKey).equals(publicKey)) throw new Error('The Alipay platform key and application key must be different');
  const sdk = new AlipaySdk({ appId, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    alipayPublicKey: publicKey.export({ type: 'spki', format: 'pem' }), keyType: 'PKCS8', signType: 'RSA2',
    gateway: 'https://openapi.alipay.com/gateway.do', timeout: 5000, camelcase: false });
  const tradeQuery = query || (orderId => sdk.exec('alipay.trade.query', {
    timestamp: shanghaiTime(Date.now()), bizContent: { outTradeNo: orderId },
  }, { validateSign: true }));
  db.exec(`
    CREATE TABLE IF NOT EXISTS alipay_orders (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, amount_fen INTEGER NOT NULL CHECK(amount_fen > 0),
      app_id TEXT NOT NULL, seller_id TEXT NOT NULL, terms TEXT NOT NULL,
      order_str TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('PENDING', 'CREDITED', 'CLOSED')), last_query INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS alipay_one_pending ON alipay_orders(owner) WHERE status='PENDING';
    CREATE TABLE IF NOT EXISTS alipay_requests (
      owner TEXT NOT NULL, request_key TEXT NOT NULL, order_id TEXT NOT NULL REFERENCES alipay_orders(id),
      PRIMARY KEY(owner, request_key)
    );
    CREATE TABLE IF NOT EXISTS alipay_credits (
      order_id TEXT PRIMARY KEY REFERENCES alipay_orders(id), trade_no TEXT NOT NULL UNIQUE,
      owner TEXT NOT NULL, amount_fen INTEGER NOT NULL CHECK(amount_fen > 0), credited INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS alipay_credits_owner ON alipay_credits(owner);
  `);
  // Read the order and its existing credit in the same SQLite snapshot. Keep
  // mismatched credits visible here so a callback cannot acknowledge them.
  const orderWithCredit = `SELECT o.*,c.trade_no AS creditTradeNo,c.amount_fen AS creditFen,c.owner AS creditOwner
    FROM alipay_orders o LEFT JOIN alipay_credits c ON c.order_id=o.id`;
  const byId = db.prepare(orderWithCredit+' WHERE o.id=?');
  const pending = db.prepare(orderWithCredit+" WHERE o.owner=? AND o.status='PENDING'");
  const request = db.prepare('SELECT order_id FROM alipay_requests WHERE owner=? AND request_key=?');
  const newRequest = db.prepare('INSERT INTO alipay_requests VALUES (?, ?, ?)');
  const insertOrder = db.prepare("INSERT INTO alipay_orders (id,owner,amount_fen,app_id,seller_id,terms,order_str,created,expires,status) VALUES (?,?,?,?,?,?,?,?,?,'PENDING')");
  const credit = db.prepare('INSERT INTO alipay_credits VALUES (?,?,?,?,?)');
  const creditOrder = db.prepare("UPDATE alipay_orders SET status='CREDITED' WHERE id=?");
  const closeOrder = db.prepare(`UPDATE alipay_orders SET status='CLOSED' WHERE id=? AND status='PENDING'
    AND NOT EXISTS (SELECT 1 FROM alipay_credits c WHERE c.order_id=alipay_orders.id)`);
  const startQuery = db.prepare("UPDATE alipay_orders SET last_query=? WHERE id=? AND status='PENDING' AND last_query<=?");
  const retryQuery = db.prepare("UPDATE alipay_orders SET last_query=0 WHERE id=? AND last_query=?");
  const usage = createUsage(db);
  const permitted = owner => owners.has(owner);
  const billing = owner => env.ANDROID_WALLET_BILLING === '1' && permitted(owner);
  const wallet = owner => ({ ...usage.balance(owner), pendingOrderId: pending.get(owner)?.id || null });
  function consistentLedger(row) {
    return row.creditTradeNo == null ? row.status !== 'CREDITED' :
      row.status === 'CREDITED' && row.creditOwner === row.owner && row.creditFen === row.amount_fen;
  }
  const needsReconciliation = row => ({ reconciliationRequired:true, orderId:row.id });
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function create(owner, requestKey, terms, quotedFen) {
    return transaction(() => {
      const prior = request.get(owner, requestKey);
      let row = prior ? byId.get(prior.order_id) : pending.get(owner);
      if (row && !consistentLedger(row)) return needsReconciliation(row);
      if (row?.status !== undefined && row.status !== 'PENDING') return { status: row.status, orderId: row.id };
      if (row && (row.app_id !== appId || row.seller_id !== sellerId || row.terms !== terms || row.amount_fen !== quotedFen)) return null;
      if (!row) {
        if (!allowNewOrders()) return { paused: true };
        const id = randomUUID().replaceAll('-', '');
        const now = Date.now();
        const expires = now + OPEN_MS;
        const orderStr = sdk.sdkExecute('alipay.trade.app.pay', { timestamp: shanghaiTime(now), notifyUrl: publicBase + NOTIFY_PATH,
          bizContent: { subject: '流光智能探店账户充值', outTradeNo: id, totalAmount: cents(amountFen),
            productCode: 'QUICK_MSECURITY_PAY', timeExpire: shanghaiTime(expires) } });
        insertOrder.run(id, owner, amountFen, appId, sellerId, terms, orderStr, now, expires);
        row = byId.get(id);
      }
      if (!prior) newRequest.run(owner, requestKey, row.id);
      if (row.expires <= Date.now()) return { status: 'PENDING', orderId: row.id };
      return { orderId: row.id, amountFen: row.amount_fen, orderStr: row.order_str };
    });
  }
  function settle(orderId, fields) {
    return transaction(() => {
      const row = byId.get(orderId);
      if (!row || fields.out_trade_no !== row.id || asFen(fields.total_amount) !== row.amount_fen ||
          row.app_id !== appId || row.seller_id !== sellerId ||
          (fields.app_id !== undefined && fields.app_id !== row.app_id) ||
          (fields.seller_id !== undefined && fields.seller_id !== row.seller_id) ||
          typeof fields.trade_no !== 'string' || !/^\d{10,64}$/.test(fields.trade_no)) return false;
      if (!consistentLedger(row)) return false;
      if (row.creditTradeNo != null) return row.creditTradeNo === fields.trade_no &&
        (success.has(fields.trade_status) || fields.trade_status === 'WAIT_BUYER_PAY' || fields.trade_status === 'TRADE_CLOSED');
      if (fields.trade_status === 'TRADE_CLOSED') {
        closeOrder.run(row.id);
        return true;
      }
      if (fields.trade_status === 'WAIT_BUYER_PAY') return true;
      if (!success.has(fields.trade_status)) return false;
      if (!db.prepare('SELECT 1 FROM alipay_credits WHERE trade_no=?').get(fields.trade_no)) {
        credit.run(row.id, fields.trade_no, row.owner, row.amount_fen, Date.now());
        creditOrder.run(row.id);
        return true;
      }
      return false;
    });
  }
  function notify(fields) {
    if (fields.sign_type !== 'RSA2' || fields.app_id !== appId || fields.seller_id !== sellerId ||
        !ID.test(fields.out_trade_no || '') || !sdk.checkNotifySignV2(fields)) return false;
    return settle(fields.out_trade_no, fields);
  }
  async function status(owner, orderId) {
    let row = byId.get(orderId);
    if (!row || row.owner !== owner) return null;
    if (!consistentLedger(row)) return needsReconciliation(row);
    const now = Date.now();
    if (row.status === 'PENDING' && startQuery.run(now, orderId, now - 3000).changes) {
      try {
        const result = await tradeQuery(orderId);
        if (result?.code === '10000' && !settle(orderId, result)) throw new Error('Payment fields did not match');
        if (result?.code === '40004' && result.sub_code === 'ACQ.TRADE_NOT_EXIST') {
          if (now >= row.expires + GRACE_MS) closeOrder.run(orderId);
        } else if (result?.code !== '10000') throw new Error('Trade query unavailable');
      } catch (error) {
        retryQuery.run(orderId, now);
        // If a notification won the race, return the committed result even if the query failed.
        const current = byId.get(orderId);
        if (!consistentLedger(current)) return needsReconciliation(current);
        if (current.status === 'PENDING') throw error;
      }
      row = byId.get(orderId);
      if (!consistentLedger(row)) return needsReconciliation(row);
    }
    const result = { orderId, status: row.status, balanceFen: usage.balance(owner).balanceFen };
    if (row.status === 'PENDING') result.canResume = row.expires > Date.now() && row.amount_fen === amountFen && row.terms === TERMS && row.app_id === appId && row.seller_id === sellerId;
    return result;
  }
  return { permitted, billing, usage, amountFen, wallet, create, status, notify };
}

function mountPaymentNotifications(app, payment) {
  if (!payment) return;
  app.post(NOTIFY_PATH, express.text({ type: 'application/x-www-form-urlencoded', limit: '16kb' }), (req, res) => {
    res.type('text/plain').set('Cache-Control', 'no-store');
    if (typeof req.body !== 'string') return res.status(400).send('failure');
    const fields = Object.create(null);
    for (const [key, value] of new URLSearchParams(req.body)) {
      if (!/^[a-z0-9_]{1,64}$/.test(key) || Object.hasOwn(fields, key)) return res.status(400).send('failure');
      fields[key] = value;
    }
    try { return res.send(payment.notify(fields) ? 'success' : 'failure'); }
    catch { return res.status(503).send('failure'); }
  });
}
function mountPaymentAccount(app, payment) {
  if (!payment) return;
  const unavailable = res => res.status(404).json({ message: '未开通支付宝充值，或订单不存在。' });
  const reconciliation = (res, result) => res.status(409).json({ code:'PAYMENT_RECONCILIATION_REQUIRED',
    orderId:result.orderId, message:'该订单的入账记录需要核对，请保留订单编号并联系运营人员。' });
  app.get(PREFIX + '/wallet', (req, res) => payment.permitted(req.owner) ? res.json(payment.wallet(req.owner)) : unavailable(res));
  app.post(PREFIX + '/orders', (req, res) => {
    if (!payment.permitted(req.owner)) return unavailable(res);
    const key = req.get('Idempotency-Key');
    if (!REQUEST.test(key || '')) return res.status(400).json({ message: '订单请求标识无效。' });
    const { amountFen, termsVersion } = req.body || {};
    if (amountFen !== payment.amountFen || termsVersion !== TERMS) return res.status(409).json({ message: '请重新确认充值金额与服务条款。' });
    const result = payment.create(req.owner, key.toLowerCase(), termsVersion, amountFen);
    if (result?.reconciliationRequired) return reconciliation(res,result);
    if (result?.paused) return res.status(503).json({ message: paymentPaused });
    if (!result) return res.status(409).json({ message: '已有未确认的订单，请先查看订单状态。' });
    res.json(result);
  });
  app.get(PREFIX + '/orders/:id', async (req, res) => {
    if (!payment.permitted(req.owner) || !ID.test(req.params.id)) return unavailable(res);
    try {
      const result = await payment.status(req.owner, req.params.id);
      if (result?.reconciliationRequired) return reconciliation(res,result);
      return result ? res.json(result) : unavailable(res);
    } catch { return res.status(502).json({ message: '暂时无法核实支付结果，请稍后查询。' }); }
  });
}

module.exports = { createPayment, mountPaymentNotifications, mountPaymentAccount, NOTIFY_PATH, TERMS, RATES };

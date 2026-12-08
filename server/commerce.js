const express = require('express');
const { randomUUID } = require('node:crypto');

const POINT_PACKS = Object.freeze([
  { id: 'pack-100', label: '100 积分体验包', points: 100, bonusPoints: 0, totalPoints: 100, amountFen: 990, desc: '约可制作 1 条 15 秒视频' },
  { id: 'pack-320', label: '320 积分超值包', points: 300, bonusPoints: 20, totalPoints: 320, amountFen: 2900, desc: '多赠 20 积分 · 约 3 条视频' },
  { id: 'pack-1150', label: '1150 积分店主包', points: 1000, bonusPoints: 150, totalPoints: 1150, amountFen: 9900, desc: '多赠 150 积分 · 高频出片推荐' },
  { id: 'pack-3600', label: '3600 积分尊享包', points: 3000, bonusPoints: 600, totalPoints: 3600, amountFen: 29900, desc: '多赠 600 积分 · 高频日更畅拍' },
]);

const VIP_PLANS = Object.freeze([
  { id: 'monthly', label: '标准月卡 · 单店探店', shortLabel: '标准月卡', months: 1, points: 300, amountFen: 5900, priceText: '¥59/月' },
  { id: 'quarterly', label: '成长季卡 · 多店爆款', shortLabel: '成长季卡', months: 3, points: 1000, amountFen: 14900, priceText: '¥149/季' },
  { id: 'yearly', label: '旗舰年卡 · 全年畅享', shortLabel: '旗舰年卡', months: 12, points: 4500, amountFen: 49900, priceText: '¥499/年' },
]);

function findSku(kind, skuId) {
  if (kind === 'points') return POINT_PACKS.find(item => item.id === skuId) || null;
  if (kind === 'membership') return VIP_PLANS.find(item => item.id === skuId) || null;
  return null;
}

function initCommerceTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS commerce_orders (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('points','membership')),
    sku_id TEXT NOT NULL, title TEXT NOT NULL, amount_fen INTEGER NOT NULL CHECK(amount_fen > 0),
    points_granted INTEGER NOT NULL DEFAULT 0, channel TEXT NOT NULL CHECK(channel IN ('wallet','sandbox')),
    status TEXT NOT NULL CHECK(status IN ('PENDING','PAID','CLOSED')),
    request_key TEXT NOT NULL, created INTEGER NOT NULL, paid_at INTEGER,
    UNIQUE(owner, request_key)
  )`);
}

function createCommerce({ db, transaction, config, alipay = null, users, allowNewOrders = () => true }) {
  initCommerceTables(db);
  const byRequest = db.prepare('SELECT * FROM commerce_orders WHERE owner=? AND request_key=?');
  const byId = db.prepare('SELECT * FROM commerce_orders WHERE owner=? AND id=?');
  const insertOrder = db.prepare('INSERT INTO commerce_orders VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  const markPaid = db.prepare("UPDATE commerce_orders SET status='PAID', paid_at=? WHERE id=? AND status='PENDING'");
  const router = express.Router();

  const sandboxAllowed = () => Boolean((config.sandboxCommerce || config.localSimulatorOrigin) && !config.live);
  const channelSummary = owner => ({
    wallet: Boolean(alipay?.billing(owner)),
    sandbox: sandboxAllowed(),
  });

  function orderResponse(row) {
    return {
      orderId: row.id,
      kind: row.kind,
      skuId: row.sku_id,
      title: row.title,
      amountFen: row.amount_fen,
      pointsGranted: row.points_granted,
      channel: row.channel,
      status: row.status,
      created: row.created,
      paidAt: row.paid_at,
    };
  }

  function fulfillOrder(order) {
    const reason = order.channel === 'sandbox'
      ? `沙盒测试开通 ${order.title}`
      : `钱包余额购买 ${order.title}`;
    return users.fulfillSelfService({
      owner: order.owner,
      kind: order.kind,
      skuId: order.sku_id,
      points: order.points_granted,
      reference: 'COM-' + order.id.slice(0, 24),
      requestId: order.id,
      reason,
    });
  }

  router.get('/commerce/catalog', (req, res) => {
    res.json({
      packs: POINT_PACKS,
      plans: VIP_PLANS,
      channels: channelSummary(req.owner),
    });
  });

  router.get('/commerce/orders', (req, res) => {
    const rows = db.prepare('SELECT * FROM commerce_orders WHERE owner=? ORDER BY created DESC LIMIT 30').all(req.owner);
    res.json({ items: rows.map(orderResponse) });
  });

  router.post('/commerce/orders', (req, res) => {
    const { kind, skuId, channel, confirmNow = false } = req.body || {};
    const requestKey = req.get('Idempotency-Key') || req.body?.requestId;
    if (typeof requestKey !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(requestKey)) {
      return res.status(400).json({ message: '订单请求编号无效。' });
    }
    const sku = findSku(kind, skuId);
    if (!sku) return res.status(400).json({ message: '所选积分包或会员套餐不存在。' });
    if (!['wallet', 'sandbox'].includes(channel)) {
      return res.status(400).json({ message: '请选择有效的支付方式。' });
    }
    if (channel === 'sandbox' && !sandboxAllowed()) {
      return res.status(403).json({ message: '线上正式环境不支持测试充值，请使用正式支付渠道或联系运营。' });
    }
    if (channel === 'wallet' && !alipay?.billing(req.owner)) {
      return res.status(403).json({ message: '当前账号尚未开通钱包余额支付。' });
    }
    const pointsGranted = kind === 'points' ? sku.totalPoints : sku.points;
    const title = kind === 'points' ? sku.label : sku.shortLabel;
    const result = transaction(() => {
      const existing = byRequest.get(req.owner, requestKey);
      if (existing) {
        if (existing.kind !== kind || existing.sku_id !== skuId || existing.channel !== channel) {
          return { status: 409, message: '此订单编号已用于其他商品。' };
        }
        return { order: existing, benefits: users.selfView(req.owner) };
      }
      if (!allowNewOrders()) return { status: 503, message: '支付通道暂时关闭，请稍后重试。' };
      if (channel === 'wallet' && alipay.usage.balance(req.owner).balanceFen < sku.amountFen) {
        return { status: 402, message: '钱包可用余额不足，请先充值余额或联系运营。' };
      }
      const orderId = randomUUID();
      const now = Date.now();
      const immediate = channel === 'wallet' || (channel === 'sandbox' && confirmNow === true);
      insertOrder.run(
        orderId, req.owner, kind, sku.id, title, sku.amountFen, pointsGranted,
        channel, immediate ? 'PAID' : 'PENDING', requestKey, now, immediate ? now : null,
      );
      const created = byId.get(req.owner, orderId);
      const benefits = immediate ? fulfillOrder(created) : users.selfView(req.owner);
      return { order: created, benefits };
    });
    if (result.status) return res.status(result.status).json({ message: result.message });
    res.json({
      order: orderResponse(result.order),
      benefits: result.benefits,
      ...(alipay?.billing(req.owner) ? { wallet: alipay.wallet(req.owner) } : {}),
    });
  });

  router.post('/commerce/orders/:id/confirm', (req, res) => {
    const result = transaction(() => {
      const row = byId.get(req.owner, req.params.id);
      if (!row) return { status: 404, message: '找不到这笔订单。' };
      if (row.channel === 'sandbox' && !sandboxAllowed()) {
        return { status: 403, message: '线上正式环境不支持测试确认。' };
      }
      if (row.status === 'CLOSED') return { status: 409, message: '该订单已关闭。' };
      if (row.status === 'PAID') return { order: row, benefits: users.selfView(req.owner) };
      const now = Date.now();
      markPaid.run(now, row.id);
      const updated = byId.get(req.owner, row.id);
      const benefits = fulfillOrder(updated);
      return { order: updated, benefits };
    });
    if (result.status) return res.status(result.status).json({ message: result.message });
    res.json({
      order: orderResponse(result.order),
      benefits: result.benefits,
      ...(alipay?.billing(req.owner) ? { wallet: alipay.wallet(req.owner) } : {}),
    });
  });

  return { router, POINT_PACKS, VIP_PLANS };
}

module.exports = { createCommerce, initCommerceTables, POINT_PACKS, VIP_PLANS };

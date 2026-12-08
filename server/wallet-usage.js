const PAID_VIDEO_SECONDS = 15;
const VIDEO_FEN = Object.freeze({ 15: 990, 30: 1990, 60: 3990 });
const TEMPLATE_VIDEO_FEN = Object.freeze({ 15: 990, 18: 1190, 20: 1290, 25: 1590, 30: 1990, 60: 3990 });
const RATES = Object.freeze({ image: 100, video: VIDEO_FEN[PAID_VIDEO_SECONDS] });
const POINTS_RATES = Object.freeze({
  image: 10,
  video: Object.freeze({ 15: 100, 18: 120, 20: 130, 25: 160, 30: 200, 60: 400 }),
});

function videoRateFen(duration, { template = false } = {}) {
  if (!Number.isInteger(duration)) return null;
  if (!template) return VIDEO_FEN[duration] || null;
  if (duration < PAID_VIDEO_SECONDS || duration > 60) return null;
  return TEMPLATE_VIDEO_FEN[duration] ?? Math.round(((duration / 15) * 990) / 10) * 10;
}

function pointsCost(kind, duration = PAID_VIDEO_SECONDS, { template = false } = {}) {
  if (kind === 'image') return POINTS_RATES.image;
  if (kind !== 'video' || !Number.isInteger(duration)) return null;
  if (!template && !VIDEO_FEN[duration]) return null;
  if (template && (duration < PAID_VIDEO_SECONDS || duration > 60)) return null;
  return POINTS_RATES.video[duration] ?? Math.round((duration / 15) * 100);
}

function videoSegments(duration) {
  if (duration === 15) return [15];
  if (duration === 30) return [15, 15];
  if (duration === 60) return [20, 20, 20];
  throw new Error('Unsupported video duration');
}

function createUsage(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS wallet_usage (
    owner TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('image','video')),
    request TEXT NOT NULL, target_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
    amount_fen INTEGER NOT NULL CHECK(amount_fen > 0), PRIMARY KEY(owner,kind,request)
  );
  CREATE TABLE IF NOT EXISTS commerce_orders (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('points','membership')),
    sku_id TEXT NOT NULL, title TEXT NOT NULL, amount_fen INTEGER NOT NULL CHECK(amount_fen > 0),
    points_granted INTEGER NOT NULL DEFAULT 0, channel TEXT NOT NULL CHECK(channel IN ('wallet','sandbox')),
    status TEXT NOT NULL CHECK(status IN ('PENDING','PAID','CLOSED')),
    request_key TEXT NOT NULL, created INTEGER NOT NULL, paid_at INTEGER,
    UNIQUE(owner, request_key)
  );`);
  const read = db.prepare(`WITH amounts AS (
    SELECT u.amount_fen AS amount, CASE u.kind WHEN 'video' THEN j.state ELSE i.state END AS state
    FROM wallet_usage u
    LEFT JOIN jobs j ON u.kind='video' AND j.id=u.target_id AND j.owner=u.owner
    LEFT JOIN image_requests i ON u.kind='image' AND i.id=u.target_id AND i.owner=u.owner
    WHERE u.owner=?
  ), usage AS (
    SELECT COALESCE(SUM(CASE WHEN state='READY' THEN amount ELSE 0 END),0) AS videoSpentFen,
           COALESCE(SUM(CASE WHEN state IS NULL OR state NOT IN ('READY','FAILED') THEN amount ELSE 0 END),0) AS heldFen,
           (SELECT COALESCE(SUM(amount_fen),0) FROM commerce_orders WHERE owner=? AND channel='wallet' AND status='PAID') AS commerceSpentFen
    FROM amounts
  ) SELECT (SELECT COALESCE(SUM(amount_fen),0) FROM alipay_credits WHERE owner=?) - videoSpentFen - commerceSpentFen - heldFen AS balanceFen,
    heldFen, videoSpentFen + commerceSpentFen AS spentFen FROM usage`);
  const insert = db.prepare('INSERT INTO wallet_usage VALUES (?,?,?,?,?,?)');
  const find = db.prepare('SELECT target_id,fingerprint FROM wallet_usage WHERE owner=? AND kind=? AND request=?');
  const balance = owner => ({ ...read.get(owner, owner, owner) });
  // Called inside the same BEGIN IMMEDIATE transaction that inserts the corresponding job.
  function reserve({ owner, kind, request, id, fingerprint, duration = PAID_VIDEO_SECONDS, template = false }) {
    const amount = kind === 'video' ? videoRateFen(duration, { template }) : kind === 'image' ? RATES.image : null;
    if (!amount) throw new Error('Invalid usage rate');
    if (balance(owner).balanceFen < amount) return false;
    insert.run(owner, kind, request, id, fingerprint, amount);
    return true;
  }
  return { balance, reserve, find: (owner, kind, request) => find.get(owner, kind, request) };
}

function initPointsTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS points_usage (
    owner TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('image','video')),
    request TEXT NOT NULL, target_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
    points INTEGER NOT NULL CHECK(points > 0), PRIMARY KEY(owner,kind,request)
  )`);
}

function createPointsUsage(db) {
  initPointsTables(db);
  const read = db.prepare(`WITH amounts AS (
    SELECT u.points AS points, CASE u.kind WHEN 'video' THEN j.state ELSE i.state END AS state
    FROM points_usage u
    LEFT JOIN jobs j ON u.kind='video' AND j.id=u.target_id AND j.owner=u.owner
    LEFT JOIN image_requests i ON u.kind='image' AND i.id=u.target_id AND i.owner=u.owner
    WHERE u.owner=?
  ), usage AS (
    SELECT COALESCE(SUM(CASE WHEN state='READY' THEN points ELSE 0 END),0) AS spentPoints,
           COALESCE(SUM(CASE WHEN state IS NULL OR state NOT IN ('READY','FAILED') THEN points ELSE 0 END),0) AS heldPoints
    FROM amounts
  ), ledger AS (
    SELECT COALESCE((SELECT balance FROM user_point_entries WHERE owner=? ORDER BY document DESC LIMIT 1),0) AS earnedPoints
  ) SELECT earnedPoints, MAX(0, earnedPoints - spentPoints - heldPoints) AS availablePoints, heldPoints, spentPoints FROM usage, ledger`);
  const insert = db.prepare('INSERT INTO points_usage VALUES (?,?,?,?,?,?)');
  const find = db.prepare('SELECT target_id,fingerprint,points FROM points_usage WHERE owner=? AND kind=? AND request=?');
  const enrolledStmt = db.prepare('SELECT EXISTS(SELECT 1 FROM user_point_entries WHERE owner=?) AS enrolled');
  const balance = owner => ({ ...read.get(owner, owner) });
  const isEnrolled = owner => Boolean(enrolledStmt.get(owner)?.enrolled);
  function reserve({ owner, kind, request, id, fingerprint, duration = PAID_VIDEO_SECONDS, template = false }) {
    const cost = pointsCost(kind, duration, { template });
    if (!cost) throw new Error('Invalid points usage rate');
    if (balance(owner).availablePoints < cost) return false;
    insert.run(owner, kind, request, id, fingerprint, cost);
    return true;
  }
  return { balance, isEnrolled, reserve, find: (owner, kind, request) => find.get(owner, kind, request) };
}

function resolveBilling({
  kind, duration = PAID_VIDEO_SECONDS, template = false, owner,
  walletMetered = false, pointsUsage = null, strictPoints = false,
  paymentMethod, walletQuoteFen, pointsQuote, supportsVideo = true,
}) {
  if (paymentMethod !== undefined && !['points', 'wallet'].includes(paymentMethod)) {
    return { status: 400, message: '不支持的支付方式。' };
  }
  const cashFee = kind === 'video' ? videoRateFen(duration, { template }) : kind === 'image' ? RATES.image : null;
  const pointCost = pointsCost(kind, duration, { template });
  const pts = pointsUsage ? pointsUsage.balance(owner) : { earnedPoints: 0, availablePoints: 0, heldPoints: 0, spentPoints: 0 };
  const pointsEnrolled = Boolean(pointsUsage?.isEnrolled?.(owner) || pts.earnedPoints > 0);
  const billingRequired = walletMetered || strictPoints || pointsEnrolled || paymentMethod !== undefined;
  if (!billingRequired) return { mode: 'free', feeFen: 0, points: 0 };
  if (kind === 'video' && (!supportsVideo || !cashFee || !pointCost)) {
    const label = !template || duration === PAID_VIDEO_SECONDS ? PAID_VIDEO_SECONDS : duration;
    return { status: 503, message: `${label} 秒付费视频暂未开放，不会扣款。` };
  }
  if (paymentMethod === 'points') {
    if (pointsQuote !== undefined && pointsQuote !== pointCost) {
      return { status: 409, message: kind === 'image' ? '请确认本张图片消耗的积分再提交。' : '请确认本条视频消耗的积分再提交。' };
    }
    if (pts.availablePoints < pointCost) {
      return { status: 402, message: `可用积分不足（需 ${pointCost} 积分，当前可用 ${pts.availablePoints} 积分）。` };
    }
    return { mode: 'points', points: pointCost, feeFen: 0 };
  }
  if (paymentMethod === 'wallet') {
    if (!walletMetered) return { status: 400, message: '当前账号尚未开通钱包余额计费。' };
    if (walletQuoteFen !== cashFee) {
      return { status: 409, message: kind === 'image' ? '请确认本张图片的价格再提交。' : '请确认本条视频的价格再提交。' };
    }
    return { mode: 'wallet', feeFen: cashFee, points: 0 };
  }
  if (pointsEnrolled || strictPoints) {
    if (pts.availablePoints >= pointCost) {
      if (pointsQuote !== undefined && pointsQuote !== pointCost) {
        return { status: 409, message: kind === 'image' ? '请确认本张图片消耗的积分再提交。' : '请确认本条视频消耗的积分再提交。' };
      }
      return { mode: 'points', points: pointCost, feeFen: 0 };
    }
    if (!walletMetered) {
      return { status: 402, message: `可用积分不足（需 ${pointCost} 积分，当前可用 ${pts.availablePoints} 积分），请先充值积分。` };
    }
  }
  if (walletMetered) {
    if (walletQuoteFen !== cashFee) {
      return { status: 409, message: kind === 'image' ? '请确认本张图片的价格再提交。' : '请确认本条视频的价格再提交。' };
    }
    return { mode: 'wallet', feeFen: cashFee, points: 0 };
  }
  return { mode: 'free', feeFen: 0, points: 0 };
}

module.exports = {
  createUsage,
  createPointsUsage,
  initPointsTables,
  resolveBilling,
  RATES,
  VIDEO_FEN,
  TEMPLATE_VIDEO_FEN,
  POINTS_RATES,
  PAID_VIDEO_SECONDS,
  videoSegments,
  videoRateFen,
  pointsCost,
};

const PAID_VIDEO_SECONDS = 15;
const VIDEO_FEN = Object.freeze({ 15: 990, 30: 1990, 60: 3990 });
const RATES = Object.freeze({ image: 100, video: VIDEO_FEN[PAID_VIDEO_SECONDS] });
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
  )`);
  const read = db.prepare(`WITH amounts AS (
    SELECT u.amount_fen AS amount, CASE u.kind WHEN 'video' THEN j.state ELSE i.state END AS state
    FROM wallet_usage u
    LEFT JOIN jobs j ON u.kind='video' AND j.id=u.target_id AND j.owner=u.owner
    LEFT JOIN image_requests i ON u.kind='image' AND i.id=u.target_id AND i.owner=u.owner
    WHERE u.owner=?
  ), usage AS (
    SELECT COALESCE(SUM(CASE WHEN state='READY' THEN amount ELSE 0 END),0) AS spentFen,
           COALESCE(SUM(CASE WHEN state IS NULL OR state NOT IN ('READY','FAILED') THEN amount ELSE 0 END),0) AS heldFen
    FROM amounts
  ) SELECT (SELECT COALESCE(SUM(amount_fen),0) FROM alipay_credits WHERE owner=?) - spentFen - heldFen AS balanceFen,
    heldFen, spentFen FROM usage`);
  const insert = db.prepare('INSERT INTO wallet_usage VALUES (?,?,?,?,?,?)');
  const find = db.prepare('SELECT target_id,fingerprint FROM wallet_usage WHERE owner=? AND kind=? AND request=?');
  const balance = owner => ({ ...read.get(owner, owner) });
  // Called inside the same BEGIN IMMEDIATE transaction that inserts the corresponding job.
  function reserve({ owner, kind, request, id, fingerprint, duration = PAID_VIDEO_SECONDS }) {
    const amount = kind === 'video' ? VIDEO_FEN[duration] : kind === 'image' ? RATES.image : null;
    if (!amount) throw new Error('Invalid usage rate');
    if (balance(owner).balanceFen < amount) return false;
    insert.run(owner, kind, request, id, fingerprint, amount);
    return true;
  }
  return { balance, reserve, find: (owner, kind, request) => find.get(owner, kind, request) };
}

module.exports = { createUsage, RATES, VIDEO_FEN, PAID_VIDEO_SECONDS, videoSegments };

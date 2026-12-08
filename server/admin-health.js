const { periodWindow, shanghaiDate } = require('./admin-period');

function createOperationsHealth(db, clock = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS admin_daily_failures (
    day TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('download','apimart')),
    count INTEGER NOT NULL CHECK(count > 0), PRIMARY KEY(day,kind)
  )`);
  const increment = db.prepare(`INSERT INTO admin_daily_failures (day,kind,count) VALUES (?,?,1)
    ON CONFLICT(day,kind) DO UPDATE SET count=count+1`);
  const failures = db.prepare(`SELECT coalesce(sum(count) FILTER (WHERE kind='download'),0) AS downloadFailures,
    coalesce(sum(count) FILTER (WHERE kind='apimart'),0) AS upstreamErrors
    FROM admin_daily_failures WHERE day BETWEEN ? AND ?`);
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  // One row per merchant order ID. Prefer the more specific credit discrepancy
  // if an order is both overdue and associated with an inconsistent credit.
  const paymentEntries = table.get('alipay_orders') && table.get('alipay_credits') && `
      SELECT o.id,1 AS hasOrder,o.created AS observed,o.owner,o.amount_fen AS amountFen,
        o.status,o.expires,c.owner AS creditOwner,c.amount_fen AS creditAmountFen,c.credited,c.trade_no AS tradeNo,
        CASE WHEN c.order_id IS NOT NULL AND (o.status!='CREDITED' OR o.owner!=c.owner OR o.amount_fen!=c.amount_fen)
               THEN 'creditMismatch'
             WHEN o.status='CREDITED' AND c.order_id IS NULL THEN 'missingCredit'
             WHEN o.status='PENDING' AND o.expires<=unixepoch('subsec')*1000 THEN 'expiredPending' END AS reason
      FROM alipay_orders o LEFT JOIN alipay_credits c ON c.order_id=o.id
      UNION ALL
      SELECT c.order_id,0,c.credited,NULL,NULL,NULL,NULL,c.owner,c.amount_fen,c.credited,c.trade_no,'orphanCredit'
      FROM alipay_credits c WHERE NOT EXISTS (SELECT 1 FROM alipay_orders o WHERE o.id=c.order_id)`;
  const payment = paymentEntries && db.prepare(`SELECT id,hasOrder,reason,count(*) OVER () AS total FROM (${paymentEntries})
    WHERE reason IS NOT NULL ORDER BY observed DESC,id LIMIT 3`);
  // Soft-deleted work retains its billing record and is still a valid target.
  const hasWalletUsage = Boolean(table.get('wallet_usage'));
  const hasPointsUsage = Boolean(table.get('points_usage'));
  const usageParts = [];
  if (hasWalletUsage) {
    usageParts.push(`SELECT u.target_id AS id,u.kind,u.owner,u.amount_fen AS amountFen,NULL AS pointsCost,
    CASE WHEN (u.kind='video' AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id=u.target_id AND j.owner=u.owner)) OR
      (u.kind='image' AND NOT EXISTS (SELECT 1 FROM image_requests i WHERE i.id=u.target_id AND i.owner=u.owner))
      THEN 'unmatchedUsage' END AS reason FROM wallet_usage u`);
  }
  if (hasPointsUsage) {
    usageParts.push(`SELECT u.target_id AS id,u.kind,u.owner,NULL AS amountFen,u.points AS pointsCost,
    CASE WHEN (u.kind='video' AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id=u.target_id AND j.owner=u.owner)) OR
      (u.kind='image' AND NOT EXISTS (SELECT 1 FROM image_requests i WHERE i.id=u.target_id AND i.owner=u.owner))
      THEN 'unmatchedUsage' END AS reason FROM points_usage u`);
  }
  const usageEntries = usageParts.length ? usageParts.join(' UNION ALL ') : null;
  const usage = usageEntries && db.prepare(`SELECT id AS targetId,kind,owner,count(*) OVER () AS total
    FROM (${usageEntries}) WHERE reason IS NOT NULL ORDER BY id LIMIT 3`);
  const entries = [];
  if (paymentEntries) entries.push(`SELECT 'payment:'||id AS id,id AS reference,'payment' AS kind,reason,owner,amountFen,
    NULL AS pointsCost,creditOwner,creditAmountFen,tradeNo,credited,observed,status,hasOrder,NULL AS usageKind FROM (${paymentEntries})`);
  if (usageEntries) entries.push(`SELECT 'usage:'||id AS id,id AS reference,'usage' AS kind,reason,owner,amountFen,
    pointsCost,NULL AS creditOwner,NULL AS creditAmountFen,NULL AS tradeNo,NULL AS credited,NULL AS observed,
    NULL AS status,0 AS hasOrder,kind AS usageKind FROM (${usageEntries})`);
  function snapshot(range) {
    const { start, end } = range || periodWindow('7d', clock());
    const counts = failures.get(start == null ? '' : shanghaiDate(start), shanghaiDate(end - 1));
    const paymentRows = payment ? payment.all() : [];
    const usageRows = usage ? usage.all() : [];
    return {
      ...(range ? counts : { downloadFailures7d: counts.downloadFailures, upstreamErrors7d: counts.upstreamErrors }),
      paymentOrdersToCheck: payment ? (paymentRows[0]?.total ?? 0) : null,
      paymentOrderSamples: paymentRows.map(({ id, hasOrder, reason }) => ({ id, hasOrder: Boolean(hasOrder), reason })),
      unmatchedUsage: usage ? (usageRows[0]?.total ?? 0) : null,
      unmatchedUsageSamples: usageRows.map(({ targetId, kind, owner }) => ({ targetId, kind, owner })),
    };
  }
  return {
    entries: entries.length ? entries.join(' UNION ALL ') : null,
    ledgerSources: { payment: Boolean(paymentEntries), usage: Boolean(usageEntries) },
    recordDownloadFailure: () => increment.run(shanghaiDate(clock()), 'download'),
    recordUpstreamError: () => increment.run(shanghaiDate(clock()), 'apimart'),
    snapshot,
  };
}

module.exports = { createOperationsHealth };

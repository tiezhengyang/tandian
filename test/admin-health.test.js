const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createOperationsHealth } = require('../server/admin-health');

test('usage-only installations expose the same reconciliation columns without payment tables', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE jobs(id TEXT, owner TEXT);
    CREATE TABLE image_requests(id TEXT, owner TEXT);
    CREATE TABLE wallet_usage(target_id TEXT, kind TEXT, owner TEXT, amount_fen INTEGER);
    INSERT INTO wallet_usage VALUES('task','image','merchant',125)`);
  const health = createOperationsHealth(db);
  assert.deepEqual(health.ledgerSources, { payment: false, usage: true });
  const row = db.prepare('SELECT * FROM (' + health.entries + ') WHERE kind=? AND reference=?').get('usage','task');
  assert.deepEqual([row.id, row.usageKind, row.reason, row.amountFen, row.creditAmountFen],
    ['usage:task', 'image', 'unmatchedUsage', 125, null]);
});

test('failure counters aggregate requests independently across seven Shanghai calendar days', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // Dec 1 23:59:59 in Shanghai, one second before the seven-day window.
  let now = Date.parse('2026-12-01T15:59:59Z');
  const health = createOperationsHealth(db, () => now);
  health.recordDownloadFailure();
  health.recordUpstreamError();
  now += 1000;
  health.recordDownloadFailure();
  health.recordDownloadFailure();
  now = Date.parse('2026-12-08T15:59:59Z');
  health.recordDownloadFailure();
  health.recordUpstreamError();
  const restarted = createOperationsHealth(db, () => now);
  assert.deepEqual(restarted.snapshot(), {
    downloadFailures7d: 3, upstreamErrors7d: 1, paymentOrdersToCheck: null, paymentOrderSamples: [],
    unmatchedUsage: null, unmatchedUsageSamples: [],
  });
  now += 1000;
  assert.equal(restarted.snapshot().downloadFailures7d, 1);
  assert.deepEqual(db.prepare('PRAGMA table_info(admin_daily_failures)').all().map(row => row.name), ['day','kind','count']);
});

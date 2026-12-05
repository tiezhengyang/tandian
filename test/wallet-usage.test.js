const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createUsage, RATES } = require('../server/wallet-usage');

test('wallet reserves available funds, bills READY once, and releases FAILED', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE alipay_credits(owner TEXT, amount_fen INTEGER);
      CREATE TABLE image_requests(id TEXT PRIMARY KEY, owner TEXT, state TEXT);
      CREATE TABLE jobs(id TEXT PRIMARY KEY, owner TEXT, state TEXT);
      INSERT INTO alipay_credits VALUES ('alice', 1000), ('bob', 2000);`);
    const usage = createUsage(db);
    const image = { owner:'alice', kind:'image', request:'key1', id:'im1', fingerprint:'abc' };
    const video = { owner:'alice', kind:'video', request:'key2', id:'job1', fingerprint:'def' };
    db.exec('BEGIN IMMEDIATE');
    assert.equal(usage.reserve(image), true);
    db.exec("INSERT INTO image_requests VALUES ('im1', 'alice', 'WORKING'); COMMIT;");
    assert.deepEqual(usage.balance('alice'), { balanceFen:900, heldFen:100, spentFen:0 });
    assert.equal(usage.reserve(video), false);
    assert.throws(() => usage.reserve(image), /UNIQUE/);
    assert.equal(usage.find('alice','image','key1').target_id, 'im1');
    assert.equal(usage.find('bob','image','key1'), undefined);
    db.exec("UPDATE image_requests SET state='FAILED' WHERE id='im1'");
    assert.deepEqual(usage.balance('alice'), { balanceFen:1000, heldFen:0, spentFen:0 });
    db.exec('BEGIN IMMEDIATE');
    assert.equal(usage.reserve(video), true);
    db.exec("INSERT INTO jobs VALUES ('job1', 'alice', 'QUEUED'); COMMIT;");
    assert.deepEqual(usage.balance('alice'), { balanceFen:10, heldFen:990, spentFen:0 });
    db.exec("UPDATE jobs SET state='READY' WHERE id='job1'");
    assert.deepEqual(usage.balance('alice'), { balanceFen:10, heldFen:0, spentFen:990 });
    assert.deepEqual(usage.balance('bob'), { balanceFen:2000, heldFen:0, spentFen:0 });
    assert.deepEqual(RATES, { image:100, video:990 });
  } finally { db.close(); }
});

test('paid video reservations use the existing 15, 30 and 60 second prices', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE alipay_credits(owner TEXT, amount_fen INTEGER);
      CREATE TABLE image_requests(id TEXT PRIMARY KEY, owner TEXT, state TEXT);
      CREATE TABLE jobs(id TEXT PRIMARY KEY, owner TEXT, state TEXT);
      INSERT INTO alipay_credits VALUES ('alice', 10000);`);
    const usage = createUsage(db);
    db.exec('BEGIN IMMEDIATE');
    for (const [seconds, fen] of [[15, 990], [30, 1990], [60, 3990]]) {
      assert.equal(usage.reserve({ owner: 'alice', kind: 'video', request: 'video-' + seconds, id: 'job-' + seconds, fingerprint: 'fp', duration: seconds }), true);
    }
    db.exec('COMMIT');
    assert.deepEqual(usage.balance('alice'), { balanceFen: 3030, heldFen: 6970, spentFen: 0 });
    assert.throws(() => usage.reserve({ owner: 'alice', kind: 'video', request: 'video-45', id: 'job-45', fingerprint: 'fp', duration: 45 }), /rate/);
  } finally { db.close(); }
});

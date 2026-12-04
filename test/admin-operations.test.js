const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const express = require('express');
const { createAdminOperations } = require('../server/admin-operations');
const { createPayment } = require('../server/alipay');

test('admin reads the existing operations ledger and records idempotent case work', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tandian-admin-ops-'));
  process.env.APP_MODE = 'preview';
  process.env.BIND = '127.0.0.1';
  process.env.DATA_DIR = dir;
  const { db, transaction } = require('../server/db');
  require('../server/admin-delivery').createDeliveryControls(db);
  const owner = 'b'.repeat(64);
  const now = Date.now();
  const ready = randomUUID(), active = randomUUID(), image = randomUUID(), checkout = randomUUID();
  const jobPath = id => join(dir, id);
  const assetsPath = id => join(dir, id + '.jpg');
  const insertJob = db.prepare('INSERT INTO jobs (id,owner,request,input,state,error,created,updated) VALUES (?,?,?,?,?,?,?,?)');
  insertJob.run(ready, owner, 'checkout-' + checkout, JSON.stringify({ facts: { shop: '店 A', dish: '招牌菜' },
    authorization: 'private-input' }), 'READY', null, now - 11000, now - 1000);
  insertJob.run(active, owner, active, '{}', 'QUEUED', null, now - 200, now - 100);
  db.prepare("INSERT INTO image_requests (id,owner,kind,state,created) VALUES (?,?,'product','FAILED',?)").run(image, owner, now - 20);
  db.prepare('INSERT INTO stores VALUES (?,?,?,?)').run(owner, '示例商家', '青浦', '简介');
  db.prepare('INSERT INTO checkout_orders (id,owner,input,amount,expires) VALUES (?,?,?,?,?)').run(checkout, owner, '{}', 1000, now - 1000);
  mkdirSync(jobPath(ready));
  writeFileSync(join(jobPath(ready), 'output.mp4'), Buffer.from('video fixture for range checks'));

  const servers = [];
  t.after(async () => {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function mount() {
    const app = express();
    const requireWrite = (req, res, next) => ['admin','operator'].includes(req.admin.role) ? next() : res.sendStatus(403);
    const { router } = createAdminOperations({ db, transaction, requireWrite, jobPath, assetsPath });
    app.use(express.json(), (req, _res, next) => {
      req.admin = { id:req.get('Test-Account'), role: req.get('Test-Role') || 'admin', name: req.get('Test-Name') || '值班管理员' };
      next();
    }, router);
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await once(server, 'listening');
    return (path, init) => fetch('http://127.0.0.1:' + server.address().port + path, init);
  }
  const request = await mount();
  const asJson = async path => {
    const response = await request(path);
    assert.equal(response.status, 200);
    return response.json();
  };
  const post = (path, body, role = 'admin') => request(path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Test-Role': role }, body: JSON.stringify(body) });

  await t.test('preview is browsable without payment tables and simulated orders are excluded from credited funds', async () => {
    const emptyFinance=await asJson('/reconciliation');
    assert.equal(emptyFinance.total,0);
    assert.deepEqual(emptyFinance.ledgerSources,{payment:false,usage:false});
    const overview = await asJson('/overview');
    assert.deepEqual(overview.metrics, { merchantCount: 1, activeJobs: 1, failedJobs: 1,
      creditedFen: null, queueDepth: 1, reviewRejected: 0, videoP95Ms: 10000 });
    assert.equal(overview.health.paymentOrdersToCheck, null);
    assert.equal(overview.health.unmatchedUsage, null);
    assert.equal(overview.jobCount, 3);
    assert.equal(overview.orderCount, 1);
    assert.equal(overview.trend.length, 7);
    assert.equal(overview.trend.reduce((sum, day) => sum + day.total, 0), 3);
    assert.equal(overview.recentJobs[0].id, image);
    const jobs = await asJson('/jobs?q=' + owner + '&status=ACTIVE');
    assert.deepEqual(jobs.items.map(row => row.id), [active]);
    assert.equal((await asJson('/jobs?q=' + encodeURIComponent('招牌菜'))).items[0].id, ready);
    const preview = (await asJson('/orders?q=' + ready)).items[0];
    assert.deepEqual([preview.status, preview.created], ['COMPLETED', null]);
    db.prepare('UPDATE checkout_orders SET created=? WHERE id=?').run(now - 12000, checkout);
    assert.equal((await asJson('/orders/' + checkout)).item.created, now - 12000);
    assert.equal((await asJson('/merchants')).items[0].jobCount, 3);
    assert.equal((await request('/jobs?page=-1')).status, 400);
    assert.equal((await request('/jobs?status=typo')).status, 400);
    const detail = await asJson('/jobs/' + ready);
    assert.equal(detail.item.title, '店 A · 招牌菜');
    assert.equal(detail.item.feeState, 'unmetered');
    assert(!JSON.stringify(detail).includes('private-input'));
  });

  await t.test('unprofiled mobile merchants use their latest named visible video and remain grouped by owner', async () => {
    const mobile = 'mobile-owner';
    for (const [i, shop] of ['第一家', '第二家', '', '已删除的门店'].entries()) {
      const id = randomUUID();
      insertJob.run(id, mobile, id, JSON.stringify({ facts: { shop } }), 'READY', null, now - 5000 + i, now - 4000);
      if (i === 3) db.prepare('UPDATE jobs SET deleted_at=? WHERE id=?').run(now, id);
    }
    const lookup = await asJson('/merchants?q=' + mobile);
    assert.equal(lookup.total, 1);
    assert.deepEqual([lookup.items[0].storeName, lookup.items[0].nameSource], ['第二家','job']);
    assert.equal((await asJson('/merchants?q=' + encodeURIComponent('第二家'))).total, 1);
    assert.equal((await asJson('/merchants?q=' + owner)).items[0].nameSource, 'profile');
  });

  await t.test('media access checks live visibility, output ownership and byte ranges', async () => {
    const media = await request('/jobs/' + ready + '/media', { headers: { Range: 'bytes=0-4' } });
    assert.equal(media.status, 206);
    assert.match(media.headers.get('cache-control'), /no-store/);
    assert.equal(await media.text(), 'video');
    db.prepare('UPDATE jobs SET deleted_at=? WHERE id=?').run(now, ready);
    assert.equal((await asJson('/jobs/' + ready)).item.mediaPath, null);
    assert.equal((await request('/jobs/' + ready + '/media')).status, 404);
    db.prepare('UPDATE jobs SET deleted_at=NULL WHERE id=?').run(ready);
    db.prepare("UPDATE image_requests SET state='READY' WHERE id=?").run(image);
    db.prepare("INSERT INTO assets (id,owner,created,kind,generated) VALUES (?,? ,?,'product',1)").run(image, 'other', now);
    writeFileSync(assetsPath(image), Buffer.from('test image'));
    assert.equal((await request('/jobs/' + image + '/media')).status, 404);
    db.prepare('UPDATE assets SET owner=? WHERE id=?').run(owner, image);
    assert.equal((await request('/jobs/' + image + '/media')).status, 200);
    db.prepare("UPDATE image_requests SET state='FAILED' WHERE id=?").run(image);
  });

  await t.test('case notes are append only, retry safe, permission checked and leave business status intact', async () => {
    const body = { requestId: randomUUID(), status: 'open', reason: '等待商家确认' };
    const path = '/jobs/' + image + '/review';
    assert.equal((await post(path, body, 'reader')).status, 403);
    assert.equal((await post(path, { ...body, reason: '   ' })).status, 400);
    assert.equal((await post(path, { ...body, reason: '链接 https://example.test/x?token=secret' })).status, 400);
    const saved = await post(path, body);
    assert.equal(saved.status, 200);
    const recorded=await saved.json();
    assert.equal(recorded.item.caseStatus, 'open');
    const duplicate = await post(path, body);
    assert.equal((await duplicate.json()).history.length, 1);
    assert.equal((await post(path, body, 'operator')).status, 409);
    assert.equal((await post(path, { ...body, status: 'resolved' })).status, 409);
    assert.equal((await post('/orders/' + checkout + '/support', body)).status, 409);
    assert.deepEqual((await asJson('/jobs?caseStatus=open')).items.map(row => row.id), [image]);
    const resolution = { ...body, requestId: randomUUID(), status: 'resolved', reason: '已告知商家审核结果' };
    const stale=await post(path,resolution);
    assert.equal(stale.status,409);
    assert.equal((await stale.json()).code,'CASE_VERSION_CONFLICT');
    const resolved = await post(path, { ...resolution, version:recorded.version });
    const { item, history } = await resolved.json();
    assert.deepEqual([item.caseStatus, item.state, history.length], ['resolved', 'FAILED', 2]);
    assert.deepEqual([history[0].actor, history[0].role, history[0].details.status], ['值班管理员', 'admin', 'resolved']);
    const support = await post('/orders/' + checkout + '/support', { ...body, requestId: randomUUID() });
    assert.deepEqual((await support.json()).item.status, 'COMPLETED');
    assert.equal((await asJson('/audit?q=' + image)).total, 2);
    assert.equal((await asJson('/audit?q='+encodeURIComponent('任务复核'))).total, 2);
    db.prepare('INSERT INTO admin_video_delivery VALUES (?,1,1)').run(ready);
    assert.deepEqual((await asJson('/jobs?delivery=held')).items.map(r=>r.id),[ready]);
    assert.equal((await asJson('/jobs?q='+ready)).items[0].deliveryHeld,1);
    assert.equal((await post('/jobs/missing/review', { ...body, requestId: randomUUID() })).status, 404);
  });
  await t.test('staff replays use the immutable identity across a rename',async()=>{
    const path='/jobs/'+active+'/review', note={reason:'按任务核查',status:'open',requestId:randomUUID(),version:0};
    const submit=(id,name)=>request(path,{method:'POST',headers:{'Content-Type':'application/json','Test-Account':id,'Test-Name':name},body:JSON.stringify(note)});
    const actorId=randomUUID();
    assert.equal((await submit(actorId,'operator-one')).status,200);
    const replay=await submit(actorId,'operator-renamed');
    assert.equal(replay.status,200);
    assert.equal((await replay.json()).history[0].actorId,actorId);
    assert.equal((await submit(randomUUID(),'operator-one')).status,409);
  });

  await t.test('Alipay order and actual wallet usage are read without exposing signed payloads or booking money', async finance => {
    const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    const env = { ALIPAY_ENABLED: '1', ALIPAY_APP_ID: '2014100900010000', ALIPAY_SELLER_ID: '2088000000000000',
      ALIPAY_APP_PRIVATE_KEY: keys().privateKey, ALIPAY_PUBLIC_KEY: keys().publicKey, ALIPAY_RECHARGE_FEN: '2000', ALIPAY_WALLET_OWNERS: owner };
    const payment = createPayment({ db, env, publicBase: 'https://example.test' });
    const trade = '202601010000000001';
    const { orderId } = payment.create(owner, randomUUID(), 'stellar-recharge-v1', 2000);
    db.prepare('INSERT INTO alipay_credits VALUES (?,?,?,?,?)').run(orderId, trade, owner, 2000, now);
    db.prepare("UPDATE alipay_orders SET status='CREDITED' WHERE id=?").run(orderId);
    assert(payment.usage.reserve({ owner, kind: 'video', request: ready, id: ready, fingerprint: 'test' }));
    const requestPaid = await mount();
    const order = await (await requestPaid('/orders?q=' + trade)).json();
    assert.equal(order.items[0].id, orderId);
    assert.equal(order.items[0].amountFen, 2000);
    assert(!JSON.stringify(order).includes('order_str'));
    assert(!JSON.stringify(order).includes('alipay.trade.app.pay'));
    assert.equal((await (await requestPaid('/overview')).json()).metrics.creditedFen, 2000);
    const job = await (await requestPaid('/jobs/' + ready)).json();
    assert.equal(job.item.feeState, 'spent');
    assert.equal(job.item.amountFen, 990);
    assert.deepEqual(payment.usage.balance(owner), { balanceFen: 1010, heldFen: 0, spentFen: 990 });

    await finance.test('reconciliation counts actual orders once per ID and broken usage once per ledger row', async () => {
      const emptyFinance=await (await requestPaid('/reconciliation')).json();
      assert.equal(emptyFinance.total,0);
      assert.deepEqual(emptyFinance.ledgerSources,{payment:true,usage:true});
      const check = async () => (await (await requestPaid('/overview')).json()).health;
      assert.equal((await check()).paymentOrdersToCheck, 0);
      assert.equal((await check()).unmatchedUsage, 0);
      const pending = payment.create(owner, randomUUID(), 'stellar-recharge-v1', 2000).orderId;
      db.prepare('UPDATE alipay_orders SET expires=? WHERE id=?').run(now - 1, pending);
      assert.deepEqual((await check()).paymentOrderSamples, [{ id: pending, hasOrder: true, reason: 'expiredPending' }]);
      db.prepare('INSERT INTO alipay_credits VALUES (?,?,?,?,?)').run(pending, '202601010000000002', 'wrong-owner', 1999, now);
      // The same order is now both overdue and inconsistent in state, amount and owner.
      assert.equal((await check()).paymentOrdersToCheck, 1);
      assert.equal((await check()).paymentOrderSamples[0].reason, 'creditMismatch');
      const mismatched=(await(await requestPaid('/orders?q=202601010000000002')).json()).items[0];
      assert.deepEqual([mismatched.id,mismatched.creditOwner,mismatched.creditAmountFen],[pending,'wrong-owner',1999]);
      const issuePath='/reconciliation/payment:'+pending;
      const changeNote=(path,version,reason)=>requestPaid(path,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({status:'resolved',reason,version,requestId:randomUUID()})});
      const fromOrder=await changeNote('/orders/'+pending+'/support',0,'已核对原订单');
      const orderVersion=(await fromOrder.json()).version;
      assert.equal((await changeNote(issuePath+'/reconcile',0,'过时的意见')).status,409);
      const issueDetails=await(await requestPaid(issuePath)).json();
      assert.deepEqual([issueDetails.version,issueDetails.item.caseStatus,issueDetails.history[0].action],[orderVersion,'resolved','support']);
      const fromIssue=await changeNote(issuePath+'/reconcile',orderVersion,'已检查两侧凭证');
      assert.equal(fromIssue.status,200);
      assert.equal((await changeNote('/orders/'+pending+'/support',orderVersion,'另一条过时意见')).status,409);
      const orderDetails=await(await requestPaid('/orders/'+pending)).json();
      assert.deepEqual(orderDetails.history.map(row=>row.action),['reconcile','support']);
      db.prepare('DELETE FROM alipay_credits WHERE order_id=?').run(orderId);
      const orphan = '0'.repeat(32);
      // Reproduce a legacy/imported credit written without the current foreign key.
      db.exec('PRAGMA foreign_keys=OFF');
      try {
        db.prepare('INSERT INTO alipay_credits VALUES (?,?,?,?,?)').run(orphan, '202601010000000003', owner, 1100, now);
      } finally {
        db.exec('PRAGMA foreign_keys=ON');
      }
      const insert = db.prepare('INSERT INTO wallet_usage VALUES (?,?,?,?,?,?)');
      insert.run(owner, 'video', randomUUID(), randomUUID(), 'missing', 990);
      insert.run('wrong-owner', 'video', randomUUID(), active, 'owner', 990);
      insert.run(owner, 'video', randomUUID(), image, 'kind', 990);
      db.prepare('UPDATE jobs SET deleted_at=? WHERE id=?').run(now, ready);
      const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
      const before = changes();
      const health = await check();
      assert.equal(changes(), before);
      assert.equal(health.paymentOrdersToCheck, 3);
      assert.deepEqual(health.paymentOrderSamples.map(s => s.reason).sort(), ['creditMismatch','missingCredit','orphanCredit']);
      assert.equal(health.paymentOrderSamples.find(s => s.id === orphan).hasOrder, false);
      assert.equal(health.unmatchedUsage, 3);
      assert.equal(health.unmatchedUsageSamples.length, 3);
      assert(!health.unmatchedUsageSamples.some(s => s.targetId === ready));
      const financeList=async suffix=>(await(await requestPaid('/reconciliation'+suffix)).json());
      assert.equal((await financeList('')).total,6);
      assert.equal((await financeList('?scope=credits')).total,2);
      const record=(await financeList('?q=202601010000000003')).items[0];
      assert.equal(record.reason,'orphanCredit');
      const note=await requestPaid('/reconciliation/'+encodeURIComponent(record.id)+'/reconcile',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({status:'open',reason:'已核对外部凭证',externalRefundReference:'R-123',requestId:randomUUID(),version:0})});
      assert.equal(note.status,200);
      assert.equal((await note.json()).history[0].details.externalRefundReference,'R-123');
      assert.equal((await financeList('?caseStatus=open')).total,1);
      for (let i=0;i<22;i++) insert.run(owner,'video',randomUUID(),randomUUID(),'unmatched',990);
      const page=await financeList('?issue=unmatchedUsage&page=2');
      assert.equal(page.total,25);
      assert.equal(page.items.length,5);
    });
    await finance.test('time-filtered detail lists use creation or settlement time and preserve undated historical orders', async () => {
      const scopedOwner = 'c'.repeat(64);
      const dayMs = 86400000;
      const earlier = now - 15 * dayMs;
      const selectedDay = new Date(earlier + 8 * 3600000).toISOString().slice(0,10);
      const order = randomUUID(), unknown = randomUUID(), oldJob = randomUUID();
      insertJob.run(oldJob,scopedOwner,randomUUID(),'{"facts":{"shop":"时段验收"}}','FAILED',null,earlier,earlier);
      db.prepare('INSERT INTO checkout_orders (id,owner,input,amount,expires) VALUES (?,?,?,?,?)')
        .run(unknown,scopedOwner,'{}',1000,now);
      db.prepare(`INSERT INTO alipay_orders (id,owner,amount_fen,app_id,seller_id,terms,order_str,created,expires,status)
        VALUES (?,?,750,'a','b','terms','fixture',?,?,'CREDITED')`).run(order,scopedOwner,now-90*dayMs,now);
      db.prepare('INSERT INTO alipay_credits VALUES (?,?,?,?,?)').run(order,randomUUID(),scopedOwner,750,earlier);
      const total = async (path,period,extra='') => {
        const response=await requestPaid(path+'?q='+scopedOwner+'&period='+period+extra);
        assert.equal(response.status,200);
        return (await response.json()).total;
      };
      assert.equal(await total('/jobs','day','&date='+selectedDay+'&status=FAILED'),1);
      assert.equal(await total('/jobs','7d'),0);
      assert.equal((await (await requestPaid('/jobs?q='+encodeURIComponent('时段验收')+'&period=day&date='+selectedDay)).json()).total,1);
      assert.equal(await total('/orders','1m'),0);
      assert.equal(await total('/orders','6m'),1);
      assert.equal(await total('/orders','all'),2);
      assert.equal(await total('/reconciliation','day','&date='+selectedDay+'&scope=credits'),1);
      assert.equal(await total('/reconciliation','7d','&scope=credits'),0);
      for (const path of ['/jobs?period=other','/orders?date=2025-02-01','/jobs?period=7d&date=2025-02-01',
        '/reconciliation?period=all','/orders?period=day&date=2025-02-30']) {
        assert.equal((await requestPaid(path)).status,400,path);
      }
    });
  });
});

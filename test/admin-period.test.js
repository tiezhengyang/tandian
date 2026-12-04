const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const express = require('express');
const { periodWindow } = require('../server/admin-period');
const { createAdminOperations } = require('../server/admin-operations');

const local = date => Date.parse(date + '+08:00');
const now = local('2024-03-30T01:20:21');
const startOf = date => local(date + 'T00:00:00');

test('Beijing dates use inclusive calendar days, clamped calendar months and an exclusive upper bound', () => {
  assert.equal(periodWindow('1m', now).start, startOf('2024-02-29'));
  assert.equal(periodWindow('6m', now).start, startOf('2023-09-30'));
  assert.equal(periodWindow('1m', local('2023-03-30T23:59:59')).start, startOf('2023-02-28'));
  assert.equal(periodWindow('7d', now).start, startOf('2024-03-24'));
  assert.deepEqual(periodWindow('all', now), {start:null, end:now+1});
  assert.deepEqual(periodWindow('day', now), {start:startOf('2024-03-30'), end:now+1});
  assert.deepEqual(periodWindow('day', now, '2024-02-29'), {start:startOf('2024-02-29'), end:startOf('2024-03-01')});
  for (const date of ['', '2023-02-29', '2024-04-01', '2024-13-01', '2024-02-00', '2024-3-01', ['2024-03-01']]) {
    assert.equal(periodWindow('day', now, date), null);
  }
  for (const value of [undefined, '', '5d', ['day']]) assert.equal(periodWindow(value, now), null);
  assert.equal(periodWindow('all', now, '2024-03-01'), null);
});

test('overview ranges count creation, settlement and completion at their respective Beijing timestamps', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tandian-period-'));
  process.env.DATA_DIR = dir;
  process.env.APP_MODE = 'preview';
  t.mock.method(Date, 'now', () => now);
  const { db, transaction } = require('../server/db');
  db.exec(`CREATE TABLE alipay_orders(id TEXT PRIMARY KEY,owner TEXT,amount_fen INTEGER,created INTEGER,expires INTEGER,status TEXT);
    CREATE TABLE alipay_credits(order_id TEXT PRIMARY KEY,trade_no TEXT,owner TEXT,amount_fen INTEGER,credited INTEGER);`);
  const app = express();
  const { router } = createAdminOperations({ db, transaction, requireWrite:(_req,_res,next)=>next() });
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(dir, {recursive:true, force:true});
  });
  const query = params => fetch('http://127.0.0.1:' + server.address().port + '/overview?' + params);
  async function overview(params) {
    const response = await query(params);
    assert.equal(response.status, 200);
    return response.json();
  }
  const empty = await overview('period=all');
  assert.deepEqual([empty.grain,empty.jobCount,empty.trend], ['day',0,[]]);
  const historic = startOf('2018-01-01'), half = startOf('2023-09-30'), month = startOf('2024-02-29');
  const today = startOf('2024-03-30');
  const add = db.prepare("INSERT INTO jobs(id,owner,request,input,state,created,updated,error) VALUES (?,'owner',?,'{}',?,?,?,?)");
  function video(id, state, time, finished=time, error=null) { add.run(id,id,state,time,finished,error); }
  video('old-queued','QUEUED',historic);
  video('before-half','FAILED',half-1,month,'内容未通过审核，请检查图片或脚本后再提交。');
  video('half','READY',half,half+2000);
  video('month','READY',month,month+1000);
  video('future','READY',now+1);
  const image = db.prepare("INSERT INTO image_requests(id,owner,kind,created,state) VALUES (?,'owner','product',?,?)");
  image.run('late-image', month-1, 'READY');
  image.run('midnight-image', today, 'READY');
  image.run('last-image', now, 'FAILED');
  const checkout = db.prepare("INSERT INTO checkout_orders(id,owner,input,amount,created,expires) VALUES (?,'owner','{}',100,?,?)");
  checkout.run('undated',null,historic);
  checkout.run('feb',month,month);
  checkout.run('future',now+1,now+1);
  const order = db.prepare("INSERT INTO alipay_orders VALUES (?,'owner',?,?,?,'CREDITED')");
  const credit = db.prepare("INSERT INTO alipay_credits VALUES (?,?,'owner',?,?)");
  for (const [id,amount,created,settled] of [['from-old-order',123,historic,today],['future-credit',456,today,now+1]]) {
    order.run(id,amount,created,created+1000);
    credit.run(id,'trade-'+id,amount,settled);
  }
  db.exec("INSERT INTO admin_daily_failures VALUES ('2024-02-28','download',2),('2024-02-29','download',3),('2024-03-30','apimart',4)");

  const single = await overview('period=day');
  assert.deepEqual([single.dayDate, single.today, single.grain], ['2024-03-30','2024-03-30','hour']);
  assert.deepEqual(single.trend.map(hour => [hour.day,hour.total]), [['00',1],['01',1]]);
  assert.deepEqual([single.jobCount, single.metrics.failedJobs, single.orderCount, single.metrics.creditedFen], [2,1,1,123]);
  assert.deepEqual(single.recentJobs.map(job=>job.id),['last-image','midnight-image']);
  assert.deepEqual([single.metrics.queueDepth,single.metrics.activeJobs,single.metrics.merchantCount], [1,1,1]);
  const leapDay = await overview('period=day&date=2024-02-29');
  assert.equal(leapDay.trend.length,24);
  assert.deepEqual([leapDay.trend[0].day,leapDay.trend[0].ready,leapDay.trend[23].day], ['00',1,'23']);
  assert.equal(leapDay.dayDate,'2024-02-29');
  assert.deepEqual([leapDay.metrics.reviewRejected, leapDay.metrics.videoP95Ms], [1,month-(half-1)]);
  const monthly = await overview('period=1m');
  assert.equal(monthly.grain,'day');
  assert.deepEqual([monthly.trend[0].day, monthly.trend.at(-1).day], ['2024-02-29','2024-03-30']);
  assert.deepEqual([monthly.jobCount,monthly.orderCount,monthly.metrics.creditedFen,monthly.health.downloadFailures,monthly.health.upstreamErrors], [3,2,123,3,4]);
  const six = await overview('period=6m');
  assert.deepEqual([six.grain,six.trend[0].day,six.trend.at(-1).day,six.jobCount,six.health.downloadFailures], ['month','2023-09','2024-03',5,5]);
  const all = await overview('period=all');
  assert.deepEqual([all.grain,all.trend[0].day,all.trend.at(-1).day,all.jobCount,all.orderCount,all.metrics.creditedFen], ['year','2018','2024',7,4,123]);
  for (const invalid of ['period=week','period=day&date=2025-02-29','date=2024-02-01','period=7d&date=2024-02-01','period=day&date=2024-03-31']) {
    assert.equal((await query(invalid)).status,400,invalid);
  }
});

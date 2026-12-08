const express = require('express');
const { statSync } = require('node:fs');
const { join } = require('node:path');
const { findTemplate } = require('./templates');
const { createOperationsHealth } = require('./admin-health');
const { periodWindow, shanghaiDate, timeFormats, trendGrain, fillTrend } = require('./admin-period');

const PAGE_SIZE = 20;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const REVIEW_REJECTED = '内容未通过审核，请检查图片或脚本后再提交。';
const ACTION_NAMES = {
  review: '任务复核', support: '订单售后', reconcile: '对账跟进', 'job.fail': '终止任务并退还积分', 'service.resume': '恢复受理', 'service.pause': '暂停受理',
  'delivery.hold': '暂停成片交付', 'delivery.release': '恢复成片交付', 'staff.create': '新增后台账号', 'staff.update': '修改后台账号',
  'provider.update': '更新供应商配置', 'user.ban': '封禁用户', 'user.unban': '解封用户', 'membership.grant': '开通会员',
  'membership.revoke': '撤销会员', 'points.credit': '增加积分', 'points.debit': '扣减积分', 'contact.reveal': '查看用户联系方式',
  'account.delete': '用户注销账号', 'feedback.resolve': '处理用户反馈',
};
const caseActions = { job: 'review', order: 'support', reconciliation: 'reconcile' };
const fail = (res, status, message) => res.status(status).json({ message });

function containsPrivateMaterial(text) {
  return /https?:\/\/[^\s<>]*\?[^\s<>]+|data:(?:image|video|audio)\/|\bBearer\s+[A-Za-z0-9._~+\/-]+=*|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text);
}

// Optional payment tables are created by the payment integration only when enabled.
// Read historical rows even when collection has since been disabled.
function sources(db, health) {
  const exists = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const usage = exists('wallet_usage');
  const pointsUsage = exists('points_usage');
  const alipay = exists('alipay_orders');
  const credits = exists('alipay_credits');
  const commerce = exists('commerce_orders');
  const checkoutCreated = db.prepare('PRAGMA table_info(checkout_orders)').all().some(column => column.name === 'created');
  const latestCase = type => {
    const own = `(a.target_type='${type}' AND a.target_id=r.id AND a.action='${caseActions[type]}')`;
    const related = type === 'order' ? " OR (a.target_type='reconciliation' AND a.target_id='payment:'||r.id AND a.action='reconcile')" :
      type === 'reconciliation' ? " OR (r.kind='payment' AND a.target_type='order' AND a.target_id=r.reference AND a.action='support')" : '';
    return `(SELECT json_extract(a.details,'$.status') FROM admin_audit a WHERE ${own}${related} ORDER BY a.id DESC LIMIT 1)`;
  };
  const missingBilling = [usage ? 'u.amount_fen IS NULL' : null, pointsUsage ? 'pu.points IS NULL' : null].filter(Boolean).join(' AND ');
  const jobs = `SELECT r.*, COALESCE(NULLIF(r.shop,''),s.name,'') AS storeName,
    ${usage ? 'u.amount_fen' : 'NULL'} AS amountFen,
    ${pointsUsage ? 'pu.points' : 'NULL'} AS pointsCost,
    ${missingBilling ? `CASE WHEN (${missingBilling}) THEN 'unmetered' WHEN r.state='READY' THEN 'spent'
      WHEN r.state='FAILED' THEN 'released' ELSE 'held' END` : "'unmetered'"} AS feeState,
    ${latestCase('job')} AS caseStatus,
    ${exists('admin_video_delivery') ? "CASE WHEN r.kind='video' THEN coalesce((SELECT held FROM admin_video_delivery WHERE job=r.id),0) ELSE 0 END" : '0'} AS deliveryHeld FROM (
      SELECT id,owner,'video' AS kind,state,created,updated,deleted_at AS deletedAt,error,
        json_extract(data,'$.facts.shop') AS shop,
        COALESCE(NULLIF(concat_ws(' · ',NULLIF(json_extract(data,'$.facts.shop'),''),
          NULLIF(json_extract(data,'$.facts.dish'),'')),''), NULLIF(json_extract(data,'$.templateName'),''),'视频生成') AS title,
        json_extract(data,'$.templateName') AS templateName,json_extract(data,'$.templateId') AS templateId FROM
        (SELECT id,owner,state,created,updated,deleted_at,error,CASE WHEN json_valid(input) THEN input ELSE '{}' END AS data FROM jobs)
      UNION ALL
      SELECT id,owner,'image',state,created,NULL,NULL,error,NULL,
        CASE kind WHEN 'product' THEN '产品图生成' WHEN 'avatar' THEN '出镜形象生成'
        WHEN 'environment' THEN '环境图生成' ELSE '图片生成' END,NULL,NULL FROM image_requests
    ) r LEFT JOIN stores s ON s.owner=r.owner
    ${usage ? 'LEFT JOIN wallet_usage u ON u.target_id=r.id AND u.owner=r.owner AND u.kind=r.kind' : ''}
    ${pointsUsage ? 'LEFT JOIN points_usage pu ON pu.target_id=r.id AND pu.owner=r.owner AND pu.kind=r.kind' : ''}`;
  const orders = `SELECT r.*, COALESCE(s.name,'') AS storeName, ${latestCase('order')} AS caseStatus FROM (
    SELECT o.id,o.owner,'preview' AS kind,
      CASE WHEN j.id IS NOT NULL THEN 'COMPLETED' WHEN o.expires<=unixepoch('subsec')*1000 THEN 'EXPIRED' ELSE 'PENDING' END AS status,
      o.amount AS amountFen,${checkoutCreated ? 'o.created' : 'NULL'} AS created,o.expires,j.id AS jobId,NULL AS credited,NULL AS tradeNo,
      NULL AS creditOwner,NULL AS creditAmountFen,NULL AS skuTitle,NULL AS pointsGranted,NULL AS payChannel FROM checkout_orders o
      LEFT JOIN jobs j ON j.owner=o.owner AND j.request='checkout-'||o.id
    ${alipay ? `UNION ALL SELECT o.id,o.owner,'alipay',o.status,o.amount_fen,o.created,o.expires,NULL,
      ${credits ? 'c.credited,c.trade_no,c.owner,c.amount_fen' : 'NULL,NULL,NULL,NULL'},NULL,NULL,NULL FROM alipay_orders o
      ${credits ? 'LEFT JOIN alipay_credits c ON c.order_id=o.id' : ''}` : ''}
    ${commerce ? `UNION ALL SELECT c.id,c.owner,'commerce_'||c.kind,c.status,c.amount_fen,c.created,c.created+1800000,NULL,
      c.paid_at,c.sku_id,CASE WHEN c.status='PAID' THEN c.owner ELSE NULL END,
      CASE WHEN c.status='PAID' THEN c.amount_fen ELSE NULL END,c.title,c.points_granted,c.channel FROM commerce_orders c` : ''}
    ) r LEFT JOIN stores s ON s.owner=r.owner`;
  const owners = ['stores','products','assets','jobs','image_requests','checkout_orders','studio_drafts','studio_settings',
    'saved_avatars','saved_templates','avatar_profiles',...(alipay ? ['alipay_orders'] : []),
    ...(commerce ? ['commerce_orders'] : []),...(pointsUsage ? ['points_usage'] : [])]
    .map(table => 'SELECT owner FROM ' + table).join(' UNION ');
  const inferredShop = `(SELECT shop FROM (SELECT CASE WHEN json_valid(j.input) THEN
    CASE WHEN json_type(j.input,'$.facts.shop')='text' THEN NULLIF(trim(json_extract(j.input,'$.facts.shop')),'') END END AS shop
    FROM jobs j WHERE j.owner=r.owner AND j.deleted_at IS NULL ORDER BY j.created DESC,j.id DESC) WHERE shop IS NOT NULL LIMIT 1)`;
  const merchants = `SELECT r.owner,COALESCE(NULLIF(trim(s.name),''),${inferredShop},'') AS storeName,
    NULLIF(trim(s.name),'') IS NOT NULL AS hasProfileName,COALESCE(s.address,'') AS address,
    (SELECT count(*) FROM jobs j WHERE j.owner=r.owner) +
    (SELECT count(*) FROM image_requests i WHERE i.owner=r.owner) AS jobCount,
    (SELECT count(*) FROM products p WHERE p.owner=r.owner) AS productCount
    FROM (${owners}) r LEFT JOIN stores s ON s.owner=r.owner`;
  const reconciliation = health.entries ? `SELECT r.*, ${latestCase('reconciliation')} AS caseStatus FROM (${health.entries}) r`
    : `SELECT NULL AS id,NULL AS reference,NULL AS kind,NULL AS reason,NULL AS owner,NULL AS creditOwner,NULL AS tradeNo,
       NULL AS observed,NULL AS credited,NULL AS pointsCost,NULL AS caseStatus WHERE 0`;
  const orderDates = 'SELECT ' + (checkoutCreated ? 'created' : 'NULL AS created') + ' FROM checkout_orders' +
    (alipay ? ' UNION ALL SELECT created FROM alipay_orders' : '') +
    (commerce ? ' UNION ALL SELECT created FROM commerce_orders' : '');
  return { jobs, orders, orderDates, merchants, credits, reconciliation };
}

const auditRows = `SELECT id,actor,actor_id AS actorId,role,action,target_type AS targetType,target_id AS targetId,
  reason,details,created FROM admin_audit`;
const unpackAudit = row => ({ ...row, actionLabel: ACTION_NAMES[row.action] || row.action, details: JSON.parse(row.details) });

function createAdminOperations({ db, transaction, requireWrite, requireAdministrator = requireWrite, jobPath, assetsPath }) {
  const router = express.Router();
  const health = createOperationsHealth(db);
  db.exec(`CREATE TABLE IF NOT EXISTS admin_audit (
    id INTEGER PRIMARY KEY, actor TEXT NOT NULL, role TEXT NOT NULL, action TEXT NOT NULL,
    target_type TEXT NOT NULL, target_id TEXT NOT NULL, reason TEXT NOT NULL, details TEXT NOT NULL,
    created INTEGER NOT NULL, request_id TEXT UNIQUE
  );
  CREATE INDEX IF NOT EXISTS admin_audit_target ON admin_audit(target_type,target_id,id DESC);
  CREATE INDEX IF NOT EXISTS jobs_global_recent ON jobs(created DESC,id DESC);
  CREATE INDEX IF NOT EXISTS image_global_recent ON image_requests(created DESC,id DESC);`);
  if (!db.prepare('PRAGMA table_info(admin_audit)').all().some(column => column.name === 'actor_id')) {
    db.exec('ALTER TABLE admin_audit ADD COLUMN actor_id TEXT');
  }
  const insertAudit = db.prepare(`INSERT INTO admin_audit
    (actor,actor_id,role,action,target_type,target_id,reason,details,created,request_id) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  function recordAudit(actor, action, targetType, targetId, reason, details = {}, requestId = null) {
    if (containsPrivateMaterial(reason)) throw new Error('Private material is not allowed in audit notes');
    insertAudit.run(actor.name, actor.id ?? null, actor.role, action, targetType, targetId, reason, JSON.stringify(details), Date.now(), requestId);
  }
  const source = sources(db, health);
  const findJob = db.prepare(`SELECT * FROM (${source.jobs}) WHERE id=?`);
  const findOrder = db.prepare(`SELECT * FROM (${source.orders}) WHERE id=?`);
  const byReference = db.prepare(`SELECT * FROM (${source.reconciliation}) WHERE kind=? AND reference=?`);
  const findFinance = { get(id) {
    const separator = id.indexOf(':');
    return separator < 1 ? null : byReference.get(id.slice(0, separator), id.slice(separator + 1));
  } };
  const lookup = { job: findJob, order: findOrder, reconciliation: findFinance };
  function caseTargets(type,id) {
    if (type === 'order') return [type,id,'reconciliation','payment:'+id];
    if (type === 'reconciliation' && id.startsWith('payment:')) return [type,id,'order',id.slice(8)];
    return [type,id,null,null];
  }
  const eitherTarget = '((target_type=? AND target_id=?) OR (target_type=? AND target_id=?))';
  const caseRevision = db.prepare("SELECT coalesce(max(id),0) AS version FROM admin_audit WHERE action IN ('review','support','reconcile') AND "+eitherTarget);
  const imageExists = db.prepare('SELECT 1 FROM assets WHERE id=? AND owner=? AND generated=1');
  function mediaFor(job) {
    if (job.deletedAt != null || !UUID.test(job.id)) return null;
    let path;
    if (job.kind === 'video' && jobPath && (['READY','REVIEW'].includes(job.state) ||
        (job.state === 'FAILED' && job.error === REVIEW_REJECTED))) {
      path = join(jobPath(job.id), 'output.mp4');
    } else if (job.kind === 'image' && job.state === 'READY' && assetsPath && imageExists.get(job.id, job.owner)) {
      path = assetsPath(job.id);
    }
    return path && statSync(path, { throwIfNoEntry: false })?.isFile() ? path : null;
  }
  const history = db.prepare(`${auditRows} WHERE ${eitherTarget} ORDER BY id DESC LIMIT 100`);
  const rawJobMeta = db.prepare('SELECT provider_id AS providerId, input FROM jobs WHERE id=?');
  function readDetail(type, id) {
    const item = lookup[type].get(id);
    if (!item) return null;
    if (type === 'job') {
      item.templateName ||= findTemplate(item.templateId)?.name || null;
      item.mediaPath = mediaFor(item) ? '/api/admin/jobs/' + encodeURIComponent(id) + '/media' : null;
      if (item.kind === 'video') {
        const meta = rawJobMeta.get(id);
        item.providerId = meta?.providerId || null;
        if (meta?.input) {
          try {
            const parsed = JSON.parse(meta.input);
            item.aspectRatio = parsed.aspectRatio || null;
            const script = parsed.templateCopy || parsed.storyboard ||
              (Array.isArray(parsed.lines) ? parsed.lines.filter(Boolean).join(' / ') : '');
            if (script) item.scriptPreview = String(script).slice(0, 400);
          } catch {}
        }
      } else {
        const imgRow = db.prepare('SELECT provider_task AS providerTask FROM image_requests WHERE id=?').get(id);
        item.providerId = imgRow?.providerTask || null;
      }
    }
    if (type === 'order' && item.kind === 'alipay') item.reconciliationReason = byReference.get('payment', id)?.reason ?? null;
    const targets = caseTargets(type,id);
    return { item, version: caseRevision.get(...targets).version, history: history.all(...targets).map(unpackAudit) };
  }
  function addTimeFilter(where, args, column, timeWindow, includeUndated = false) {
    if (!timeWindow) return;
    if (timeWindow.start !== null) {
      where.push(column + '>=?');
      args.push(timeWindow.start);
    }
    where.push(includeUndated && timeWindow.start === null
      ? '(' + column + '<? OR ' + column + ' IS NULL)' : column + '<?');
    args.push(timeWindow.end);
  }
  // Page IDs through the recent/owner indexes before loading the full job data.
  function indexedJobs(query, status, limit, offset, timeWindow = null) {
    const parts = ['jobs','image_requests'].map(table => {
      const where = [];
      const args = [];
      addTimeFilter(where, args, 'created', timeWindow);
      if (query) { where.push('(id=? OR owner=?)'); args.push(query, query); }
      if (status === 'ACTIVE') where.push("state NOT IN ('READY','FAILED')");
      else if (status) { where.push('state=?'); args.push(status); }
      const from = ' FROM ' + table + (where.length ? ' WHERE ' + where.join(' AND ') : '');
      return { from, args };
    });
    const total = parts.reduce((sum, part) => sum + db.prepare('SELECT count(*) AS n' + part.from).get(...part.args).n, 0);
    const keys = parts.map(part => 'SELECT id,created' + part.from).join(' UNION ALL ');
    const ids = db.prepare(keys + ' ORDER BY created DESC,id DESC LIMIT ? OFFSET ?')
      .all(...parts.flatMap(part => part.args), limit, offset);
    return { total, items: ids.map(row => findJob.get(row.id)) };
  }

  const lists = {
    jobs: { sql: source.jobs, fields: ['id','owner','storeName','title'], sort: 'created DESC,id DESC', state: 'state',
      statuses: ['ACTIVE','QUEUED','PREPARING','VOICE','AVATAR','RENDER','REVIEW','WORKING','READY','FAILED'] },
    orders: { sql: source.orders, fields: ['id','owner','creditOwner','storeName','jobId','tradeNo','skuTitle'], sort: 'coalesce(created,expires) DESC,id DESC', state: 'status',
      statuses: ['PENDING','CREDITED','PAID','CLOSED','EXPIRED','COMPLETED'] },
    merchants: { sql: source.merchants, fields: ['owner','storeName','address'], sort: 'jobCount DESC,storeName,owner' },
    audit: { sql: auditRows, fields: ['actor','actorId','action','targetId','reason','role'], sort: 'id DESC' },
    reconciliation: { sql: source.reconciliation, fields: ['reference','owner','creditOwner','tradeNo'], sort: 'observed DESC,id DESC' },
  };
  for (const [name, list] of Object.entries(lists)) {
    router.get('/' + name, (req, res) => {
      const { q = '', status = '', caseStatus = '', page = '1', delivery = '', kind = '', scope = '', issue = '' } = req.query;
      const { period, date } = req.query;
      const timeWindow = period === undefined ? null : periodWindow(period, Date.now(), date);
      if ((date !== undefined && period !== 'day') ||
          (period !== undefined && (!timeWindow || !(name === 'jobs' || name === 'orders' || (name === 'reconciliation' && scope === 'credits'))))) {
        return fail(res, 400, '统计时段或查询日期无效。');
      }
      if (typeof q !== 'string' || q.length > 160 || typeof page !== 'string' || !/^[1-9]\d{0,6}$/.test(page) ||
          (status !== '' && !list.statuses?.includes(status)) ||
          (caseStatus !== '' && ((!list.state && name !== 'reconciliation') || !['open','resolved'].includes(caseStatus))) ||
          (delivery !== '' && (name !== 'jobs' || delivery !== 'held')) ||
          (kind !== '' && (name !== 'reconciliation' || !['payment','usage'].includes(kind))) ||
          (scope !== '' && (name !== 'reconciliation' || scope !== 'credits')) ||
          (issue !== '' && (name !== 'reconciliation' || !['expiredPending','creditMismatch','missingCredit','orphanCredit','unmatchedUsage'].includes(issue)))) {
        return fail(res, 400, '搜索条件无效。');
      }
      const offset = (Number(page) - 1) * PAGE_SIZE;
      if (name === 'jobs' && !caseStatus && !delivery && (!q.trim() || UUID.test(q.trim()) || /^[a-f0-9]{64}$/i.test(q.trim()))) {
        return res.json({ ...indexedJobs(q.trim().toLowerCase(), status, PAGE_SIZE, offset, timeWindow), page: Number(page), pageSize: PAGE_SIZE });
      }
      const conditions = [];
      const params = [];
      addTimeFilter(conditions, params, name === 'reconciliation' ? 'credited' : 'created', timeWindow, name === 'orders');
      if (q.trim()) {
        const search = list.fields.map(field => `instr(lower(${field}),lower(?))>0`);
        params.push(...list.fields.map(() => q.trim()));
        if (name === 'audit') {
          const actions = Object.keys(ACTION_NAMES).filter(action => ACTION_NAMES[action].includes(q.trim()));
          if (actions.length) { search.push('action IN (' + actions.map(() => '?').join(',') + ')'); params.push(...actions); }
        }
        conditions.push('(' + search.join(' OR ') + ')');
      }
      if (status === 'ACTIVE') conditions.push("state NOT IN ('READY','FAILED')");
      else if (status) { conditions.push(list.state + '=?'); params.push(status); }
      if (caseStatus) { conditions.push('caseStatus=?'); params.push(caseStatus); }
      if (delivery) conditions.push('deliveryHeld=1');
      if (name === 'reconciliation') {
        conditions.push(scope === 'credits' ? 'credited IS NOT NULL' : 'reason IS NOT NULL');
        if (kind) { conditions.push('kind=?'); params.push(kind); }
        if (issue) { conditions.push('reason=?'); params.push(issue); }
      }
      const from = ` FROM (${list.sql})` + (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '');
      const total = db.prepare('SELECT COUNT(*) AS n' + from).get(...params).n;
      const sort = name === 'reconciliation' && scope === 'credits' ? 'credited DESC,id DESC' : list.sort;
      const rows = db.prepare('SELECT *' + from + ' ORDER BY ' + sort + ' LIMIT ? OFFSET ?')
        .all(...params, PAGE_SIZE, offset);
      let items = rows;
      if (name === 'audit') items = rows.map(unpackAudit);
      if (name === 'merchants') {
        items = rows.map(({ hasProfileName, ...row }) => ({
          ...row, nameSource: row.storeName ? (hasProfileName ? 'profile' : 'job') : null,
        }));
      }
      res.json({ items, total, page: Number(page), pageSize: PAGE_SIZE,
        ...(name === 'reconciliation' ? { ledgerSources: health.ledgerSources } : {}) });
    });
  }
  const workloads = 'SELECT state,created FROM jobs UNION ALL SELECT state,created FROM image_requests';
  const firstJob = db.prepare(`SELECT min(first) AS first FROM (
    SELECT min(created) AS first FROM jobs WHERE created<? UNION ALL SELECT min(created) FROM image_requests WHERE created<?)`);
  const jobBuckets = db.prepare(`SELECT strftime(?,created/1000.0,'unixepoch','+8 hours') AS day,
    count(*) AS total,count(*) FILTER (WHERE state='READY') AS ready,count(*) FILTER (WHERE state='FAILED') AS failed
    FROM (${workloads}) WHERE created>=? AND created<? GROUP BY day`);
  const latency = db.prepare(`WITH timings AS (SELECT updated-created AS ms,
    row_number() OVER (ORDER BY updated-created) AS pos,count(*) OVER () AS n FROM jobs
    WHERE state IN ('READY','FAILED') AND updated>=? AND updated<? AND updated>=created)
    SELECT ms FROM timings WHERE pos=(95*n+99)/100`);
  router.get('/overview', (req, res) => {
    const now = Date.now();
    const { period, date } = req.query;
    const legacy = period === undefined;
    const range = periodWindow(legacy ? '7d' : period, now, date);
    if (!range) return fail(res, 400, '统计时段或日期无效。');
    const first = range.start ?? firstJob.get(range.end, range.end).first;
    const grain = trendGrain(period, first, range.end);
    const lower = range.start ?? Number.MIN_SAFE_INTEGER;
    const buckets = jobBuckets.all(timeFormats[grain], lower, range.end);
    const trend = fillTrend(buckets, grain, first, range.end);
    const bounds = legacy ? [] : [lower, range.end];
    const createdWhere = legacy ? '' : ' WHERE created>=? AND created<?';
    const orderWhere = !legacy && range.start == null ? createdWhere + ' OR created IS NULL' : createdWhere;
    const orders = db.prepare('SELECT count(*) AS n FROM (' + source.orderDates + ')' + orderWhere).get(...bounds);
    const credited = source.credits && db.prepare('SELECT coalesce(sum(amount_fen),0) AS n FROM alipay_credits' +
      (legacy ? '' : ' WHERE credited>=? AND credited<?')).get(...bounds);
    const counts = legacy ? db.prepare(`SELECT count(*) AS total,count(*) FILTER (WHERE state='FAILED') AS failed FROM (${workloads})`).get() :
      buckets.reduce((sum, b) => ({total:sum.total+b.total, failed:sum.failed+b.failed}), {total:0,failed:0});
    const active = db.prepare(`SELECT count(*) AS n FROM (${workloads}) WHERE state NOT IN ('READY','FAILED') AND created<?`).get(now+1);
    const metrics = {
      merchantCount: db.prepare(`SELECT count(*) AS n FROM (${source.merchants})`).get().n,
      activeJobs:active.n, failedJobs:counts.failed,
      creditedFen: credited ? credited.n : null,
      queueDepth: db.prepare("SELECT count(*) AS n FROM jobs WHERE state='QUEUED' AND created<?").get(now+1).n,
      reviewRejected: db.prepare("SELECT count(*) AS n FROM jobs WHERE state='FAILED' AND error=?" +
        (legacy ? '' : ' AND updated>=? AND updated<?')).get(REVIEW_REJECTED, ...bounds).n,
      videoP95Ms: latency.get(lower, range.end)?.ms ?? null,
    };
    const hasCommerce = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='commerce_orders'").get());
    const commerceSummary = hasCommerce ? db.prepare(
      "SELECT coalesce(sum(amount_fen),0) AS paidFen, coalesce(sum(points_granted),0) AS pointsGranted, count(*) AS paidCount FROM commerce_orders WHERE status='PAID'" +
      (legacy ? '' : ' AND coalesce(paid_at,created)>=? AND coalesce(paid_at,created)<?'),
    ).get(...bounds) : null;
    res.json({ ...(legacy ? {} : {period, grain, today:shanghaiDate(now), ...(period==='day' ? {dayDate:shanghaiDate(range.start)} : {})}),
      metrics, health: health.snapshot(legacy ? undefined : range), trend, jobCount: counts.total, orderCount: orders.n,
      ...(commerceSummary ? { commerceSummary } : {}),
      recentJobs: indexedJobs('', '', 6, 0, legacy ? null : range).items });
  });

  router.get('/jobs/:id/media', (req, res, next) => {
    const job = findJob.get(req.params.id);
    const path = job && mediaFor(job);
    if (!path) return fail(res, 404, '没有可复核的成品文件。');
    res.set('Cache-Control', 'private, no-store');
    res.sendFile(path, { cacheControl: false, dotfiles: 'allow' }, err => { if (err) next(err); });
  });

  const previousRequest = db.prepare('SELECT actor,actor_id,role,action,target_type,target_id,reason,details FROM admin_audit WHERE request_id=?');
  for (const [type, section, action] of [['job','jobs','review'], ['order','orders','support'], ['reconciliation','reconciliation','reconcile']]) {
    const path = '/' + section + '/:id';
    router.get(path, (req, res) => {
      const detail = readDetail(type, req.params.id);
      return detail ? res.json(detail) : fail(res, 404, '记录不存在。');
    });
    router.post(path + '/' + action, requireWrite, (req, res) => {
      const { status, reason, requestId, version = 0, externalRefundReference = '' } = req.body || {};
      if (typeof externalRefundReference !== 'string' ||
          (externalRefundReference && (type === 'job' || !/^[a-zA-Z0-9._-]{1,100}$/.test(externalRefundReference)))) {
        return fail(res, 400, '外部退款参考号限 1–100 位字母、数字、点、下划线或连字符。');
      }
      if (!['open','resolved'].includes(status) || typeof reason !== 'string' ||
          !reason.trim() || reason.trim().length > 500 || typeof requestId !== 'string' || !UUID.test(requestId) ||
          !Number.isSafeInteger(version) || version < 0) {
        return fail(res, 400, '请选择处理状态并填写 1–500 字的处理记录。');
      }
      const id = req.params.id;
      const note = reason.trim();
      if (containsPrivateMaterial(note)) return fail(res, 400, '请移除凭据、带参数的链接或内嵌素材后再提交。');
      const key = requestId.toLowerCase();
      const result = transaction(() => {
        const item = lookup[type].get(id);
        if (!item) return 404;
        if (externalRefundReference && (item.kind === 'preview' || item.kind === 'usage')) return 400;
        const prior = previousRequest.get(key);
        if (prior) {
          const sameActor = prior.actor_id || req.admin.id ? prior.actor_id === req.admin.id : prior.actor === req.admin.name && prior.role === req.admin.role;
          const details = JSON.parse(prior.details);
          return sameActor && prior.action === action && prior.target_type === type && prior.target_id === id &&
            prior.reason === note && details.status === status && (details.externalRefundReference || '') === externalRefundReference ? 200 : 409;
        }
        const currentVersion = caseRevision.get(...caseTargets(type,id)).version;
        if (version !== currentVersion) return 412;
        if (type === 'reconciliation' && !item.reason && !currentVersion) return 400;
        recordAudit(req.admin, action, type, id, note, { status, ...(externalRefundReference ? { externalRefundReference } : {}) }, key);
        return 200;
      });
      if (result === 404) return fail(res, 404, '记录不存在。');
      if (result === 409) return fail(res, 409, '此操作编号已用于其他记录，请刷新后再提交。');
      if (result === 412) return res.status(409).json({ code: 'CASE_VERSION_CONFLICT', message: '他人已更新此记录，请核对最新历史后再提交。' });
      if (result === 400) return fail(res, 400, '此记录不支持本次资金跟进操作。');
      return res.json(readDetail(type, id));
    });
  }
  router.post('/jobs/:id/fail', requireAdministrator, (req, res) => {
    const { reason, requestId } = req.body || {};
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500 ||
        typeof requestId !== 'string' || !UUID.test(requestId)) {
      return fail(res, 400, '请填写 1–500 字的终止与退分原因。');
    }
    const id = req.params.id;
    const note = reason.trim();
    if (containsPrivateMaterial(note)) return fail(res, 400, '请移除凭据、带参数的链接或内嵌素材后再提交。');
    const key = requestId.toLowerCase();
    const outcome = transaction(() => {
      const prior = previousRequest.get(key);
      if (prior) {
        return prior.action === 'job.fail' && prior.target_type === 'job' && prior.target_id === id && prior.reason === note ? 200 : 409;
      }
      const item = findJob.get(id);
      if (!item) return 404;
      if (['READY', 'FAILED'].includes(item.state)) return 409;
      const now = Date.now();
      const errMsg = '管理员已终止该任务，冻结积分已退还。';
      if (item.kind === 'image') {
        db.prepare("UPDATE image_requests SET state='FAILED', error=? WHERE id=? AND state NOT IN ('READY','FAILED')").run(errMsg, id);
      } else {
        db.prepare("UPDATE jobs SET state='FAILED', error=?, updated=? WHERE id=? AND state NOT IN ('READY','FAILED')").run(errMsg, now, id);
      }
      recordAudit(req.admin, 'job.fail', 'job', id, note, { previousState: item.state, kind: item.kind }, key);
      return 200;
    });
    if (outcome === 404) return fail(res, 404, '任务不存在。');
    if (outcome === 409) return fail(res, 409, '该任务已结束或请求编号冲突，请刷新后核对。');
    return res.json(readDetail('job', id));
  });

  return { router, recordAudit, health };
}

module.exports = { createAdminOperations, containsPrivateMaterial };

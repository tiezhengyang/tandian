const express = require('express');
const { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } = require('node:crypto');
const { containsPrivateMaterial } = require('./admin-operations');

const plans = Object.freeze({
  monthly: { label: '标准月卡', months: 1, points: 300 },
  quarterly: { label: '成长季卡', months: 3, points: 1000 },
  yearly: { label: '旗舰年卡', months: 12, points: 4500 },
});
const pageSize = 20;
const phonePattern = /^1[3-9]\d{9}$/;
const embeddedPhone = /(?:^|[^\d])1[3-9]\d{9}(?!\d)/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validDocument = /^[\p{L}\p{N}._/-]{1,80}$/u;
const jsonError = (res, status, message) => res.status(status).json({ message });
const goodReason = reason => typeof reason === 'string' && reason.trim() && reason.trim().length <= 200 &&
  !containsPrivateMaterial(reason) && !embeddedPhone.test(reason);
const isPage = value => typeof value === 'string' && /^[1-9]\d{0,6}$/.test(value);
const accountActions = new Set(['user.ban','user.unban','membership.grant','membership.revoke','points.credit','points.debit']);
const chinaOffset = 8 * 3600000;

function endOfTerm(start, months) {
  const local = new Date(start + chinaOffset);
  const day = local.getUTCDate();
  local.setUTCDate(1);
  local.setUTCMonth(local.getUTCMonth() + months);
  const last = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth()+1, 0)).getUTCDate();
  local.setUTCDate(Math.min(day, last));
  return local.getTime() - chinaOffset;
}

function createAdminUsers({ db, transaction, recordAudit, requireAdministrator, requireWrite = requireAdministrator, secret, pointsUsage = null }) {
  const adminRouter = express.Router();
  const accountRouter = express.Router();
  const key = hkdfSync('sha256', secret, '', 'tandian/account-contact/v1', 32);
  function encrypt(owner, phone) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(owner));
    const bytes = Buffer.concat([cipher.update(phone, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
  }
  function decrypt(owner, stored) {
    const bytes = Buffer.from(stored);
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12));
    cipher.setAuthTag(bytes.subarray(12,28));
    cipher.setAAD(Buffer.from(owner));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS managed_users (
      owner TEXT PRIMARY KEY, first_login INTEGER, last_login INTEGER, banned INTEGER NOT NULL DEFAULT 0 CHECK(banned IN(0,1)),
      version INTEGER NOT NULL DEFAULT 0, member_plan TEXT, member_until INTEGER,
      contact_cipher BLOB, contact_mask TEXT, contact_changed INTEGER, contact_version INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS user_admin_documents (
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL REFERENCES managed_users(owner), action TEXT NOT NULL,
      reference TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, reason TEXT NOT NULL,
      actor TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(owner,action,reference)
    );
    CREATE INDEX IF NOT EXISTS user_documents_recent ON user_admin_documents(owner,id DESC);
    CREATE TABLE IF NOT EXISTS user_document_requests (
      request_id TEXT PRIMARY KEY, document INTEGER NOT NULL REFERENCES user_admin_documents(id)
    );
    INSERT OR IGNORE INTO user_document_requests(request_id,document) SELECT request_id,id FROM user_admin_documents;
    CREATE TABLE IF NOT EXISTS user_point_entries (
      document INTEGER PRIMARY KEY REFERENCES user_admin_documents(id), owner TEXT NOT NULL REFERENCES managed_users(owner),
      delta INTEGER NOT NULL CHECK(delta!=0), balance INTEGER NOT NULL CHECK(balance>=0)
    );
    CREATE INDEX IF NOT EXISTS user_points_recent ON user_point_entries(owner,document DESC);
    CREATE TABLE IF NOT EXISTS user_membership_entries (
      document INTEGER PRIMARY KEY REFERENCES user_admin_documents(id), owner TEXT NOT NULL REFERENCES managed_users(owner),
      plan TEXT NOT NULL, previous_until INTEGER, next_until INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_contact_consents (
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL REFERENCES managed_users(owner), action TEXT NOT NULL,
      source TEXT NOT NULL, policy TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_feedback (
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL REFERENCES managed_users(owner),
      category TEXT NOT NULL, message TEXT NOT NULL, created INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', admin_note TEXT, resolved_at INTEGER, resolved_by TEXT
    );
  `);
  const hasUserCol = col => db.prepare('PRAGMA table_info(managed_users)').all().some(c => c.name === col);
  if (!hasUserCol('contact_verified')) db.exec('ALTER TABLE managed_users ADD COLUMN contact_verified INTEGER NOT NULL DEFAULT 0');
  const hasFbCol = col => db.prepare('PRAGMA table_info(user_feedback)').all().some(c => c.name === col);
  if (!hasFbCol('status')) db.exec("ALTER TABLE user_feedback ADD COLUMN status TEXT NOT NULL DEFAULT 'open'");
  if (!hasFbCol('admin_note')) db.exec('ALTER TABLE user_feedback ADD COLUMN admin_note TEXT');
  if (!hasFbCol('resolved_at')) db.exec('ALTER TABLE user_feedback ADD COLUMN resolved_at INTEGER');
  if (!hasFbCol('resolved_by')) db.exec('ALTER TABLE user_feedback ADD COLUMN resolved_by TEXT');
  const tables = ['stores','products','assets','jobs','image_requests','checkout_orders','studio_drafts','studio_settings',
    'saved_avatars','saved_templates','avatar_profiles','alipay_orders','alipay_credits','wallet_usage','points_usage','commerce_orders'];
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  const historical = tables.filter(table=>exists.get(table)).map(table=>'SELECT owner FROM '+table);
  if (historical.length) db.exec('INSERT OR IGNORE INTO managed_users(owner) '+historical.join(' UNION '));
  const record = db.prepare(`INSERT INTO managed_users(owner,first_login,last_login) VALUES (?,?,?)
    ON CONFLICT(owner) DO UPDATE SET first_login=coalesce(managed_users.first_login,excluded.first_login),last_login=excluded.last_login`);
  const ensure = db.prepare('INSERT OR IGNORE INTO managed_users(owner) VALUES (?)');
  const banned = db.prepare('SELECT banned FROM managed_users WHERE owner=?');
  const readPhone = db.prepare('SELECT contact_cipher FROM managed_users WHERE owner=?');
  const fields = `u.owner,u.first_login AS firstLogin,u.last_login AS lastLogin,u.banned,u.version,
    u.member_plan AS memberPlan,u.member_until AS memberUntil,u.contact_mask AS contactMasked,
    u.contact_changed AS contactChanged,u.contact_version AS contactVersion,u.contact_verified AS contactVerified,
    coalesce(nullif(s.name,''),(SELECT trim(json_extract(CASE WHEN json_valid(j.input) THEN j.input ELSE '{}' END,'$.facts.shop'))
      FROM jobs j WHERE j.owner=u.owner AND j.deleted_at IS NULL
      AND nullif(trim(json_extract(CASE WHEN json_valid(j.input) THEN j.input ELSE '{}' END,'$.facts.shop')),'') IS NOT NULL
      ORDER BY j.created DESC LIMIT 1),'') AS storeName,
    coalesce((SELECT p.balance FROM user_point_entries p WHERE p.owner=u.owner ORDER BY document DESC LIMIT 1),0) AS points`;
  const fromUsers = ' FROM managed_users u LEFT JOIN stores s ON s.owner=u.owner';
  const readUser = db.prepare('SELECT '+fields+fromUsers+' WHERE u.owner=?');
  function present(row) {
    if (!row) return null;
    const item={...row,banned:Boolean(row.banned),contactVerified:Boolean(row.contactVerified),memberActive:row.memberUntil>Date.now() && Object.hasOwn(plans,row.memberPlan)};
    const pointsState = pointsUsage ? pointsUsage.balance(row.owner) : { earnedPoints: row.points, availablePoints: row.points, heldPoints: 0, spentPoints: 0 };
    item.earnedPoints = pointsState.earnedPoints;
    item.heldPoints = pointsState.heldPoints;
    item.spentPoints = pointsState.spentPoints;
    if (pointsUsage) item.points = pointsState.availablePoints;
    item.memberLabel = item.memberPlan ? plans[item.memberPlan]?.label || null : null;
    item.contactSource = item.contactMasked ? (item.contactVerified ? '短信验证码登录已核验' : '本人在账户页填写，手机号未经验证') : null;
    return item;
  }
  const historyQuery = db.prepare(`SELECT d.id,d.action,d.reference,d.reason,d.actor,d.created,p.delta,p.balance,
    m.plan,m.previous_until AS previousUntil,m.next_until AS nextUntil FROM user_admin_documents d
    LEFT JOIN user_point_entries p ON p.document=d.id LEFT JOIN user_membership_entries m ON m.document=d.id
    WHERE d.owner=? ORDER BY d.id DESC LIMIT ? OFFSET ?`);
  const historySize = db.prepare('SELECT count(*) AS n FROM user_admin_documents WHERE owner=?');
  function history(owner,page=1) {
    return {items:historyQuery.all(owner,pageSize,(page-1)*pageSize),page,pageSize,total:historySize.get(owner).n};
  }
  function usageHistory(owner, limit = 20) {
    const items = [];
    if (exists.get('points_usage')) {
      const rows = db.prepare(`
        SELECT pu.target_id AS id, pu.kind, pu.points,
               COALESCE(j.state, i.state) AS state,
               COALESCE(j.created, i.created) AS created,
               j.input AS jobInput, i.kind AS imageKind
        FROM points_usage pu
        LEFT JOIN jobs j ON pu.kind='video' AND j.id=pu.target_id
        LEFT JOIN image_requests i ON pu.kind='image' AND i.id=pu.target_id
        WHERE pu.owner=? ORDER BY COALESCE(j.created, i.created) DESC LIMIT ?
      `).all(owner, limit);
      for (const r of rows) {
        let title = r.kind === 'image' ? (r.imageKind === 'avatar' ? 'AI 出镜形象生成' : 'AI 产品图生成') : 'AI 视频生成';
        if (r.jobInput) {
          try {
            const p = JSON.parse(r.jobInput);
            if (p?.facts?.shop || p?.facts?.dish) title = [p.facts.shop, p.facts.dish].filter(Boolean).join(' · ');
          } catch {}
        }
        items.push({ id: r.id, kind: r.kind, currency: 'points', amount: r.points, state: r.state || 'QUEUED', title, created: r.created });
      }
    }
    if (exists.get('wallet_usage')) {
      const rows = db.prepare(`
        SELECT wu.target_id AS id, wu.kind, wu.amount_fen AS amount,
               COALESCE(j.state, i.state) AS state,
               COALESCE(j.created, i.created) AS created,
               j.input AS jobInput, i.kind AS imageKind
        FROM wallet_usage wu
        LEFT JOIN jobs j ON wu.kind='video' AND j.id=wu.target_id
        LEFT JOIN image_requests i ON wu.kind='image' AND i.id=wu.target_id
        WHERE wu.owner=? ORDER BY COALESCE(j.created, i.created) DESC LIMIT ?
      `).all(owner, limit);
      for (const r of rows) {
        let title = r.kind === 'image' ? (r.imageKind === 'avatar' ? 'AI 出镜形象生成' : 'AI 产品图生成') : 'AI 视频生成';
        if (r.jobInput) {
          try {
            const p = JSON.parse(r.jobInput);
            if (p?.facts?.shop || p?.facts?.dish) title = [p.facts.shop, p.facts.dish].filter(Boolean).join(' · ');
          } catch {}
        }
        items.push({ id: r.id, kind: r.kind, currency: 'fen', amount: r.amount, state: r.state || 'QUEUED', title, created: r.created });
      }
    }
    return items.sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, limit);
  }
  const details = owner => ({ item:present(readUser.get(owner)), history:history(owner), usage:usageHistory(owner), plans });
  adminRouter.get('/users', (req,res)=>{
    const {q='',status='',page='1'}=req.query;
    const sensitiveQuery = typeof q==='string' && !/^[a-f\d]{64}$/i.test(q.trim()) && embeddedPhone.test(q);
    if (!isPage(page) || typeof q!=='string' || q.length>160 || sensitiveQuery ||
        !['','active','banned','member'].includes(status)) return jsonError(res,400,'搜索条件无效。手机号仅支持后四位。');
    const where=[], params=[];
    if (q.trim()) {
      const suffix=/^\d{4}$/.test(q.trim());
      where.push('(instr(lower(owner),lower(?))>0 OR instr(lower(storeName),lower(?))>0'+(suffix?' OR substr(contactMasked,-4)=?':'')+')');
      params.push(q.trim(),q.trim()); if (suffix) params.push(q.trim());
    }
    if (status==='banned' || status==='active') { where.push('banned=?'); params.push(Number(status==='banned')); }
    if (status==='member') {where.push('memberUntil>?');params.push(Date.now());}
    const filtered=' FROM (SELECT '+fields+fromUsers+')'+(where.length?' WHERE '+where.join(' AND '):'');
    const items=db.prepare('SELECT *'+filtered+' ORDER BY lastLogin DESC,owner LIMIT ? OFFSET ?')
      .all(...params,pageSize,(Number(page)-1)*pageSize).map(present);
    res.json({items,total:db.prepare('SELECT count(*) AS n'+filtered).get(...params).n,page:Number(page),pageSize});
  });
  adminRouter.get('/users/:owner', (req,res)=>{
    if (!banned.get(req.params.owner)) return jsonError(res,404,'没有找到该用户。');
    res.json(details(req.params.owner));
  });
  adminRouter.get('/users/:owner/history',(req,res)=>{
    const page=req.query.page || '1';
    if (!isPage(page)) return jsonError(res,400,'页码无效。');
    if (!banned.get(req.params.owner)) return jsonError(res,404,'没有找到该用户。');
    res.json(history(req.params.owner,Number(page)));
  });
  const oldRequest = db.prepare('SELECT d.id,d.fingerprint FROM user_document_requests r JOIN user_admin_documents d ON d.id=r.document WHERE r.request_id=?');
  const oldDocument = db.prepare('SELECT id,fingerprint FROM user_admin_documents WHERE owner=? AND action=? AND reference=?');
  const bindRequest = db.prepare('INSERT INTO user_document_requests VALUES (?,?)');
  const addDocument = db.prepare('INSERT INTO user_admin_documents(owner,action,reference,request_id,fingerprint,reason,actor,created) VALUES (?,?,?,?,?,?,?,?)');
  const addPoints = db.prepare('INSERT INTO user_point_entries(document,owner,delta,balance) VALUES (?,?,?,?)');
  const addMember = db.prepare('INSERT INTO user_membership_entries(document,owner,plan,previous_until,next_until) VALUES (?,?,?,?,?)');
  adminRouter.post('/users/:owner/actions',requireAdministrator,(req,res)=>{
    const {action,version,requestId,amount,plan}=req.body || {};
    const owner=req.params.owner;
    if (!accountActions.has(action) || !Number.isSafeInteger(version) || version<0 || typeof requestId!=='string' ||
        !uuid.test(requestId) || typeof req.body?.reference!=='string' || !validDocument.test(req.body.reference.trim()) ||
        embeddedPhone.test(req.body.reference) || !goodReason(req.body.reason)) {
      return jsonError(res,400,'请填写有效业务单号和 1–200 字原因。请移除联系方式、凭据和带参数的链接。');
    }
    const reference=req.body.reference.trim(),reason=req.body.reason.trim();
    const pointsAction=action.startsWith('points.'),grant=action==='membership.grant';
    if (pointsAction && !(Number.isSafeInteger(amount) && amount>0)) return jsonError(res,400,'积分须为正整数。');
    if (grant && (typeof plan!=='string' || !Object.hasOwn(plans,plan))) return jsonError(res,400,'请选择有效的会员套餐。');
    const fingerprint=createHash('sha256').update(JSON.stringify([owner,action,reference,reason,
      pointsAction?amount:null,grant?plan:null,req.admin.id || req.admin.name,req.admin.role])).digest('hex');
    const result=transaction(()=>{
      const user=readUser.get(owner), now=Date.now();
      if (!user) return [404,'没有找到该用户。'];
      const byRequest=oldRequest.get(requestId.toLowerCase()),byDocument=oldDocument.get(owner,action,reference);
      if (byRequest || byDocument) {
        if ([byRequest,byDocument].some(known=>known && known.fingerprint!==fingerprint)) return [409,'请求编号或业务单号已用于其他操作。'];
        if (!byRequest) bindRequest.run(requestId.toLowerCase(),byDocument.id);
        return null;
      }
      if (user.version!==version) return [409,'账户已更新，请刷新用户详情后复核。'];
      const active=user.memberUntil>now && user.memberPlan;
      if (action==='user.ban' && user.banned || action==='user.unban' && !user.banned) return [409,'账户已处于此状态。'];
      if (grant && active && user.memberPlan!==plan) return [409,'当前会员仍有效，可续同档或先单独撤销原会员。'];
      if (action==='membership.revoke' && !active) return [409,'当前没有有效会员。'];
      const delta=grant?plans[plan].points:pointsAction?(action==='points.credit'?amount:-amount):0;
      const after=user.points+delta;
      const availableAfter=(pointsUsage ? pointsUsage.balance(owner).availablePoints : user.points)+delta;
      if (!Number.isSafeInteger(after) || after<0 || availableAfter<0) return [409,'积分不足或余额超出可记录范围。'];
      const id=addDocument.run(owner,action,reference,requestId.toLowerCase(),fingerprint,reason,req.admin.name,now).lastInsertRowid;
      bindRequest.run(requestId.toLowerCase(),id);
      if (delta) addPoints.run(id,owner,delta,after);
      const extra={reference,version:version+1};
      if (delta) Object.assign(extra,{delta,balance:after});
      if (grant || action==='membership.revoke') {
        const nextUntil=grant?endOfTerm(active?user.memberUntil:now,plans[plan].months):now;
        const nextPlan=grant?plan:user.memberPlan;
        addMember.run(id,owner,nextPlan,user.memberUntil,nextUntil);
        db.prepare('UPDATE managed_users SET member_plan=?,member_until=? WHERE owner=?').run(nextPlan,nextUntil,owner);
        Object.assign(extra,{plan:nextPlan,previousUntil:user.memberUntil,nextUntil});
      }
      if (action==='user.ban' || action==='user.unban') db.prepare('UPDATE managed_users SET banned=? WHERE owner=?').run(Number(action==='user.ban'),owner);
      db.prepare('UPDATE managed_users SET version=version+1 WHERE owner=?').run(owner);
      recordAudit(req.admin,action,'user',owner,reason,extra);
      return null;
    });
    if (result) return jsonError(res,...result);
    res.json(details(owner));
  });
  adminRouter.post('/users/:owner/contact/reveal',requireAdministrator,(req,res)=>{
    const owner=req.params.owner, {reason,contactVersion}=req.body || {};
    if (!goodReason(reason) || !Number.isSafeInteger(contactVersion)) return jsonError(res,400,'请填写查看联系方式的业务原因。');
    const result=transaction(()=>{
      const row=readUser.get(owner);
      if (!row?.contactMasked) return {status:404,message:'用户未提供联系方式。'};
      if (row.contactVersion!==contactVersion) return {status:409,message:'用户已变更联系方式，请刷新后重新确认。'};
      const phone=decrypt(owner,readPhone.get(owner).contact_cipher);
      recordAudit(req.admin,'contact.reveal','user',owner,reason.trim(),{contactVersion});
      return {phone};
    });
    if (result.status) return jsonError(res,result.status,result.message);
    res.json(result);
  });
  const selfView = owner=>{
    const row=present(readUser.get(owner));
    return {owner:row.owner,points:row.points,earnedPoints:row.earnedPoints,heldPoints:row.heldPoints,spentPoints:row.spentPoints,
      memberActive:row.memberActive,memberPlan:row.memberPlan,memberLabel:row.memberLabel,memberUntil:row.memberUntil,
      contactMasked:row.contactMasked,contactVersion:row.contactVersion,contactSource:row.contactSource};
  };
  accountRouter.get('/account/benefits',(req,res)=>{ensure.run(req.owner);res.json(selfView(req.owner));});
  accountRouter.post('/account/contact',(req,res)=>{
    const {phone,consent,remove,contactVersion}=req.body || {};
    if (!Number.isSafeInteger(contactVersion) || contactVersion<0 ||
        (remove!==true && (consent!==true || typeof phone!=='string' || !phonePattern.test(phone)))) {
      return jsonError(res,400,'请自行填写有效手机号并明确授权保存，或选择撤回授权。');
    }
    const changed=transaction(()=>{
      ensure.run(req.owner);
      const row=readUser.get(req.owner);
      if (row.contactVersion!==contactVersion) return false;
      if (remove===true && !row.contactMasked) return true;
      const now=Date.now(), mask=remove===true?null:phone.slice(0,3)+'****'+phone.slice(-4);
      db.prepare('UPDATE managed_users SET contact_cipher=?,contact_mask=?,contact_changed=?,contact_verified=0,contact_version=contact_version+1 WHERE owner=?')
        .run(remove===true?null:encrypt(req.owner,phone),mask,now,req.owner);
      db.prepare('INSERT INTO user_contact_consents(owner,action,source,policy,created) VALUES (?,?,?,?,?)')
        .run(req.owner,remove===true?'revoke':'consent','account-self-service','support-contact-v1',now);
      return true;
    });
    if (!changed) return jsonError(res,409,'联系方式已变更，请刷新后重新确认。');
    res.json(selfView(req.owner));
  });
  accountRouter.get('/account/feedback',(req,res)=>{
    const items=db.prepare('SELECT id,category,message,created,status,admin_note AS adminNote,resolved_at AS resolvedAt FROM user_feedback WHERE owner=? ORDER BY id DESC LIMIT 20').all(req.owner);
    res.json({items});
  });
  accountRouter.post('/account/feedback',(req,res)=>{
    const {category='other',message}=req.body || {};
    const allowed=new Set(['bug','billing','template','other']);
    const clean=typeof message==='string'?message.trim():'';
    if (!allowed.has(category) || !clean || [...clean].length>300) {
      return jsonError(res,400,'请选择反馈类型并填写 1–300 字内容。');
    }
    const since=Date.now()-86400000;
    const recent=db.prepare('SELECT count(*) n FROM user_feedback WHERE owner=? AND created>=?').get(req.owner,since);
    if (recent.n>=10) return jsonError(res,429,'今日反馈次数较多，请明天再试。');
    ensure.run(req.owner);
    const created=Date.now();
    const id=db.prepare('INSERT INTO user_feedback(owner,category,message,created) VALUES (?,?,?,?)').run(req.owner,category,clean,created).lastInsertRowid;
    res.status(201).json({id,ok:true,created});
  });
  adminRouter.get('/feedback',(req,res)=>{
    const {q='',status='',category='',page='1'}=req.query;
    if (!isPage(page) || typeof q!=='string' || q.length>160 || !['','open','resolved'].includes(status) ||
        !['','bug','billing','template','other'].includes(category)) {
      return jsonError(res,400,'筛选条件无效。');
    }
    const where=[], params=[];
    if (q.trim()) {
      where.push('(instr(lower(f.owner),lower(?))>0 OR instr(lower(f.message),lower(?))>0 OR instr(lower(coalesce(s.name,\'\')),lower(?))>0)');
      params.push(q.trim(),q.trim(),q.trim());
    }
    if (status) { where.push('f.status=?'); params.push(status); }
    if (category) { where.push('f.category=?'); params.push(category); }
    const from=' FROM user_feedback f LEFT JOIN stores s ON s.owner=f.owner LEFT JOIN managed_users u ON u.owner=f.owner'+(where.length?' WHERE '+where.join(' AND '):'');
    const items=db.prepare(`SELECT f.id,f.owner,f.category,f.message,f.created,f.status,f.admin_note AS adminNote,
      f.resolved_at AS resolvedAt,f.resolved_by AS resolvedBy,coalesce(s.name,'') AS storeName,u.contact_mask AS contactMasked${from}
      ORDER BY CASE WHEN f.status='open' THEN 0 ELSE 1 END, f.id DESC LIMIT ? OFFSET ?`)
      .all(...params,pageSize,(Number(page)-1)*pageSize);
    const total=db.prepare('SELECT count(*) AS n'+from).get(...params).n;
    const openCount=db.prepare("SELECT count(*) AS n FROM user_feedback WHERE status='open'").get().n;
    res.json({items,total,openCount,page:Number(page),pageSize});
  });
  adminRouter.post('/feedback/:id/resolve',requireWrite,(req,res)=>{
    const id=Number(req.params.id);
    if (!Number.isSafeInteger(id) || id<1) return jsonError(res,400,'反馈编号无效。');
    const {status='resolved',note=''}=req.body || {};
    if (!['open','resolved'].includes(status) || !goodReason(note)) {
      return jsonError(res,400,'请选择状态并填写 1–200 字处理说明（请勿包含手机号或凭据）。');
    }
    const cleanNote=note.trim();
    const row=db.prepare('SELECT id,owner,category,message,status FROM user_feedback WHERE id=?').get(id);
    if (!row) return jsonError(res,404,'找不到该条用户反馈。');
    const now=Date.now();
    transaction(()=>{
      db.prepare('UPDATE user_feedback SET status=?,admin_note=?,resolved_at=?,resolved_by=? WHERE id=?')
        .run(status,cleanNote,status==='resolved'?now:null,req.admin.name,id);
      recordAudit?.(req.admin,'feedback.resolve','user',row.owner,cleanNote,{feedbackId:id,status});
    });
    const updated=db.prepare(`SELECT f.id,f.owner,f.category,f.message,f.created,f.status,f.admin_note AS adminNote,
      f.resolved_at AS resolvedAt,f.resolved_by AS resolvedBy,coalesce(s.name,'') AS storeName,u.contact_mask AS contactMasked
      FROM user_feedback f LEFT JOIN stores s ON s.owner=f.owner LEFT JOIN managed_users u ON u.owner=f.owner WHERE f.id=?`).get(id);
    res.json({item:updated});
  });
  accountRouter.post('/account/delete',(req,res)=>{
    if (req.body?.confirm!=='DELETE_MY_ACCOUNT') return jsonError(res,400,'请先确认注销操作。');
    const now=Date.now();
    transaction(()=>{
      ensure.run(req.owner);
      for (const table of ['stores','products','studio_drafts','studio_settings','saved_avatars','saved_templates','avatar_profiles']) {
        if (exists.get(table)) db.prepare(`DELETE FROM ${table} WHERE owner=?`).run(req.owner);
      }
      if (exists.get('jobs')) {
        db.prepare('UPDATE jobs SET deleted_at=? WHERE owner=? AND deleted_at IS NULL').run(now,req.owner);
        db.prepare("UPDATE jobs SET state='FAILED', error='账号已注销，任务已终止。', updated=? WHERE owner=? AND state NOT IN ('READY','FAILED')").run(now,req.owner);
      }
      if (exists.get('image_requests')) {
        db.prepare("UPDATE image_requests SET state='FAILED', error='账号已注销，生图已终止。' WHERE owner=? AND state NOT IN ('READY','FAILED')").run(req.owner);
      }
      if (exists.get('assets')) {
        db.prepare("UPDATE assets SET kind='archived' WHERE owner=? AND kind != 'archived'").run(req.owner);
      }
      db.prepare('UPDATE managed_users SET contact_cipher=NULL,contact_mask=NULL,contact_changed=?,contact_version=contact_version+1,member_plan=NULL,member_until=0,banned=1,version=version+1 WHERE owner=?')
        .run(now,req.owner);
      db.prepare('INSERT INTO user_contact_consents(owner,action,source,policy,created) VALUES (?,?,?,?,?)')
        .run(req.owner,'delete','account-self-service','account-delete-v1',now);
      recordAudit?.({id:'self-service',name:'user-self-service',role:'admin'},'account.delete','user',req.owner,'用户自主注销账号',{});
    });
    res.json({ok:true});
  });
  function fulfillSelfService({ owner, kind, skuId, points, reference, requestId, reason }) {
    const reqKey = String(requestId).toLowerCase();
    const apply = () => {
      ensure.run(owner);
      const user = readUser.get(owner);
      const now = Date.now();
      const action = kind === 'membership' ? 'membership.grant' : 'points.credit';
      const fingerprint = createHash('sha256').update(JSON.stringify([owner, action, reference, reason, kind === 'points' ? points : skuId, 'self-service'])).digest('hex');
      const byRequest = oldRequest.get(reqKey);
      const byDoc = oldDocument.get(owner, action, reference);
      if (byRequest || byDoc) {
        if ([byRequest, byDoc].some(known => known && known.fingerprint !== fingerprint)) throw new Error('订单请求冲突');
        if (!byRequest) bindRequest.run(reqKey, byDoc.id);
        return selfView(owner);
      }
      const plan = kind === 'membership' ? plans[skuId] : null;
      const delta = plan ? plan.points : points;
      if (!Number.isSafeInteger(delta) || delta <= 0) throw new Error('无效的积分数量');
      const after = user.points + delta;
      const docId = addDocument.run(owner, action, reference, reqKey, fingerprint, reason, 'self-service', now).lastInsertRowid;
      bindRequest.run(reqKey, docId);
      addPoints.run(docId, owner, delta, after);
      const extra = { reference, version: user.version + 1, delta, balance: after };
      if (plan) {
        const tierRank = { monthly: 1, quarterly: 2, yearly: 3 };
        const active = user.memberUntil > now;
        const baseTime = active ? user.memberUntil : now;
        const nextUntil = endOfTerm(baseTime, plan.months);
        const nextPlan = active && (tierRank[user.memberPlan] || 0) > (tierRank[skuId] || 0) ? user.memberPlan : skuId;
        addMember.run(docId, owner, nextPlan, user.memberUntil, nextUntil);
        db.prepare('UPDATE managed_users SET member_plan=?,member_until=? WHERE owner=?').run(nextPlan, nextUntil, owner);
        Object.assign(extra, { plan: nextPlan, purchasedPlan: skuId, previousUntil: user.memberUntil, nextUntil });
      }
      db.prepare('UPDATE managed_users SET version=version+1 WHERE owner=?').run(owner);
      recordAudit?.({ id: 'self-service', name: 'self-service', role: 'admin' }, action, 'user', owner, reason, extra);
      return selfView(owner);
    };
    return apply();
  }
  return {adminRouter,accountRouter,isBanned:owner=>Boolean(banned.get(owner)?.banned),
    selfView, fulfillSelfService, plans,
    recordLogin(owner){const now=Date.now();record.run(owner,now,now);},
    recordPhoneLogin(owner, phone){
      const now = Date.now();
      record.run(owner, now, now);
      if (typeof phone !== 'string' || !phonePattern.test(phone)) return;
      const cur = readUser.get(owner);
      const mask = phone.slice(0,3) + '****' + phone.slice(-4);
      if (!cur?.contactMasked) {
        db.prepare('UPDATE managed_users SET contact_cipher=?,contact_mask=?,contact_changed=?,contact_verified=1,contact_version=contact_version+1 WHERE owner=?')
          .run(encrypt(owner, phone), mask, now, owner);
      } else if (!cur.contactVerified && cur.contactMasked === mask) {
        try {
          if (decrypt(owner, readPhone.get(owner).contact_cipher) === phone) {
            db.prepare('UPDATE managed_users SET contact_verified=1 WHERE owner=?').run(owner);
          }
        } catch {}
      }
    },
    acceptsSession(owner) {
      const user = banned.get(owner);
      if (user) return !user.banned;
      ensure.run(owner);
      return true;
    }};
}
module.exports={createAdminUsers};

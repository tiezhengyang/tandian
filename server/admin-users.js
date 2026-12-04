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

function createAdminUsers({ db, transaction, recordAudit, requireAdministrator, secret }) {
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
  `);
  const tables = ['stores','products','assets','jobs','image_requests','checkout_orders','studio_drafts','studio_settings',
    'saved_avatars','saved_templates','avatar_profiles','alipay_orders','alipay_credits','wallet_usage'];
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
    u.contact_changed AS contactChanged,u.contact_version AS contactVersion,
    coalesce(nullif(s.name,''),(SELECT trim(json_extract(CASE WHEN json_valid(j.input) THEN j.input ELSE '{}' END,'$.facts.shop'))
      FROM jobs j WHERE j.owner=u.owner AND j.deleted_at IS NULL
      AND nullif(trim(json_extract(CASE WHEN json_valid(j.input) THEN j.input ELSE '{}' END,'$.facts.shop')),'') IS NOT NULL
      ORDER BY j.created DESC LIMIT 1),'') AS storeName,
    coalesce((SELECT p.balance FROM user_point_entries p WHERE p.owner=u.owner ORDER BY document DESC LIMIT 1),0) AS points`;
  const fromUsers = ' FROM managed_users u LEFT JOIN stores s ON s.owner=u.owner';
  const readUser = db.prepare('SELECT '+fields+fromUsers+' WHERE u.owner=?');
  function present(row) {
    if (!row) return null;
    const item={...row,banned:Boolean(row.banned),memberActive:row.memberUntil>Date.now() && Object.hasOwn(plans,row.memberPlan)};
    item.memberLabel = item.memberPlan ? plans[item.memberPlan]?.label || null : null;
    item.contactSource = item.contactMasked ? '本人在账户页填写，手机号未经验证' : null;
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
  const details = owner => ({ item:present(readUser.get(owner)), history:history(owner), plans });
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
      if (!Number.isSafeInteger(after) || after<0) return [409,'积分不足或余额超出可记录范围。'];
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
    return {owner:row.owner,points:row.points,memberActive:row.memberActive,memberLabel:row.memberLabel,memberUntil:row.memberUntil,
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
      db.prepare('UPDATE managed_users SET contact_cipher=?,contact_mask=?,contact_changed=?,contact_version=contact_version+1 WHERE owner=?')
        .run(remove===true?null:encrypt(req.owner,phone),mask,now,req.owner);
      db.prepare('INSERT INTO user_contact_consents(owner,action,source,policy,created) VALUES (?,?,?,?,?)')
        .run(req.owner,remove===true?'revoke':'consent','account-self-service','support-contact-v1',now);
      return true;
    });
    if (!changed) return jsonError(res,409,'联系方式已变更，请刷新后重新确认。');
    res.json(selfView(req.owner));
  });
  return {adminRouter,accountRouter,isBanned:owner=>Boolean(banned.get(owner)?.banned),
    recordLogin(owner){const now=Date.now();record.run(owner,now,now);},
    acceptsSession(owner) {
      const user = banned.get(owner);
      if (user) return !user.banned;
      ensure.run(owner);
      return true;
    }};
}
module.exports={createAdminUsers};

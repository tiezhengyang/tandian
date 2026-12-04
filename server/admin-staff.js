const express = require('express');
const { randomBytes, randomUUID, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { containsPrivateMaterial } = require('./admin-operations');
const derive = promisify(scrypt);
const fields = 'id,username,name,role,enabled,version';

function createStaffDirectory({ db, transaction, recordAudit, requireAdministrator, config }) {
  db.exec(`CREATE TABLE IF NOT EXISTS admin_staff (
    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','operator')),
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), version INTEGER NOT NULL, salt TEXT NOT NULL, verifier TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_personal_roles (role TEXT PRIMARY KEY);`);
  const named = db.prepare('SELECT * FROM admin_staff WHERE username=?');
  const byId = db.prepare('SELECT ' + fields + ' FROM admin_staff WHERE id=?');
  const migrated = db.prepare('SELECT 1 FROM admin_personal_roles WHERE role=?');
  const markMigrated = db.prepare('INSERT INTO admin_personal_roles(role) VALUES (?) ON CONFLICT DO NOTHING');
  const adminCount = db.prepare("SELECT count(*) AS n FROM admin_staff WHERE enabled=1 AND role='admin'");
  const publicRow = row => ({ ...row, enabled: Boolean(row.enabled) });
  const legacyAllowed = role => !migrated.get(role);
  const hasStaff = () => Boolean(db.prepare('SELECT 1 FROM admin_staff WHERE enabled=1 LIMIT 1').get());
  async function authenticate(username, password) {
    const row = named.get(username.trim().toLowerCase());
    const hash = await derive(password, row?.salt || 'unregistered-staff', 32);
    if (!row?.enabled || !timingSafeEqual(hash, Buffer.from(row.verifier,'hex'))) return null;
    if (!current({ id: row.id, role: row.role }, row.version)) return null;
    return { actor: { id: row.id, username: row.username, name: row.name, role: row.role }, version: row.version };
  }
  function current(actor, version) {
    if (!actor.id) return legacyAllowed(actor.role);
    const row = byId.get(actor.id);
    return Boolean(row?.enabled && row.version === version);
  }
  function validPassword(password) {
    return typeof password === 'string' && password.trim().length >= 16 && password.length <= 256 &&
      ![config.secret, process.env.ANDROID_ACCESS_CODE, process.env.ADMIN_PASSWORD, process.env.ADMIN_OPERATOR_PASSWORD].includes(password);
  }
  const router = express.Router();
  router.use('/staff', requireAdministrator);
  router.get('/staff', (_req, res) => res.json({
    items: db.prepare('SELECT '+ fields +' FROM admin_staff ORDER BY username').all().map(publicRow),
    migratedRoles: db.prepare('SELECT role FROM admin_personal_roles ORDER BY role').all().map(r=>r.role),
  }));
  async function save(req, res) {
    const create = req.method === 'POST';
    const { username, name, role, password, enabled, version, reason } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 64 || /[\x00-\x1f\x7f]/.test(name) ||
        !['admin','operator'].includes(role) || typeof reason !== 'string' || !reason.trim() ||
        reason.trim().length > 200 || containsPrivateMaterial(reason) || containsPrivateMaterial(name)) {
      return res.status(400).json({ message:'请填写有效姓名、角色和变更原因。' });
    }
    if (create && (typeof username !== 'string' || !/^[a-z][a-z0-9._-]{2,39}$/.test(username)) ||
        !create && (typeof enabled !== 'boolean' || !Number.isSafeInteger(version) || version < 1)) {
      return res.status(400).json({ message:'请核对账号、状态和版本。' });
    }
    if ((create || password !== undefined) && !validPassword(password)) {
      return res.status(400).json({ message:'请为个人账号设置独立的 16–256 位口令。' });
    }
    const salt = password === undefined ? null : randomBytes(16).toString('hex');
    const verifier = salt ? (await derive(password, salt, 32)).toString('hex') : null;
    const id = create ? randomUUID() : req.params.id;
    const result = transaction(() => {
      if (!current(req.admin,res.locals.adminSession?.version)) return { code:401, message:'登录信息已变更，请重新登录。' };
      if (create) {
        if (named.get(username)) return { code:409, message:'该账号已存在。' };
        db.prepare('INSERT INTO admin_staff VALUES (?,?,?,?,1,1,?,?)').run(id,username,name.trim(),role,salt,verifier);
      } else {
        const old = byId.get(id);
        if (!old) return { code:404, message:'找不到该工作人员。' };
        if (old.version !== version) return { code:409, conflict:'STAFF_VERSION_CONFLICT', message:'工作人员资料已由其他人更新，请核对最新资料。' };
        if (old.name === name.trim() && old.role === role && Boolean(old.enabled) === enabled && !verifier) {
          return { item:publicRow(old), changed:false, loginRequired:false };
        }
        if (old.enabled && old.role === 'admin' && (!enabled || role !== 'admin') && adminCount.get().n <= 1) {
          return { code:409, message:'须保留至少一名启用的个人管理员。' };
        }
        db.prepare(`UPDATE admin_staff SET name=?,role=?,enabled=?,version=version+1,
          salt=coalesce(?,salt),verifier=coalesce(?,verifier) WHERE id=?`)
          .run(name.trim(),role,Number(enabled),salt,verifier,id);
      }
      const item = publicRow(byId.get(id));
      if (item.enabled) markMigrated.run(role);
      recordAudit(req.admin, create?'staff.create':'staff.update','staff',id,reason.trim(),
        { username:item.username, name:item.name, role:item.role, enabled:item.enabled, passwordChanged:Boolean(salt) });
      return { item, loginRequired: !current(req.admin, res.locals.adminSession?.version) };
    });
    return result.code ? res.status(result.code).json({message:result.message, ...(result.conflict ? {code:result.conflict} : {})}) : res.status(create?201:200).json(result);
  }
  router.post('/staff',save);
  router.put('/staff/:id',save);
  return { router, authenticate, current, hasStaff, legacyAllowed };
}
module.exports = { createStaffDirectory };

const express = require('express');
const { containsPrivateMaterial } = require('./admin-operations');

const generationPaused = '新生成任务已暂停，已有作品仍可查询。';
const paymentPaused = '新订单已暂停，已有订单仍可查询。';

function createServiceControls(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_service_controls (
      key TEXT PRIMARY KEY CHECK(key IN ('generation','payment')),
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      version INTEGER NOT NULL CHECK(version >= 0)
    );
    INSERT INTO admin_service_controls (key,enabled,version)
      VALUES ('generation',1,0),('payment',1,0) ON CONFLICT(key) DO NOTHING;
  `);
  const lookup = db.prepare('SELECT enabled,version FROM admin_service_controls WHERE key=?');
  const update = db.prepare('UPDATE admin_service_controls SET enabled=?,version=version+1 WHERE key=? AND version=?');

  function read(key) {
    const row = lookup.get(key);
    return { enabled: Boolean(row.enabled), version: row.version };
  }
  function routes({ transaction, recordAudit, requireAdministrator, availability }) {
    const router = express.Router();
    const snapshot = () => {
      const channels = availability();
      return Object.fromEntries(['generation','payment'].map(key => [key, { ...read(key), availability: channels[key] }]));
    };
    router.get('/controls', (_req, res) => res.json(snapshot()));
    router.put('/controls/:key', requireAdministrator, (req, res) => {
      const { key } = req.params;
      const { enabled, version, reason } = req.body || {};
      if (!['generation', 'payment'].includes(key)) return res.status(404).json({ message: '找不到该服务开关。' });
      if (typeof enabled !== 'boolean' || !Number.isSafeInteger(version) || version < 0 ||
          typeof reason !== 'string' || !reason.trim() || reason.trim().length > 200) {
        return res.status(400).json({ message: '请核对开关状态，并填写 1–200 字的变更原因。' });
      }
      if (containsPrivateMaterial(reason)) return res.status(400).json({ message: '请移除凭据、签名链接或内嵌素材后再提交。' });
      const result = transaction(() => {
        const before = read(key);
        if (before.version !== version) return null;
        if (before.enabled !== enabled) {
          update.run(Number(enabled), key, version);
          recordAudit(req.admin, enabled ? 'service.resume' : 'service.pause', 'service', key, reason.trim(),
            { enabled, version: version + 1 });
        }
        return snapshot();
      });
      if (!result) return res.status(409).json({ message: '开关已被其他人更新，请刷新后重新确认。' });
      res.json(result);
    });
    return router;
  }
  return { enabled: key => read(key).enabled, routes };
}

module.exports = { createServiceControls, generationPaused, paymentPaused };

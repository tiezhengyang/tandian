const express = require('express');
const { containsPrivateMaterial } = require('./admin-operations');

function createDeliveryControls(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS admin_video_delivery (
    job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    held INTEGER NOT NULL CHECK(held IN (0,1)),
    version INTEGER NOT NULL CHECK(version > 0)
  )`);
  const lookup = db.prepare('SELECT held,version FROM admin_video_delivery WHERE job=?');
  const job = db.prepare('SELECT state,deleted_at FROM jobs WHERE id=?');
  const upsert = db.prepare(`INSERT INTO admin_video_delivery (job,held,version) VALUES (?,?,1)
    ON CONFLICT(job) DO UPDATE SET held=excluded.held,version=admin_video_delivery.version+1`);

  function read(id) {
    const row = lookup.get(id);
    return { held: Boolean(row?.held), version: row?.version ?? 0 };
  }
  function eligible(id) {
    const row = job.get(id);
    if (!row || row.deleted_at != null) return { code: 404, message: '该视频不存在或已删除。' };
    if (row.state !== 'READY') return { code: 409, message: '只能调整已完成视频的交付状态。' };
    return null;
  }
  function routes({ transaction, recordAudit, requireAdministrator }) {
    const router = express.Router();
    const path = '/jobs/:id/delivery';
    router.get(path, (req, res) => {
      const error = eligible(req.params.id);
      if (error) return res.status(error.code).json({ message: error.message });
      return res.json(read(req.params.id));
    });
    router.put(path, requireAdministrator, (req, res) => {
      const { held, version, reason } = req.body || {};
      if (typeof held !== 'boolean' || !Number.isSafeInteger(version) || version < 0 ||
          typeof reason !== 'string' || !reason.trim() || reason.trim().length > 200) {
        return res.status(400).json({ message: '请核对交付状态，并填写 1–200 字的原因。' });
      }
      if (containsPrivateMaterial(reason)) return res.status(400).json({ message: '请移除凭据、带参数的链接或内嵌素材后再提交。' });
      const id = req.params.id;
      const result = transaction(() => {
        const error = eligible(id);
        if (error) return error;
        const before = read(id);
        if (before.version !== version) return { code: 409, message: '交付状态已变更，请刷新后重新确认。' };
        if (before.held === held) return before;
        upsert.run(id, Number(held));
        const after = read(id);
        recordAudit(req.admin, held ? 'delivery.hold' : 'delivery.release', 'job', id, reason.trim(), after);
        return after;
      });
      return result.code ? res.status(result.code).json({ message: result.message }) : res.json(result);
    });
    return router;
  }
  return { read, routes };
}

module.exports = { createDeliveryControls };

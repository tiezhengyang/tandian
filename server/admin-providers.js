const express = require('express');
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { containsPrivateMaterial } = require('./admin-operations');

const protectedEnvKeys = ['APIMART_API_KEY', 'AI_RELAY_API_KEY', 'DASHSCOPE_API_KEY'];
const friendly = (status, message) => Object.assign(new Error(message), { providerStatus: status });
const record = value => value && typeof value === 'object' && !Array.isArray(value);

function keyStore(dir) {
  const path = join(dir, 'provider-settings.key');
  function key(create) {
    try { return readFileSync(path); } catch (error) {
      if (!create || error.code !== 'ENOENT') throw error;
      const bytes = randomBytes(32);
      writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
      return bytes;
    }
  }
  function seal(keys, firstUse) {
    if (!Object.keys(keys).length) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(firstUse), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(keys), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }
  function open(blob) {
    if (!blob) return {};
    const bytes = Buffer.from(blob);
    const decipher = createDecipheriv('aes-256-gcm', key(false), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
  }
  return { open, seal };
}

function createAdminProviders({ db, transaction, config, recordAudit, requireAdministrator }) {
  db.exec(`CREATE TABLE IF NOT EXISTS admin_provider_versions (
    version INTEGER PRIMARY KEY, video TEXT NOT NULL, creative TEXT NOT NULL,
    stored_keys TEXT NOT NULL, sealed BLOB, created INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO admin_provider_versions VALUES(0,'deployment','deployment','[]',NULL,0)`);
  const active = db.prepare('SELECT version,video,creative,stored_keys,created FROM admin_provider_versions ORDER BY version DESC LIMIT 1');
  const get = db.prepare('SELECT * FROM admin_provider_versions WHERE version=?');
  const recent = db.prepare('SELECT version,video,creative,created FROM admin_provider_versions ORDER BY version DESC LIMIT 20');
  const insert = db.prepare('INSERT INTO admin_provider_versions VALUES(?,?,?,?,?,?)');
  const anySecret = db.prepare('SELECT 1 FROM admin_provider_versions WHERE sealed IS NOT NULL LIMIT 1');
  const paused = db.prepare("SELECT enabled FROM admin_service_controls WHERE key='generation'");
  const pending = db.prepare(`SELECT (SELECT count(*) FROM jobs WHERE state NOT IN ('READY','FAILED'))
    + (SELECT count(*) FROM image_requests WHERE state NOT IN ('READY','FAILED')) AS count`);
  const vault = keyStore(config.dataDir);
  const videoOptions = config.android ? ['deployment', 'apimart'] : ['deployment'];
  function openKeys(row) {
    try { return vault.open(row.sealed); }
    catch { throw friendly(503, '无法解密供应商配置，请恢复与数据库配套的 provider-settings.key。'); }
  }
  let cached;
  config.useProviderSettings(() => {
    const { version } = active.get();
    if (cached?.version !== version) {
      const row = get.get(version);
      cached = { version, runtime: version ? config.buildProviderRuntime(row, openKeys(row)) : config.defaultRuntime };
    }
    return cached;
  });
  function snapshot() {
    const row = active.get();
    const stored = JSON.parse(row.stored_keys);
    const keys = { apimart: stored.includes('apimart') ? 'stored' : process.env.APIMART_API_KEY ? 'deployment' : 'empty' };
    return {
      version: row.version, video: row.video, creative: row.creative, keys, videoOptions, creativeOptions: videoOptions,
      generationPaused: !paused.get().enabled, activeJobs: pending.get().count, history: recent.all(),
      models: {
        apimart: ['magi-2', 'deepseek-v4.1-flash', 'gpt-image-2.6-flare'],
      },
      deployment: {
        video: config.defaultRuntime.apimart?.model || '部署合成流程',
        text: config.defaultRuntime.apimartCreative ? 'deepseek-v4.1-flash' : config.defaultRuntime.creativeRelay.chatModel ||
          (config.defaultRuntime.dashKey ? process.env.SCRIPT_MODEL || 'qwen-plus' : '本地文案'),
        image: config.defaultRuntime.apimartCreative ? 'gpt-image-2.6-flare' : config.defaultRuntime.creativeRelay.imageModel ||
          (config.defaultRuntime.dashKey ? 'wan2.6-t2i' : '未配置'),
      },
    };
  }
  const router = express.Router();
  router.get('/providers', requireAdministrator, (_req, res) => res.json(snapshot()));
  router.put('/providers', requireAdministrator, (req, res, next) => {
    const data = req.body;
    if (!record(data) || !Number.isSafeInteger(data.version) || data.version < 0 ||
        typeof data.reason !== 'string' || !data.reason.trim() || data.reason.trim().length > 200 ||
        containsPrivateMaterial(data.reason) || Object.keys(data).some(k => !['version','video','creative','keys','reason'].includes(k))) {
      return res.status(400).json({ message: '请核对配置并填写 1–200 字的变更原因，原因中请勿包含凭据。' });
    }
    if (!record(data.keys) || Object.keys(data.keys).length !== 1 || !Object.hasOwn(data.keys, 'apimart') ||
        typeof data.keys.apimart !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(data.keys.apimart)) {
      return res.status(400).json({ message: '请填写有效的 APIMart API 密钥。' });
    }
    try {
      transaction(() => {
        const old = active.get();
        if (old.version !== data.version) throw friendly(409, '供应商配置已更新，请刷新后确认。');
        if (paused.get().enabled || pending.get().count) throw friendly(409, '请先暂停新生成，等待在途视频和图片完成。');
        const route = config.android ? { video:'apimart', creative:'apimart' } : old;
        if ((data.video !== undefined && data.video !== route.video) ||
            (data.creative !== undefined && data.creative !== route.creative)) {
          throw friendly(400, '此页面仅支持更换 APIMart 的 API 密钥。');
        }
        const original = openKeys(get.get(old.version));
        const keys = { ...original, apimart: data.keys.apimart };
        const sensitive = [data.keys.apimart, ...Object.values(original), ...protectedEnvKeys.map(id => process.env[id])];
        if (sensitive.some(key => key && data.reason.includes(key))) throw friendly(400, '变更原因不可包含 API Key。');
        try { config.buildProviderRuntime(route, keys); }
        catch { throw friendly(400, '该供应商缺少有效的凭据、已部署的工作空间或模型配置。'); }
        const names = Object.keys(keys).sort();
        const sealed = vault.seal(keys, !anySecret.get());
        const version = old.version + 1;
        insert.run(version, route.video, route.creative, JSON.stringify(names), sealed, Date.now());
        recordAudit(req.admin, 'provider.update', 'provider', 'generation', data.reason.trim(), {
          version, video: route.video, creative: route.creative, changedCredentials: ['apimart'],
        });
      });
      return res.json(snapshot());
    } catch (error) {
      if (!error.providerStatus) return next(error);
      return res.status(error.providerStatus).json({ message: error.message });
    }
  });
  return { router };
}

module.exports = { createAdminProviders };

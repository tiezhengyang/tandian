const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const express = require('express');

const cookieName = 'tandian_admin_session';
const sessionTtl = 8 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
const attemptLimit = 8;

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function accounts(config, env) {
  const definitions = [
    { role: 'admin', name: env.ADMIN_NAME || '管理员', password: env.ADMIN_PASSWORD },
    { role: 'operator', name: env.ADMIN_OPERATOR_NAME || '运营', password: env.ADMIN_OPERATOR_PASSWORD },
  ].filter(account => account.password);
  const passwords = new Set();
  for (const { name, password } of definitions) {
    if (password.trim().length < 16 || password.length > 256 || passwords.has(password) ||
        password === env.ANDROID_ACCESS_CODE || password === config.secret ||
        !name.trim() || name.trim().length > 64 || /[\u0000-\u001f\u007f]/u.test(name)) return [];
    passwords.add(password);
  }
  return definitions.map(({ role, name, password }) => ({
    actor: { role, name: name.trim() }, passwordHash: digest(password),
  }));
}

function canonicalOrigin(config) {
  const base = config.localSimulatorOrigin || config.base;
  if (!URL.canParse(base)) return null;
  const url = new URL(base);
  const localPreview = (config.mode === 'preview' || config.localSimulatorOrigin) && config.bind === '127.0.0.1' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.protocol === 'http:';
  return url.protocol === 'https:' || localPreview ? url.origin : null;
}

function sessionKey(req) {
  const value = (req.get('Cookie') || '').split(';').map(part => part.trim())
    .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  return value && /^[\w-]{43}$/.test(value) ? digest(value).toString('hex') : null;
}

function createAdminAuth(config, env = process.env, directory) {
  const router = express.Router();
  const operators = accounts(config, env);
  const origin = canonicalOrigin(config);
  const sessions = new Map();
  const failures = new Map();
  const cookie = {
    httpOnly: true, sameSite: 'strict', secure: origin?.startsWith('https:') || false, path: '/api/admin',
  };
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Cross-Origin-Resource-Policy', 'same-origin');
    if (env.ADMIN_DISABLED === '1' || (!operators.length && !directory?.hasStaff()) || !origin) {
      return res.status(503).json({ message: '后台尚未启用，请检查服务端后台口令和访问地址配置。' });
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('Origin') !== origin) {
      return res.status(403).json({ message: '请从后台的同源页面提交操作。' });
    }
    next();
  });

  router.post('/login', async (req, res) => {
    if (!req.is('application/json')) return res.status(415).json({ message: '登录请求需要 JSON 格式。' });
    const address = req.socket.remoteAddress;
    const now = Date.now();
    let attempt = failures.get(address);
    if (!attempt || attempt.until <= now) {
      if (failures.size >= 1024) {
        for (const [key, failed] of failures) if (failed.until <= now) failures.delete(key);
        if (failures.size >= 1024) return res.status(429).json({ message: '登录请求过多，请稍后再试。' });
      }
      attempt = { count: 0, until: now + attemptWindow };
    }
    if (attempt.count >= attemptLimit) {
      res.set('Retry-After', String(Math.ceil((attempt.until - now) / 1000)));
      return res.status(429).json({ message: '登录尝试过多，请稍后再试。' });
    }
    const password = req.body?.password;
    const username = req.body?.username ?? '';
    if (typeof username !== 'string' || username.length > 40) return res.status(400).json({message:'账号格式无效。'});
    attempt.count++;
    failures.set(address, attempt);
    const supplied = typeof password === 'string' && password.length <= 256 ? digest(password) : null;
    const match = supplied && (username.trim() ? await directory?.authenticate(username,password) :
      operators.find(account => (!directory || directory.legacyAllowed(account.actor.role)) && timingSafeEqual(supplied, account.passwordHash)));
    if (!match) {
      return res.status(401).json({ message: '账号或后台口令不正确。' });
    }
    failures.delete(address);
    sessions.delete(sessionKey(req));
    if (sessions.size >= 64) sessions.delete(sessions.keys().next().value);
    const id = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    sessions.set(digest(id).toString('hex'), {
      administrator: match.actor, version:match.version, csrfToken, expires: now + sessionTtl,
    });
    res.cookie(cookieName, id, { ...cookie, maxAge: sessionTtl });
    res.json({ administrator: match.actor, csrfToken });
  });

  router.use((req, res, next) => {
    const key = sessionKey(req);
    const session = sessions.get(key);
    if (!session || session.expires <= Date.now() || (directory && !directory.current(session.administrator,session.version))) {
      sessions.delete(key);
      return res.status(401).json({ message: '请登录管理后台。' });
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('X-CSRF-Token') !== session.csrfToken) {
      return res.status(403).json({ message: '操作凭证无效，请刷新后台页面。' });
    }
    req.admin = session.administrator;
    res.locals.adminSession = session;
    next();
  });
  router.get('/session', (req, res) => {
    res.json({ administrator: req.admin, csrfToken: res.locals.adminSession.csrfToken });
  });
  router.post('/logout', (req, res) => {
    sessions.delete(sessionKey(req));
    res.clearCookie(cookieName, cookie);
    res.sendStatus(204);
  });
  return router;
}

function requireAdministrator(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: '请登录管理后台。' });
  if (req.admin.role !== 'admin') return res.status(403).json({ message: '此操作需要管理员权限。' });
  next();
}

module.exports = { createAdminAuth, requireAdministrator };

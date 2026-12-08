const { createHmac, timingSafeEqual, randomUUID } = require('node:crypto');
const config = require('./config');
const installationId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function sign(scope, value, seconds) {
  const body = Buffer.from(JSON.stringify({ scope, value, until: Date.now() + seconds * 1000 })).toString('base64url');
  const mac = createHmac('sha256', config.secret).update(body).digest('base64url');
  return body + '.' + mac;
}

function verify(token, scope) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const expected = createHmac('sha256', config.secret).update(body).digest();
  const actual = Buffer.from(mac, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url'));
    return data.scope === scope && data.until > Date.now() ? data.value : null;
  } catch {
    return null;
  }
}

async function login(code) {
  if (config.mode === 'preview' && typeof code === 'string' && installationId.test(code)) {
    return createHmac('sha256', config.secret).update('preview-installation:' + code).digest('hex');
  }
  if (!config.live) return randomUUID();
  if (typeof code !== 'string' || !code || code.length > 512) return null;
  const response = await fetch('https://developer.toutiao.com/api/apps/v2/jscode2session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appid: process.env.DOUYIN_APP_ID, secret: process.env.DOUYIN_APP_SECRET, code }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json();
  if (!response.ok || data.err_no !== 0 || !data.data?.openid) return null;
  return ownerForOpenId(data.data.openid);
}

function ownerForOpenId(openId) {
  return createHmac('sha256', config.secret).update('douyin:' + openId).digest('hex');
}

function ownerForPhone(phone) {
  return createHmac('sha256', config.secret).update('phone:' + phone).digest('hex');
}

function androidLogin(code, installation) {
  if (typeof code !== 'string' || code.length > 512 || typeof installation !== 'string' ||
      !installationId.test(installation)) return null;
  const supplied = Buffer.from(code);
  const expected = Buffer.from(process.env.ANDROID_ACCESS_CODE);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  return createHmac('sha256', config.secret).update('android:' + installation).digest('hex');
}

function assetUrl(job, name, scope = 'media') {
  return config.base + '/media/' + job + '/' + name + '?token=' + sign(scope, job + '/' + name, 1200);
}

module.exports = { sign, verify, login, androidLogin, assetUrl, ownerForOpenId, ownerForPhone };

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const express = require('express');
const { createAdminAuth, requireAdministrator } = require('../server/admin-auth');

const adminPassword = randomBytes(24).toString('hex');
const operatorPassword = randomBytes(24).toString('hex');

async function start(t, env, config = {}) {
  const app = express();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const local = 'http://127.0.0.1:' + server.address().port;
  const options = { mode: 'preview', bind: '127.0.0.1', base: local, ...config };
  app.use(express.json({ limit: '16kb' }));
  app.use('/api/admin', createAdminAuth(options, env));
  app.post('/api/admin/review', (req, res) => res.json(req.admin));
  app.post('/api/admin/controls', requireAdministrator, (req, res) => res.json(req.admin));
  function request(path, method = 'GET', headers = {}, body) {
    return fetch(local + '/api/admin/' + path, {
      method, headers: { Origin: options.base, ...headers }, body,
    });
  }
  function login(password, headers) {
    return request('login', 'POST', { 'Content-Type': 'application/json', ...headers }, JSON.stringify({ password }));
  }
  return { request, login };
}

test('admin sessions isolate shop clients, protect writes, and revoke on logout', async t => {
  const { request, login } = await start(t, { ADMIN_PASSWORD: adminPassword, ADMIN_NAME: '值班管理员' });
  assert.equal((await request('session', 'GET', { Authorization: 'Bearer shop-session' })).status, 401);
  assert.equal((await login(adminPassword, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await login('wrong-password')).status, 401);
  assert.equal((await request('login', 'POST', { 'Content-Type': 'text/plain' }, '{}')).status, 415);

  const response = await login(adminPassword);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const setCookie = response.headers.get('set-cookie');
  for (const setting of ['HttpOnly', 'SameSite=Strict', 'Path=/api/admin', 'Max-Age=28800']) {
    assert.ok(setCookie.includes(setting));
  }
  const Cookie = setCookie.split(';')[0];
  const body = await response.json();
  assert.deepEqual(body.administrator, { name: '值班管理员', role: 'admin' });
  const valid = { Cookie, 'X-CSRF-Token': body.csrfToken };
  assert.deepEqual(await (await request('session', 'GET', { Cookie })).json(), body);
  assert.equal((await request('controls', 'POST', { Cookie })).status, 403);
  assert.equal((await request('controls', 'POST', { ...valid, Origin: 'null' })).status, 403);
  assert.equal((await request('controls', 'POST', valid)).status, 200);
  assert.equal((await request('logout', 'POST', valid)).status, 204);
  assert.equal((await request('session', 'GET', { Cookie })).status, 401);
});

test('operator credential grants review access while service switches require the administrator', async t => {
  const { request, login } = await start(t, { ADMIN_PASSWORD: adminPassword, ADMIN_OPERATOR_PASSWORD: operatorPassword });
  const session = await login(operatorPassword);
  const { administrator, csrfToken } = await session.json();
  assert.equal(administrator.role, 'operator');
  const valid = { Cookie: session.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': csrfToken };
  assert.deepEqual(await (await request('review', 'POST', valid)).json(), administrator);
  assert.equal((await request('controls', 'POST', valid)).status, 403);
});

test('repeated invalid logins are throttled even if forwarding headers change', async t => {
  const { login } = await start(t, { ADMIN_PASSWORD: adminPassword });
  for (let i = 0; i < 8; i++) {
    assert.equal((await login('incorrect', { 'X-Forwarded-For': '192.0.2.' + i })).status, 401);
  }
  const limited = await login(adminPassword);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
});

test('missing, weak, duplicate or merchant credentials disable the admin API', async t => {
  for (const env of [
    {}, { ADMIN_PASSWORD: 'short' }, { ADMIN_PASSWORD: adminPassword, ADMIN_OPERATOR_PASSWORD: adminPassword },
    { ADMIN_PASSWORD: adminPassword, ANDROID_ACCESS_CODE: adminPassword },
  ]) {
    const { request } = await start(t, env);
    assert.equal((await request('session')).status, 503);
  }
});

test('public origins require TLS and receive Secure cookies', async t => {
  const env = { ADMIN_PASSWORD: adminPassword };
  const insecure = await start(t, env, { mode: 'android', base: 'http://app.example' });
  assert.equal((await insecure.login(adminPassword)).status, 503);
  const tls = await start(t, env, { mode: 'android', base: 'https://app.example' });
  assert.match((await tls.login(adminPassword)).headers.get('set-cookie'), /; Secure/);
});

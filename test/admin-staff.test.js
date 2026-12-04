const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const { createAdminAuth, requireAdministrator } = require('../server/admin-auth');
const { createStaffDirectory } = require('../server/admin-staff');

test('named staff replace shared credentials, keep immutable audit identity and revoke old sessions', async t => {
  const db = new DatabaseSync(':memory:');
  const app = express();
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => { await new Promise(done=>server.close(done)); db.close(); });
  const base='http://127.0.0.1:'+server.address().port;
  const config={ mode:'preview',base,bind:'127.0.0.1',secret:randomBytes(32).toString('hex') };
  const pass=()=>randomBytes(24).toString('hex');
  const env={ ADMIN_PASSWORD:pass(), ADMIN_OPERATOR_PASSWORD:pass() };
  const audit=[];
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result=fn(); db.exec('COMMIT'); return result; } catch(e) { db.exec('ROLLBACK'); throw e; }
  }
  const staff=createStaffDirectory({db,transaction,recordAudit:(...args)=>audit.push(args),requireAdministrator,config});
  app.use(express.json(),createAdminAuth(config,env,staff),staff.router);
  const call=(route,method,body,headers={})=>fetch(base+route,{
    method,headers:{Origin:base,'Content-Type':'application/json',...headers},body:JSON.stringify(body),
  });
  const login=(username,password)=>call('/login','POST',{username,password});
  const auth=async response=>{
    assert.equal(response.status,200);
    return { Cookie:response.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':(await response.json()).csrfToken };
  };
  const bootstrap=await auth(await login('',env.ADMIN_PASSWORD));
  const operator=await auth(await login('',env.ADMIN_OPERATOR_PASSWORD));
  const alice={ username:'alice',name:'值班主管',role:'admin',password:pass(),reason:'启用个人值班账号' };
  assert.equal((await call('/staff','POST',alice,operator)).status,403);
  const created=await call('/staff','POST',alice,bootstrap);
  assert.equal(created.status,201);
  const first=await created.json();
  assert.equal(first.loginRequired,true);
  assert.equal((await login('',env.ADMIN_PASSWORD)).status,401);
  assert.equal((await call('/staff','GET',undefined,bootstrap)).status,401);
  const administrator=await auth(await login('alice',alice.password));
  const auditBefore=audit.length;
  const unchanged=await call('/staff/'+first.item.id,'PUT',{name:alice.name,role:alice.role,enabled:true,version:1,reason:'核对值班信息'},administrator);
  assert.equal(unchanged.status,200);
  assert.deepEqual(await unchanged.json(),{item:first.item,changed:false,loginRequired:false});
  assert.equal((await call('/session','GET',undefined,administrator)).status,200);
  assert.equal(audit.length,auditBefore);
  const standby=await call('/staff','POST',{...alice,username:'standby',password:pass()},administrator);
  const standbyId=(await standby.json()).item.id;
  assert.equal((await call('/staff/'+standbyId,'PUT',{name:'离岗同事',role:'operator',enabled:false,version:1,reason:'停用并调整岗位'},administrator)).status,200);
  assert.equal((await call('/session','GET',undefined,operator)).status,200);
  const person={ username:'bob',name:'运营同事',role:'operator',password:pass(),reason:'售后值班' };
  const second=await call('/staff','POST',person,administrator);
  assert.equal(second.status,201);
  const bob=(await second.json()).item;
  assert.equal((await call('/session','GET',undefined,operator)).status,401);
  const bobSession=await auth(await login('bob',person.password));
  const list=await (await call('/staff','GET',undefined,administrator)).json();
  assert.equal(list.items.length,3);
  assert.equal(JSON.stringify(list).includes('verifier'),false);
  assert.equal((await call('/staff','GET',undefined,bobSession)).status,403);
  const edit={name:'新姓名',role:'operator',version:1,enabled:false,reason:'停止值班'};
  assert.equal((await call('/staff/'+bob.id,'PUT',edit,administrator)).status,200);
  assert.equal((await call('/session','GET',undefined,bobSession)).status,401);
  assert.equal((await login('bob',person.password)).status,401);
  assert.equal((await login('',env.ADMIN_OPERATOR_PASSWORD)).status,401);
  const stale=await call('/staff/'+bob.id,'PUT',edit,administrator);
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).code,'STAFF_VERSION_CONFLICT');
  assert.equal((await call('/staff/'+first.item.id,'PUT',edit,administrator)).status,409);
  assert.equal(audit.at(-1)[0].id,first.item.id);
  assert.equal(JSON.stringify(audit).includes(person.password),false);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes, randomUUID, createHash, createCipheriv } = require('node:crypto');
const { join, resolve } = require('node:path');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');

const hash = key => createHash('sha256').update('Bearer ' + key).digest('hex');
const key = () => randomBytes(21).toString('hex');
const origin = 'https://provider-admin.invalid';
function androidEnv(dir) {
  return {
    PATH: process.env.PATH || '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    DATA_DIR:dir, APP_MODE:'android', PUBLIC_BASE_URL:origin, BIND:'127.0.0.1', SESSION_SECRET:key(),
    ANDROID_ACCESS_CODE:key(), ADMIN_PASSWORD:key(), ADMIN_OPERATOR_PASSWORD:key(),
  };
}
async function read(reply, expected = 200) {
  const response = await reply;
  const body = await response.json();
  assert.equal(response.status, expected, body.message);
  return body;
}
const bootstrap = `
  const { createHash } = require('node:crypto');
  global.fetch = async (url, options) => {
    const model = JSON.parse(options.body || '{}').model;
    const account = createHash('sha256').update(options.headers?.Authorization || '').digest('hex');
    if (String(url).endsWith('/chat/completions')) return Response.json({ choices: [
      { message: { content: JSON.stringify({lines:[model, account, 'ok'],prompt:model+'/'+account}) } }
    ] });
    if (String(url).endsWith('/videos/generations')) return Response.json({ data:[{task_id:account}] });
    if (String(url).endsWith('/images/generations')) return Response.json({data:[
      String(url).startsWith('https://api.apimart.ai/') ? {task_id:account} :
        {b64_json:Buffer.from(model+'/'+account).toString('base64')}
    ]});
    if (String(url).includes('api.apimart.ai/v1/tasks/')) return Response.json({data:{
      status:'completed',result:{images:[{url:['https://getapib.org/'+account]}]}
    }});
    if (String(url).startsWith('https://getapib.org/')) return new Response('apimart-image/'+new URL(url).pathname.slice(1));
    throw new Error('Offline test rejects every other provider request');
  };
  const config = require('./server/config');
  const { app } = require('./server/index');
  process.on('message', async message => {
    if (message==='sample-video') {
      const url = 'https://upload.apimart.ai/sample.jpg';
      process.send({ task: await config.apimart.submit([url,url], 'offline') });
    }
    if (message==='sample-image') {
      const bytes=await require('./server/providers').image('product','offline',null,()=>{});
      process.send({task:bytes.toString('utf8')});
    }
  });
  const server=app.listen(0,'127.0.0.1',()=>process.send({port:server.address().port}));
`;
async function run(env) {
  const child = spawn(process.execPath, ['-e', bootstrap], {
    cwd: resolve(__dirname, '..'), env, stdio: ['ignore','ignore','pipe','ipc'], windowsHide: true,
  });
  let logs = '';
  child.stderr.on('data', data => { logs += data; });
  const exited = once(child, 'exit');
  const [{port}] = await Promise.race([once(child, 'message'), exited.then(() => { throw new Error(logs); })]);
  const base = 'http://127.0.0.1:' + port;
  const request = (path, headers = {}, method = 'GET', data) => fetch(base + '/api/' + path, {
    method, headers: { Origin:origin, 'Content-Type':'application/json', ...headers },
    body:JSON.stringify(data), signal:AbortSignal.timeout(8000),
  });
  return {
    request,
    async login(password) {
      const reply = await request('admin/login',{},'POST',{password});
      const {csrfToken} = await read(reply);
      return { Cookie:reply.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token':csrfToken };
    },
    async sample(type) {
      const reply = once(child, 'message');
      child.send('sample-'+type);
      return (await reply)[0].task;
    },
    async stop() { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; },
  };
}

async function seedLegacyVersion(dir, db, keys) {
  const cipherKey = randomBytes(32);
  await writeFile(join(dir,'provider-settings.key'),cipherKey,{flag:'wx',mode:0o600});
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',cipherKey,iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(keys),'utf8'),cipher.final()]);
  db.prepare('INSERT INTO admin_provider_versions VALUES(?,?,?,?,?,?)')
    .run(1,'deployment','relay',JSON.stringify(Object.keys(keys)),
      Buffer.concat([iv,cipher.getAuthTag(),encrypted]),Date.now());
}

test('APIMart rotation preserves older settings until saved, rejects unrelated writes, and waits for accepted work', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tandian-providers-'));
  const original = key(), oldAccount = key(), relayAccount = key();
  const env = {
    ...androidEnv(dir),
    APIMART_API_KEY: original, APIMART_VIDEO_ENABLED: '1', APIMART_CREATIVE_ENABLED: '1',
    AI_RELAY_BASE_URL: 'https://approved-relay.invalid/v1', AI_RELAY_API_KEY: key(), AI_RELAY_CHAT_MODEL: 'relay-chat',
    AI_RELAY_IMAGE_MODEL: 'relay-image',
  };
  let server, db;
  t.after(async () => {
    if (server) await server.stop();
    db?.close();
    await rm(dir, {recursive:true,force:true,maxRetries:3});
  });
  server = await run(env);
  db = new DatabaseSync(join(dir,'studio.sqlite'));
  const request = (...args) => server.request(...args);
  let admin = await server.login(env.ADMIN_PASSWORD);
  const operator = await server.login(env.ADMIN_OPERATOR_PASSWORD);
  const {token} = await read(request('session',{},'POST',{androidCode:env.ANDROID_ACCESS_CODE,installation:randomUUID()}));
  const shop = {Authorization:'Bearer '+token};
  async function draft() { return (await read(request('draft',shop,'POST',{shop:'门店',dish:'糕点',detail:''}))).lines; }
  async function prompt() { return (await read(request('android/product-prompt',shop,'POST',{description:'糕点'}))).prompt; }
  const change = (body, status) => read(request('admin/providers',admin,'PUT',{reason:'更换 APIMart 账号',...body}),status);
  const gate = (version,enabled) => read(request('admin/controls/generation',admin,'PUT',{version,enabled,reason:'维护'}));
  await read(request('admin/providers',operator),403);
  await read(request('admin/providers',shop),401);
  assert.deepEqual((await read(request('admin/providers',admin))).keys,{apimart:'deployment'});
  await seedLegacyVersion(dir,db,{apimart:oldAccount,relay:relayAccount});
  assert.deepEqual((await draft()).slice(0,2), ['relay-chat',hash(relayAccount)]);
  assert.equal(await server.sample('video'),hash(oldAccount));
  assert.equal(await server.sample('image'),'relay-image/'+hash(relayAccount));

  const accounts = [key(),key()];
  const update = {version:1,keys:{apimart:accounts[0]}};
  await read(request('admin/providers',operator,'PUT',{...update,reason:'维护'}),403);
  await change(update,409);
  await gate(0,false);
  const task = randomUUID(), now = Date.now();
  db.prepare("INSERT INTO jobs(id,owner,request,input,state,provider_id,created,updated) VALUES(?,'fixture',?,'{}','AVATAR','apimart:existing',?,?)")
    .run(task,randomUUID(),now,now);
  await change(update,409);
  await server.stop();
  server = await run(env);
  admin = await server.login(env.ADMIN_PASSWORD);
  await change(update,409);
  assert.equal(db.prepare('SELECT provider_id FROM jobs WHERE id=?').get(task).provider_id,'apimart:existing');
  db.prepare("UPDATE jobs SET state='READY' WHERE id=?").run(task);
  const imageId = randomUUID();
  db.prepare("INSERT INTO image_requests(id,owner,kind,created,state,provider_task) VALUES(?,'fixture','product',?,'WORKING','image-existing')").run(imageId,now);
  await change(update,409);
  db.prepare("UPDATE image_requests SET state='FAILED' WHERE id=?").run(imageId);
  for (const invalid of [
    {keys:{relay:key()}}, {keys:{apimart:accounts[0],dashscope:key()}}, {keys:{}},
    {keys:{apimart:null}}, {keys:{apimart:''}}, {keys:{apimart:'  '}},
    {restoreVersion:0}, {creative:'relay'}, {video:'deployment'},
    {reason:'Rotate '+accounts[0]}, {reason:'Rotate '+relayAccount},
  ]) await change({...update,...invalid},400);
  assert.equal((await read(request('admin/providers',admin))).version,1);

  let generationVersion = 1;
  for (const [index, value] of accounts.entries()) {
    if (index) await gate(generationVersion++,false);
    const published = await change({version:index+1,keys:{apimart:value}});
    assert.deepEqual(published.keys,{apimart:'stored'});
    assert.deepEqual([published.version,published.video,published.creative],[index+2,'apimart','apimart']);
    const stored = db.prepare('SELECT sealed,stored_keys FROM admin_provider_versions WHERE version=?').get(published.version);
    assert.deepEqual(JSON.parse(stored.stored_keys),['apimart','relay']);
    for (const secret of [original,oldAccount,relayAccount,...accounts]) {
      assert.ok(!Buffer.from(stored.sealed).includes(Buffer.from(secret)));
      assert.ok(!JSON.stringify(published).includes(secret));
    }
    await change(update,409);
    await gate(generationVersion++,true);
    if (index) {
      await server.stop();
      server = await run(env);
      admin = await server.login(env.ADMIN_PASSWORD);
    }
    const account = hash(value);
    assert.deepEqual((await draft()).slice(0,2),['deepseek-v4.1-flash',account]);
    assert.equal(await prompt(),'deepseek-v4.1-flash/'+account);
    assert.equal(await server.sample('video'),account);
    assert.equal(await server.sample('image'),'apimart-image/'+account);
  }
  const audit = await read(request('admin/audit?q=provider.update',admin));
  assert.equal(audit.total,2);
  for (const secret of [original,oldAccount,relayAccount,...accounts]) assert.ok(!JSON.stringify(audit).includes(secret));
});

test('a fresh Android deployment can activate APIMart with its first key through the admin form', async t => {
  const dir = await mkdtemp(join(tmpdir(),'tandian-first-provider-'));
  const env = androidEnv(dir);
  let server;
  t.after(async () => {
    if (server) await server.stop();
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  server = await run(env);
  const {request} = server;
  const admin = await server.login(env.ADMIN_PASSWORD);
  const settings = await read(request('admin/providers',admin));
  assert.equal(settings.keys.apimart,'empty');
  assert.ok(settings.videoOptions.includes('apimart') && settings.creativeOptions.includes('apimart'));
  const {generation} = await read(request('admin/controls',admin));
  assert.equal(generation.enabled,true);
  const paused = await read(request('admin/controls/generation',admin,'PUT',{
    version:generation.version,enabled:false,reason:'首次接入',
  }));
  const firstKey = key();
  const published = await read(request('admin/providers',admin,'PUT',{
    version:settings.version, video:'apimart', creative:'apimart', keys:{apimart:firstKey}, reason:'首次配置账号',
  }));
  assert.deepEqual([published.video,published.creative,published.keys.apimart],['apimart','apimart','stored']);
  await read(request('admin/controls/generation',admin,'PUT',{
    version:paused.generation.version,enabled:true,reason:'启用新账号',
  }));
  const {token} = await read(request('session',{},'POST',{androidCode:env.ANDROID_ACCESS_CODE,installation:randomUUID()}));
  const account = hash(firstKey);
  const draft = await read(request('draft',{Authorization:'Bearer '+token},'POST',{shop:'门店',dish:'糕点',detail:''}));
  assert.deepEqual(draft.lines.slice(0,2),['deepseek-v4.1-flash',account]);
  assert.equal(await server.sample('video'),account);
  assert.equal(await server.sample('image'),'apimart-image/'+account);
});

test('preview saves the APIMart key without rerouting its existing creative service', async t => {
  const dir = await mkdtemp(join(tmpdir(),'tandian-preview-provider-'));
  const env = {
    ...androidEnv(dir), APP_MODE:'preview', AI_RELAY_BASE_URL:'https://approved-relay.invalid/v1',
    AI_RELAY_API_KEY:key(), AI_RELAY_CHAT_MODEL:'relay-chat', AI_RELAY_IMAGE_MODEL:'relay-image',
  };
  let server, db;
  t.after(async () => {
    if (server) await server.stop();
    db?.close();
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  server = await run(env);
  db = new DatabaseSync(join(dir,'studio.sqlite'));
  const oldRelayKey = key();
  await seedLegacyVersion(dir,db,{relay:oldRelayKey});
  const admin = await server.login(env.ADMIN_PASSWORD);
  const {request} = server;
  const current = await read(request('admin/providers',admin));
  assert.ok(!current.videoOptions.includes('apimart'));
  assert.equal(await server.sample('image'),'relay-image/'+hash(oldRelayKey));
  await read(request('admin/controls/generation',admin,'PUT',{version:0,enabled:false,reason:'维护'}));
  const edit = {version:current.version,reason:'预存 APIMart 密钥',keys:{apimart:key()}};
  await read(request('admin/providers',admin,'PUT',{...edit,creative:'deployment'}),400);
  const saved = await read(request('admin/providers',admin,'PUT',{...edit,video:current.video,creative:current.creative}));
  assert.deepEqual([saved.video,saved.creative,saved.keys.apimart],['deployment','relay','stored']);
  await read(request('admin/controls/generation',admin,'PUT',{version:1,enabled:true,reason:'恢复'}));
  assert.equal(await server.sample('image'),'relay-image/'+hash(oldRelayKey));
});

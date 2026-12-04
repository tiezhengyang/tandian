const config = require('./config');
const storage = 'shop-reel-session:' + config.base + ':' + config.mode;
let pendingLogin;

function raw(path, method, data, header) {
  return new Promise((resolve, reject) => {
    tt.request({
      url: config.base + path, method, data, header,
      timeout: 30000,
      success: res => resolve({ status: res.statusCode, body: res.data }),
      fail: () => reject(new Error('连不上后端，请检查服务和域名设置。')),
    });
  });
}

function douyinCode() {
  return new Promise((resolve, reject) => {
    tt.login({
      success: res => res.code ? resolve(res.code) : reject(new Error('请先登录抖音。')),
      fail: () => reject(new Error('抖音登录未完成，请重试。')),
    });
  });
}

async function session() {
  const cached = tt.getStorageSync(storage);
  if (cached) return cached;
  if (!pendingLogin) {
    pendingLogin = (async () => {
      const code = config.mode === 'live' ? await douyinCode() : undefined;
      const res = await raw('/api/session', 'POST', { code }, { 'Content-Type': 'application/json' });
      if (res.status !== 200 || !res.body.token || res.body.mode !== config.mode) {
        throw new Error(res.body.message || '小程序与后端的运行模式不一致。');
      }
      tt.setStorageSync(storage, res.body.token);
      return res.body.token;
    })().finally(() => { pendingLogin = null; });
  }
  return pendingLogin;
}

async function withSession(action) {
  const token = await session();
  let res = await action(token);
  if (res.status === 401 && config.mode === 'live') {
    if (tt.getStorageSync(storage) === token) tt.removeStorageSync(storage);
    res = await action(await session());
  }
  if (res.status >= 400) throw Object.assign(new Error(res.body?.message || '请求失败，请重试。'), {status:res.status});
  return res.body;
}

function request(path, method = 'GET', data, key) {
  return withSession(token => raw(path, method, data, {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json',
    ...(key ? { 'Idempotency-Key': key } : {}),
  }));
}

function upload(path, kind) {
  return uploadFile(path, '/api/assets?kind=' + kind + (kind === 'avatar' ? '&authorized=1' : ''));
}

function uploadScreenshot(path, kind) {
  return uploadFile(path, '/api/studio/screenshots?kind=' + kind);
}

function uploadFile(path, route) {
  return withSession(token => new Promise((resolve, reject) => {
    tt.uploadFile({
      url: config.base + route, filePath: path, name: 'image',
      header: { Authorization: 'Bearer ' + token },
      success: res => {
        try { resolve({ status: res.statusCode, body: JSON.parse(res.data) }); }
        catch (_) { reject(new Error('上传失败，请重试。')); }
      },
      fail: () => reject(new Error('照片上传中断，请重试。')),
    });
  }));
}

async function generateImage(data) {
  const { id } = await request('/api/studio/images', 'POST', data);
  for (let attempt = 0; attempt < 75; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    const job = await request('/api/studio/images/' + id);
    if (job.state === 'READY') return job.image;
    if (job.state === 'FAILED') throw new Error(job.error);
  }
  throw new Error('生图等待超时。网红形象生成后会保存到形象库。');
}

module.exports = { request, upload, uploadScreenshot, generateImage, mode: config.mode };

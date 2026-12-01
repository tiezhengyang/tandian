const express = require('express');
const multer = require('multer');
const { resolve } = require('node:path');
const { existsSync, mkdirSync } = require('node:fs');
const { readFile, writeFile, rm } = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const config = require('./config');
const { sign, verify, login, androidLogin, assetUrl } = require('./auth');
const { db, transaction } = require('./db');
const providers = require('./providers');
const media = require('./render');
const { normalizeAlbumImage } = require('./album');
const { productPrompt, storyboardText } = require('./creative-text');
const catalog = require('./catalog');
const { findTemplate } = require('./templates');
const dianping = require('./dianping');
const { createPayment, mountPaymentNotifications, mountPaymentAccount, TERMS, RATES } = require('./alipay');

const alipay = config.android ? createPayment({ db, publicBase: config.base }) : null;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  if (config.android) {
    res.vary('Origin');
    if (req.get('Origin') === 'https://appassets.androidplatform.net') {
      res.set('Access-Control-Allow-Origin', 'https://appassets.androidplatform.net');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key');
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
  }
  next();
});
mkdirSync(media.uploadsDir, { recursive: true });
const upload = multer({
  dest: media.uploadsDir,
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0 },
});
const idPattern = /^[a-f0-9-]{36}$/;
const problem = (res, status, message) => res.status(status).json({ message });
const androidCapabilities = (owner) => ({
  scriptAI: providers.scriptAI,
  imageAI: providers.imageAI,
  accents: providers.accents,
  apimartVideo: Boolean(config.apimart),
  walletBilling: alipay?.billing(owner) ? { imageFen: RATES.image, videoFen: config.apimart?.duration === 15 ? RATES.video : null } : null,
  alipayRecharge: alipay?.permitted(owner)
    ? { enabled: true, amountFen: alipay.amountFen, termsVersion: TERMS }
    : { enabled: false },
});

mountPaymentNotifications(app, alipay);
app.get('/api/health', (_req, res) => res.json({ mode: config.mode }));
app.use('/template-media', express.static(resolve(__dirname, 'template-media')));
app.post('/api/session', async (req, res) => {
  const owner = config.android ? androidLogin(req.body?.androidCode, req.body?.installation) : await login(req.body?.code);
  if (!owner) return problem(res, 401, config.android ? '接入码无效，请检查后重试。' : '抖音登录失效，请重试。');
  res.set('Cache-Control', 'no-store');
  res.json({
    token: sign('session', owner, config.live ? 7 * 86400 : 90 * 86400), mode: config.mode,
    ...(config.android ? androidCapabilities(owner) : {}),
  });
});

catalog.registerImages(app);

app.get('/media/:id/:name', (req, res, next) => {
  const { id, name } = req.params;
  if (!idPattern.test(id)) return problem(res, 404, '文件不存在。');
  const job = db.prepare('SELECT state FROM jobs WHERE id=?').get(id);
  const scope = name === 'output.mp4' ? (job?.state === 'READY' ? 'media' : 'review')
    : ['preview.webm', 'poster.jpg'].includes(name) ? 'media' : 'provider';
  const canRead = (
    (name === 'output.mp4' && ['READY', 'REVIEW'].includes(job?.state)) ||
    ((name === 'poster.jpg' || (name === 'preview.webm' && !config.live)) && job?.state === 'READY') ||
    (['portrait.jpg', 'voice-0.wav'].includes(name) && job?.state === 'AVATAR')
  ) && verify(req.query.token, scope) === id + '/' + name;
  if (!canRead) return problem(res, 404, '文件链接失效，请刷新作品后重试。');
  res.set('Cache-Control', 'private, no-store');
  res.sendFile(resolve(media.jobPath(id), name), { cacheControl: false, dotfiles: 'allow' }, error => {
    if (error) next(error);
  });
});

app.use('/api', (req, res, next) => {
  req.owner = verify((req.get('authorization') || '').replace(/^Bearer /, ''), 'session');
  res.set('Cache-Control', 'no-store');
  if (!req.owner) return problem(res, 401, '请重新登录。');
  next();
});

mountPaymentAccount(app, alipay);
catalog.registerCatalog(app, alipay);

async function savePhoto(req, res, kind, source, onStored) {
  const id = randomUUID();
  const target = media.assetsPath(id);
  let saved = false;
  try {
    const bytes = await readFile(source);
    const png = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    const jpeg = bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
    if (!png && !jpeg) return problem(res, 415, '请选择 JPG 或 PNG 格式的照片。');
    try {
      await media.normalizeImage(source, target);
    } catch {
      return problem(res, 422, '这张照片无法读取，请更换图片。');
    }
    if (config.live) {
      const image = (await readFile(target)).toString('base64');
      await providers.moderate('image', { imageBase64: image, mime: 'image/jpeg' });
    }
    const inserted = transaction(() => {
      if (kind === 'environment' && db.prepare("SELECT COUNT(*) n FROM assets WHERE owner=? AND kind='environment'").get(req.owner).n >= 6) return false;
      db.prepare('INSERT INTO assets (id, owner, created, kind) VALUES (?,?,?,?)').run(id, req.owner, Date.now(), kind);
      return true;
    });
    if (!inserted) return problem(res, 400, '门店图最多保存 6 张。');
    saved = true;
    const photo = catalog.assetResponse({ id });
    onStored?.(photo);
    return res.status(201).json(photo);
  } finally {
    await rm(source, { force: true });
    if (!saved) await rm(target, { force: true });
  }
}

app.post('/api/assets', upload.single('image'), async (req, res) => {
  if (!req.file) return problem(res, 400, '请选择一张 JPG 或 PNG。');
  const kind = req.query.kind || 'legacy';
  if (!['environment', 'product', 'avatar', 'legacy'].includes(kind) ||
      (kind === 'avatar' && req.query.authorized !== '1')) {
    await rm(req.file.path, { force: true });
    return problem(res, 400, kind === 'avatar' ? '请确认已获本人出镜和用于生成视频的授权。' : '请选择正确的素材类型。');
  }
  return savePhoto(req, res, kind, req.file.path);
});

require('./screenshots').register(app, upload, savePhoto);

app.post('/api/studio/dianping/photo', async (req, res) => {
  if (!dianping.available(req.owner)) return problem(res, 403, '当前账号尚未绑定获授权的大众点评门店。');
  const { kind, dish, authorized } = req.body || {};
  if (authorized !== true || !['environment', 'product'].includes(kind) ||
      (kind === 'product' && (typeof dish !== 'string' || !dish.trim() || dish.length > 20))) {
    return problem(res, 400, '请确认有图片使用权；导入菜品图时填写点评菜单上的菜名。');
  }
  let bytes;
  try { bytes = await dianping.photo(kind, kind === 'product' ? dish.trim() : ''); }
  catch { return problem(res, 502, '大众点评暂时无法提供已授权图片，请重试或从相册添加。'); }
  if (!bytes) return problem(res, 404, '点评没有返回这张图，请核对菜名或从相册添加。');
  const source = resolve(media.uploadsDir, randomUUID() + '.image');
  await writeFile(source, bytes, { flag: 'wx' });
  return savePhoto(req, res, kind, source);
});

function parseFacts(body) {
  const { shop, dish, detail = '' } = body || {};
  if ([shop, dish, detail].some(value => typeof value !== 'string')) return null;
  const clean = { shop: shop.trim(), dish: dish.trim(), detail: detail.trim() };
  return clean.shop && clean.shop.length <= 20 && clean.dish && clean.dish.length <= 20 &&
    clean.detail.length <= 36 ? clean : null;
}

app.post('/api/draft', async (req, res) => {
  const facts = req.body?.studio === true || req.body?.productId
    ? catalog.draftFacts(req.owner, req.body.productId ?? '') : parseFacts(req.body);
  if (!facts) return problem(res, 400, '请填写 20 字以内的店名和菜名，卖点最多 36 字。');
  const { language = 'zh', idea = '', templateId = '', direct = false } = req.body || {};
  const template = templateId && findTemplate(templateId);
  if ((templateId && !template) || !providers.languages.some(item => item.id === language) ||
      typeof idea !== 'string' || idea.length > 300) {
    return problem(res, 400, '请选择支持的语言，视频想法最多 300 字。');
  }
  if (direct === true) {
    const original = idea.trim();
    if (!template || !original || original.length > 192) return problem(res, 400, '复刻模板的原文可填 1–192 个字符。');
    const lines = ['', '', ''];
    let remaining = original;
    for (const [position, index] of template.order.entries()) {
      let end = Math.min(64, remaining.length);
      if (remaining.length > 64) {
        const boundary = remaining.slice(0, end).search(/[。！？!?][^。！？!?]*$/u) + 1;
        if (boundary >= Math.max(24, remaining.length - (2 - position) * 64)) end = boundary;
        if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end -= 1;
      }
      lines[index] = remaining.slice(0, end).trim();
      remaining = remaining.slice(end).trimStart();
    }
    if (remaining) return problem(res, 400, '请缩短原文后重试。');
    await providers.moderate('text', { text: original });
    return res.json({ lines });
  }
  res.json({ lines: await providers.draft(facts, { language, idea: idea.trim(), productionTemplate: template }) });
});

function jobResponse(row) {
  const input = JSON.parse(row.input);
  return {
    id: row.id, state: row.state, created: row.created, error: row.error,
    title: input.facts.shop + ' · ' + input.facts.dish,
    mode: input.mode,
    topic: input.topic || null,
    templateName: findTemplate(input.templateId)?.name || null,
    videoUrl: row.state === 'READY' ? assetUrl(row.id, 'output.mp4') : null,
    previewUrl: row.state === 'READY' && !config.live && existsSync(resolve(media.jobPath(row.id), 'preview.webm'))
      ? assetUrl(row.id, 'preview.webm') : null,
    posterUrl: row.state === 'READY' && existsSync(resolve(media.jobPath(row.id), 'poster.jpg'))
      ? assetUrl(row.id, 'poster.jpg') : null,
  };
}

app.get('/api/jobs', (req, res) => {
  res.json(db.prepare('SELECT * FROM jobs WHERE owner=? ORDER BY created DESC LIMIT 30').all(req.owner).map(jobResponse));
});
app.get('/api/jobs/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM jobs WHERE owner=? AND id=?').get(req.owner, req.params.id);
  if (!row) return problem(res, 404, '找不到这条作品。');
  res.json(jobResponse(row));
});

function prepareVideo(owner, body = {}, topic) {
  const selected = Object.hasOwn(body, 'productId') ? catalog.selection(owner, body.productId, body.avatarId) : null;
  if (selected?.error) return selected;
  const facts = selected?.facts || parseFacts(body);
  const { photos, lines, confirmed, language = 'zh', videoModel, templateId = '', voice = 'natural', accent = 'standard' } = body;
  if (!facts || !providers.languages.some(item => item.id === language) || confirmed !== true ||
      (templateId && !findTemplate(templateId)) || !providers.validVoice(voice, accent, language) ||
      (videoModel !== undefined && !providers.videoModels.some(model => model.id === videoModel)) ||
      (!selected && (!Array.isArray(photos) || photos.length < 3 || photos.length > 7 ||
      new Set(photos).size !== photos.length || photos.some(id => typeof id !== 'string' || !idPattern.test(id)))) ||
      !Array.isArray(lines) || lines.length !== 3 ||
      lines.some(line => typeof line !== 'string' || (!templateId && !line.trim()) || line.trim().length > 64) ||
      !lines.some(line => line.trim())) {
    return { error: '请确认门店图、产品、网红形象和 3 段口播稿。' };
  }
  const owns = db.prepare('SELECT id FROM assets WHERE id=? AND owner=?');
  if (!selected && !photos.every(id => owns.get(id, owner))) return { error: '素材已失效，请重新上传。' };
  return { input: JSON.stringify({
    ...(selected || { facts, photos }), lines: lines.map(line => line.trim()), mode: config.mode,
    ...(language !== 'zh' ? { language } : {}), ...(videoModel ? { videoModel } : {}), ...(topic ? { topic } : {}),
    ...(templateId ? { templateId } : {}), ...(voice !== 'natural' ? { voice } : {}), ...(accent !== 'standard' ? { accent } : {}),
  }) };
}

const lookup = db.prepare('SELECT * FROM jobs WHERE owner=? AND request=?');
function queueVideo(res, owner, key, input, metered = false) {
  const outcome = transaction(() => {
    const existing = lookup.get(owner, key);
    if (existing) return { row: existing };
    const pending = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state NOT IN ('READY','FAILED') AND owner=?").get(owner);
    const queue = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state NOT IN ('READY','FAILED')").get();
    if (pending.n >= 2 || queue.n >= 20) return { message: '待生成任务已满，请等待现有任务完成。' };
    if (config.live || config.android) {
      const since = Date.now() - 86400000;
      const user = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE owner=? AND created>=?').get(owner, since);
      const total = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE created>=?').get(since);
      if (user.n >= config.userLimit || total.n >= config.studioLimit) {
        return { message: '近 24 小时的试用生成额度已用完，请稍后再试。' };
      }
    }
    const id = randomUUID();
    const now = Date.now();
    if (metered && !alipay.usage.reserve({ owner, kind: 'video', request: key, id, fingerprint: JSON.parse(input).fingerprint })) {
      return { status: 402, message: '可用余额不足，请先充值。' };
    }
    db.prepare("INSERT INTO jobs (id, owner, request, input, state, created, updated) VALUES (?,?,?,?,'QUEUED',?,?)")
      .run(id, owner, key, input, now, now);
    return { row: lookup.get(owner, key) };
  });
  if (!outcome.row) return problem(res, outcome.status || 429, outcome.message);
  if (outcome.row.input !== input) return problem(res, 409, '此请求编号已用于另一条作品。');
  res.status(202).json(jobResponse(outcome.row));
  void media.drain().catch(error => console.error('Queue:', error.name));
}

if (config.android) {
  app.get('/api/android/capabilities', (req, res) => res.json(androidCapabilities(req.owner)));
  app.post('/api/android/product-prompt', async (req, res) => {
    const description = req.body?.description;
    if (typeof description !== 'string' || !description.trim() || description.length > 300) {
      return problem(res, 400, '请填写 1–300 字的产品描述。');
    }
    await providers.moderate('text', { text: description.trim() });
    res.json({ prompt: productPrompt(description) });
  });
  app.post('/api/android/storyboard', async (req, res) => {
    const facts = parseFacts(req.body);
    const { idea, language = 'zh', templateId = '' } = req.body || {};
    const template = templateId && findTemplate(templateId);
    if (!facts || typeof idea !== 'string' || !idea.trim() || idea.length > 300 ||
        (templateId && !template) || !providers.languages.some(item => item.id === language)) {
      return problem(res, 400, '请填写 1–300 字的视频想法，并核对出片设置。');
    }
    const lines = await providers.draft(facts, { language, idea: idea.trim(), productionTemplate: template });
    res.json({ storyboard: storyboardText(idea, lines, template?.order) });
  });
  const androidUpload = multer({
    dest: media.uploadsDir,
    limits: { files: 13, fields: 1, fileSize: 2 * 1024 * 1024, fieldSize: 8192 },
  });
  app.post('/api/android/reels', androidUpload.array('image', 13), async (req, res) => {
    const files = req.files || [];
    const normalized = [];
    let accepted = false;
    try {
      const key = req.get('Idempotency-Key');
      if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(key) || key.startsWith('checkout-')) {
        return problem(res, 400, '生成请求编号无效。');
      }
      let manifest;
      try { manifest = JSON.parse(req.body?.manifest); } catch { return problem(res, 400, '生成请求格式不正确。'); }
      const facts = parseFacts(manifest);
      const {
        environmentCount, productCount, preset, lines, storyboard, aspectRatio = '9:16', language = 'zh', voice = 'natural',
        accent = 'standard', templateId = '', videoModel = 'standard', generatedProduct = false,
      } = manifest || {};
      const host = catalog.presets.find(item => item.id === preset && item.id !== 'host-configured');
      const modern = storyboard !== undefined;
      const validScript = modern ? typeof storyboard === 'string' && storyboard.trim().length > 0 && storyboard.length <= 1200 :
        Array.isArray(lines) && lines.length === 3 && lines.every(line => typeof line === 'string' && line.trim().length <= 64 && (templateId || line.trim())) && lines.some(line => line.trim());
      if (config.apimart && (!host || manifest?.cloudMediaConsent !== true)) {
        return problem(res, 400, '云端出片请选内置 AI 人物，并在 Android App 确认允许将本次环境和产品素材发给 APIMart。');
      }
      if (!facts || ![environmentCount, productCount].every(count => Number.isInteger(count) && count >= 1 && count <= 6) ||
          (preset !== undefined && !host) || files.length !== environmentCount + productCount + (host ? 0 : 1) ||
          (templateId && !findTemplate(templateId)) || !providers.languages.some(item => item.id === language) ||
          !providers.validVoice(voice, accent, language) || !providers.videoModels.some(model => model.id === videoModel) ||
          !['9:16', '16:9'].includes(aspectRatio) || !validScript) {
        return problem(res, 400, '请核对门店、菜品、素材、出镜形象、文案和输出画幅。');
      }
      // APIMart accepts exactly one environment and one product reference: reject
      // instead of silently truncating a multi-image selection.
      if (config.apimart && (environmentCount > 1 || productCount > 1)) {
        return problem(res, 400, 'APIMart 出片每次只使用一张门店图和一张产品图，请移除多余素材后重试。');
      }
      const hash = createHash('sha256').update(req.body.manifest);
      for (const file of files) {
        const bytes = await readFile(file.path);
        const jpeg = bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
        const png = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
        if (!jpeg && !png) return problem(res, 415, '请使用 JPG 或 PNG 格式的照片。');
        hash.update(createHash('sha256').update(bytes).digest());
      }
      const fingerprint = hash.digest('hex');
      const replay = () => {
        const existing = lookup.get(req.owner, key);
        if (!existing) return null;
        return JSON.parse(existing.input).fingerprint === fingerprint
          ? res.status(202).json(jobResponse(existing)) : problem(res, 409, '此请求编号已用于另一条作品。');
      };
      if (replay()) return;
      const split = environmentCount + productCount;
      const metered = alipay?.billing(req.owner) === true;
      if (metered && config.apimart?.duration !== 15) return problem(res, 503, '15 秒付费视频暂未开放，不会扣款。');
      if (metered && manifest.walletQuoteFen !== RATES.video) return problem(res, 409, '请确认本条视频的价格再提交。');
      if (modern) await providers.moderate('text', { text: storyboard.trim() });
      for (const [index, file] of files.entries()) {
        const id = randomUUID();
        normalized.push(id);
        try {
          if (index < split) await normalizeAlbumImage(file.path, media.assetsPath(id), media.normalizeImage, config.ffmpeg);
          else await media.normalizeImage(file.path, media.assetsPath(id));
        } catch { return problem(res, 422, '素材中有无法读取的照片，请重新选择。'); }
      }
      if (replay()) return;
      queueVideo(res, req.owner, key, JSON.stringify({
        mode: config.mode, fingerprint, facts, aspectRatio,
        ...(modern ? { storyboard: storyboard.trim(), lines: storyboardSpeech(storyboard, findTemplate(templateId)?.order) } : { lines: lines.map(line => line.trim()) }),
        ...(config.apimart ? { provider: 'apimart', cloudMediaConsent: true } : {}),
        ...(metered ? { paidDuration: 15 } : {}),
        language, voice, accent, templateId, videoModel, generatedProduct: generatedProduct === true,
        environment: normalized.slice(0, environmentCount),
        productPhotos: normalized.slice(environmentCount, split),
        avatar: host ? { preset: host.id, gender: host.gender } : { asset: normalized[split] },
      }), metered);
      accepted = res.statusCode === 202;
    } finally {
      const temporary = files.map(file => file.path);
      if (!accepted) temporary.push(...normalized.map(media.assetsPath));
      await Promise.allSettled(temporary.map(path => rm(path, { force: true })));
    }
  });
}

function storyboardSpeech(storyboard, order = [0, 1, 2]) {
  const result = ['', '', ''];
  let scene, position = 0;
  for (const line of storyboard.split('\n')) {
    const heading = /^\s*(?:\d+[.、]\s*)?(开场|门店|产品)(?:镜头|[｜：:])/u.exec(line);
    if (heading) scene = ['开场', '门店', '产品'].indexOf(heading[1]);
    const spoken = /口播\s*[:：]?\s*「([^」]+)」/u.exec(line)?.[1];
    if (spoken && position < 3) result[scene ?? order[position++]] = [...spoken.trim()].slice(0, 64).join('');
  }
  return result;
}

if (config.mode === 'preview') {
  const pricing = providers.previewCheckout;
  const getOrder = db.prepare('SELECT * FROM checkout_orders WHERE owner=? AND id=?');
  const orderKey = id => 'checkout-' + id;
  function orderResponse(order) {
    return {
      id: order.id, amount: order.amount, expires: order.expires, path: '/?checkout=' + order.id,
      jobId: lookup.get(order.owner, orderKey(order.id))?.id || null,
      topic: JSON.parse(order.input).topic || null,
    };
  }
  function quoteAmount(topic) {
    return topic === pricing.topic ? pricing.promotion : pricing.standard;
  }
  function unavailableOrder(result) {
    if (result.jobId) return null;
    if (result.expires <= Date.now()) return '订单已过期，请重新生成订单。';
    if (result.amount !== quoteAmount(result.topic)) return '订单价格条件已变更，请返回成片页重新下单。';
    return null;
  }
  app.post('/api/studio/checkout', (req, res) => {
    const { topic, videoModel = 'standard', productId = '' } = req.body || {};
    const appliedTopic = topic === pricing.topic ? pricing.topic : null;
    const { input, error } = prepareVideo(req.owner, { ...req.body, productId, videoModel }, appliedTopic);
    if (error) return problem(res, 400, error);
    const order = {
      id: randomUUID(), owner: req.owner, input, amount: quoteAmount(appliedTopic),
      expires: Date.now() + 15 * 60000,
    };
    db.prepare('DELETE FROM checkout_orders WHERE expires<? AND owner=? AND NOT EXISTS (SELECT 1 FROM jobs WHERE request=\'checkout-\'||checkout_orders.id)')
      .run(Date.now(), req.owner);
    db.prepare('INSERT INTO checkout_orders (id,owner,input,amount,expires) VALUES (?,?,?,?,?)')
      .run(order.id, order.owner, order.input, order.amount, order.expires);
    res.status(201).json(orderResponse(order));
  });
  app.get('/api/studio/checkout/:id', (req, res) => {
    const order = getOrder.get(req.owner, req.params.id);
    if (!order) return problem(res, 404, '找不到这笔订单。');
    const result = orderResponse(order);
    const error = unavailableOrder(result);
    if (error) return problem(res, 410, error);
    res.json(result);
  });
  app.post('/api/studio/checkout/:id', (req, res) => {
    const order = getOrder.get(req.owner, req.params.id);
    if (!order) return problem(res, 404, '找不到这笔订单。');
    const error = unavailableOrder(orderResponse(order));
    if (error) return problem(res, 410, error);
    queueVideo(res, req.owner, orderKey(order.id), order.input);
  });
  app.use('/studio-assets', express.static(resolve(__dirname, '..', 'miniprogram', 'assets')));
  app.use(express.static(resolve(__dirname, '..', 'preview')));
}

app.post('/api/jobs', (req, res) => {
  if (config.live) return problem(res, 503, '正式视频生成服务暂未开放。');
  if (config.android) return problem(res, 404, '请使用 Android App 生成视频。');
  const key = req.get('Idempotency-Key');
  if (!key || !/^[a-zA-Z0-9_-]{8,100}$/.test(key) || key.startsWith('checkout-')) {
    return problem(res, 400, '生成请求编号无效。');
  }
  const { input, error } = prepareVideo(req.owner, req.body || {});
  if (error) return problem(res, 400, error);
  queueVideo(res, req.owner, key, input);
});
app.use((_req, res) => problem(res, 404, '页面不存在。'));
app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError) {
    return problem(res, 400, _req.path === '/api/android/reels'
      ? '素材数量或大小超限，请重新选择。' : '请每次上传 1 张不超过 10 MB 的照片。');
  }
  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
    return problem(res, 400, '请求格式不正确或内容过大。');
  }
  if (error.message === '内容未通过审核，请检查图片或脚本后再提交。') return problem(res, 422, error.message);
  console.error('Request failed:', error.code || error.name);
  return problem(res, 502, '服务暂时无法处理，请稍后重试。');
});

media.resume();
app.listen(config.port, config.bind, () => {
  console.log('Shop Reel ' + config.mode + ' | ' + config.base);
  void media.drain().catch(error => console.error('Queue:', error.name));
});

const express = require('express');
const multer = require('multer');
const { resolve } = require('node:path');
const { existsSync, mkdirSync } = require('node:fs');
const { readFile, writeFile, rm } = require('node:fs/promises');
const { createHash, randomInt, randomUUID, timingSafeEqual } = require('node:crypto');
const { channel } = require('node:diagnostics_channel');
const config = require('./config');
const { sign, verify, login, androidLogin, assetUrl, ownerForPhone } = require('./auth');
const { db, transaction } = require('./db');
const providers = require('./providers');
const media = require('./render');
const { runMediaCleanup } = require('./cleanup');
const { normalizeAlbumImage } = require('./album');
const { storyboardText, storyboardSpeech, storyboardVisuals, defaultPresenterCopy } = require('./creative-text');
const { generationPlan } = require('./template-generation');
const catalog = require('./catalog');
const { findTemplate } = require('./templates');
const dianping = require('./dianping');
const { createPayment, mountPaymentNotifications, mountPaymentAccount, TERMS } = require('./alipay');
const { createPointsUsage, initPointsTables, resolveBilling, RATES, VIDEO_FEN, TEMPLATE_VIDEO_FEN, POINTS_RATES, PAID_VIDEO_SECONDS, pointsCost } = require('./wallet-usage');
const { createAdminAuth, requireAdministrator } = require('./admin-auth');
const { createAdminOperations } = require('./admin-operations');
const { createServiceControls, generationPaused, paymentPaused } = require('./admin-controls');
const { createDeliveryControls } = require('./admin-delivery');
const { createStaffDirectory } = require('./admin-staff');
const { createAdminUsers } = require('./admin-users');
const { createAdminProviders } = require('./admin-providers');
const { createCommerce, initCommerceTables } = require('./commerce');

const controls = createServiceControls(db);
const delivery = createDeliveryControls(db);
const alipay = config.android ? createPayment({ db, publicBase: config.base, allowNewOrders: () => controls.enabled('payment') }) : null;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  if (config.android && !req.path.startsWith('/api/admin/')) {
    res.vary('Origin');
    if (req.get('Origin') === 'https://appassets.androidplatform.net') {
      res.set('Access-Control-Allow-Origin', 'https://appassets.androidplatform.net');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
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
const allowGeneration = (_req, res, next) => controls.enabled('generation') ? next() : problem(res, 503, generationPaused);
const androidCapabilities = (owner) => ({
  scriptAI: providers.scriptAI,
  imageAI: providers.imageAI,
  imageEditAI: providers.imageEditAI,
  accents: providers.accents,
  apimartVideo: Boolean(config.apimart),
  walletBilling: alipay?.billing(owner) ? {
    imageFen: RATES.image, videoFen: config.apimart?.duration === PAID_VIDEO_SECONDS ? RATES.video : null, videoPrices: VIDEO_FEN,
    presenterVideoFen: config.apimart ? VIDEO_FEN[PAID_VIDEO_SECONDS] : null,
  } : null,
  templatePrices: alipay?.billing(owner) && config.apimart ? TEMPLATE_VIDEO_FEN : null,
  pointsBilling: {
    enabled: process.env.POINTS_BILLING === '1' || pointsUsage.balance(owner).earnedPoints > 0,
    imagePoints: POINTS_RATES.image,
    videoPrices: POINTS_RATES.video,
    defaultVideoPoints: pointsCost('video', config.apimart?.duration ?? PAID_VIDEO_SECONDS),
  },
  alipayRecharge: alipay?.permitted(owner)
    ? { enabled: true, acceptingNewOrders: controls.enabled('payment'), amountFen: alipay.amountFen, termsVersion: TERMS }
    : { enabled: false },
  commerce: { wallet: Boolean(alipay?.billing(owner)), sandbox: !config.live },
});

function channelAvailability() {
  const preview = config.mode === 'preview';
  const video = preview || (config.android && config.androidStandardRender);
  const generation = [video ? (preview ? '本机视频试剪' : '视频生成') : '', providers.imageAI ? 'AI 生图' : '',
    '脚本文案'].filter(Boolean);
  return {
    generation: { available: generation.length > 0, description: generation.join('、') + (config.live ? '；正式视频生成未开放' : '') },
    payment: { available: preview || Boolean(alipay) || config.android, description: preview ? '仅模拟订单，无实际收款' :
      alipay ? '支付宝充值，仅已开通钱包的商家可用' :
      config.android ? '会员套餐与积分包自助充值已就绪（非现金钱包模式）' : '收款渠道未配置或当前运行模式不支持' },
  };
}

initPointsTables(db);
initCommerceTables(db);
const requireWrite = (req, res, next) => ['operator', 'admin'].includes(req.admin?.role)
  ? next() : problem(res, 403, '此账号没有运营处置权限。');
const operations = createAdminOperations({
  db, transaction, jobPath: media.jobPath, assetsPath: media.assetsPath, requireWrite, requireAdministrator,
});
const management = { db, transaction, config, recordAudit:operations.recordAudit, requireAdministrator };
const staff = createStaffDirectory(management);
const pointsUsageRef = { current: null };
const users = createAdminUsers({ ...management, requireWrite, secret:config.secret, pointsUsage: { balance: owner => pointsUsageRef.current.balance(owner) } });
const pointsUsage = createPointsUsage(db);
pointsUsageRef.current = pointsUsage;
const commerce = createCommerce({ db, transaction, config, alipay, users, allowNewOrders: () => controls.enabled('payment') });
const providerSettings = createAdminProviders(management);
channel('tandian.apimart.transportFailure').subscribe(() => {
  try { operations.health.recordUpstreamError(); }
  catch (error) { console.error('Upstream counter:', error.code || error.name); }
});
app.use('/api/admin', createAdminAuth(config,process.env,staff), staff.router, users.adminRouter,
  providerSettings.router, operations.router,
  controls.routes({ transaction, recordAudit: operations.recordAudit, requireAdministrator, availability: channelAvailability }),
  delivery.routes({ transaction, recordAudit: operations.recordAudit, requireAdministrator }),
  (_req, res) => problem(res, 404, '后台接口不存在。'));
app.use('/admin', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  next();
});
app.get('/admin/logo.png', (_req, res) => res.sendFile(resolve(__dirname, '../miniprogram/assets/stellar-logo.png'), { cacheControl: false }));
app.use('/admin', express.static(resolve(__dirname, '../admin'), { cacheControl: false }));

mountPaymentNotifications(app, alipay);
app.get('/api/health', (_req, res) => res.json({ mode: config.mode }));
app.use('/template-media', express.static(resolve(__dirname, 'template-media')));
const rateBuckets = new Map();
function allowRate(name, ip, max, windowMs) {
  const now = Date.now();
  let map = rateBuckets.get(name);
  if (!map) { map = new Map(); rateBuckets.set(name, map); }
  if (map.size >= 10000) {
    for (const [k, v] of map) if (v.resetAt <= now) map.delete(k);
    if (map.size >= 10000) return false;
  }
  const entry = map.get(ip);
  if (!entry || entry.resetAt <= now) {
    map.set(ip, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= max) return false;
  entry.count += 1;
  return true;
}
function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}
app.post('/api/session', async (req, res) => {
  if (!allowRate('session', clientIp(req), 30, 10 * 60 * 1000)) {
    return problem(res, 429, '登录请求过于频繁，请稍后再试。');
  }
  const owner = config.android ? androidLogin(req.body?.androidCode, req.body?.installation) : await login(req.body?.code);
  if (!owner) return problem(res, 401, config.android ? '接入码无效，请检查后重试。' : '抖音登录失效，请重试。');
  if (users.isBanned(owner)) return problem(res, 403, '该账号已封禁，请联系运营。');
  users.recordLogin(owner);
  res.set('Cache-Control', 'no-store');
  res.json({
    token: sign('session', owner, config.live ? 7 * 86400 : 90 * 86400), mode: config.mode,
    ...(config.android ? androidCapabilities(owner) : {}),
  });
});

const smsCodes = new Map();
const smsPhonePattern = /^1[3-9]\d{9}$/;
const simulatedSmsEnabled = () => !config.live && Boolean(config.devSms || config.localSimulatorOrigin);
const smsUnavailable = '短信验证码登录暂未开通，请使用设备接入码或本地体验。';
app.post('/api/auth/sms/send', (req, res) => {
  if (!simulatedSmsEnabled()) return problem(res, 503, smsUnavailable);
  if (!allowRate('sms-send', clientIp(req), 12, 10 * 60 * 1000)) {
    return problem(res, 429, '发送验证码过于频繁，请稍后再试。');
  }
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  if (!smsPhonePattern.test(phone)) return problem(res, 400, '请输入正确的 11 位手机号码。');
  const now = Date.now();
  const prev = smsCodes.get(phone);
  if (prev && now - prev.sentAt < 3000) {
    return problem(res, 429, '发送过于频繁，请稍后再试。');
  }
  if (smsCodes.size >= 10000) {
    for (const [k, v] of smsCodes) if (v.expires < now) smsCodes.delete(k);
    if (smsCodes.size >= 10000) return problem(res, 429, '当前验证服务繁忙，请稍后再试。');
  }
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  smsCodes.set(phone, { code, expires: now + 300000, sentAt: now, attempts: 0 });
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, expiresIn: 300, devCode: code });
});
app.post('/api/auth/sms/verify', (req, res) => {
  if (!simulatedSmsEnabled()) return problem(res, 503, smsUnavailable);
  if (!allowRate('sms-verify', clientIp(req), 20, 10 * 60 * 1000)) {
    return problem(res, 429, '验证尝试过于频繁，请稍后再试。');
  }
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (!smsPhonePattern.test(phone) || !/^\d{6}$/.test(code)) {
    return problem(res, 400, '请输入有效的手机号和 6 位验证码。');
  }
  const entry = smsCodes.get(phone);
  if (!entry || entry.expires < Date.now()) {
    smsCodes.delete(phone);
    return problem(res, 401, '验证码已过期，请重新获取。');
  }
  entry.attempts += 1;
  if (entry.attempts > 5) {
    smsCodes.delete(phone);
    return problem(res, 429, '验证码错误次数过多，请重新获取。');
  }
  const a = Buffer.from(code);
  const b = Buffer.from(entry.code);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return problem(res, 401, '验证码不正确，请核对后重试。');
  }
  smsCodes.delete(phone);
  const owner = ownerForPhone(phone);
  if (users.isBanned(owner)) return problem(res, 403, '该账号已封禁或已注销，请联系运营。');
  users.recordPhoneLogin(owner, phone);
  const phoneMasked = phone.slice(0, 3) + '****' + phone.slice(-4);
  res.set('Cache-Control', 'no-store');
  res.json({
    token: sign('session', owner, config.live ? 7 * 86400 : 90 * 86400),
    mode: config.mode,
    phoneMasked,
    ...(config.android ? androidCapabilities(owner) : {}),
  });
});

catalog.registerImages(app, users.isBanned);

app.get('/media/:id/:name', (req, res, next) => {
  const { id, name } = req.params;
  if (!idPattern.test(id)) return problem(res, 404, '文件不存在。');
  const job = db.prepare('SELECT state,owner FROM jobs WHERE id=? AND deleted_at IS NULL').get(id);
  const scope = name === 'output.mp4' ? (job?.state === 'READY' ? 'media' : 'review')
    : ['preview.webm', 'poster.jpg'].includes(name) ? 'media' : 'provider';
  const canRead = (
    (name === 'output.mp4' && ['READY', 'REVIEW'].includes(job?.state)) ||
    ((name === 'poster.jpg' || (name === 'preview.webm' && !config.live)) && job?.state === 'READY') ||
    (['portrait.jpg', 'voice-0.wav'].includes(name) && job?.state === 'AVATAR')
  ) && verify(req.query.token, scope) === id + '/' + name;
  if (!canRead) return problem(res, 404, '文件链接失效，请刷新作品后重试。');
  if (scope === 'media' && users.isBanned(job.owner)) return problem(res, 404, '文件链接失效。');
  if (job.state === 'READY' && delivery.read(id).held) return problem(res, 404, '该作品正在复核，暂不可下载。');
  res.set('Cache-Control', 'private, no-store');
  res.sendFile(resolve(media.jobPath(id), name), { cacheControl: false, dotfiles: 'allow' }, error => {
    if (!error) return;
    if (req.method === 'GET' && name === 'output.mp4' && job.state === 'READY' &&
        error.status !== 416 && !['ECONNABORTED', 'ECONNRESET', 'EPIPE'].includes(error.code)) {
      try { operations.health.recordDownloadFailure(); }
      catch (recordError) { console.error('Download counter:', recordError.code || recordError.name); }
    }
    next(error);
  });
});

app.use('/api', (req, res, next) => {
  req.owner = verify((req.get('authorization') || '').replace(/^Bearer /, ''), 'session');
  res.set('Cache-Control', 'no-store');
  if (!req.owner) return problem(res, 401, '请重新登录。');
  if (!users.acceptsSession(req.owner)) return problem(res, 403, '该账号已封禁，请联系运营。');
  next();
});

app.use('/api', users.accountRouter);
app.use('/api', commerce.router);
app.get('/api/account/ledger', (req, res) => {
  const events = [];
  const hasTable = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  if (hasTable('user_point_entries')) {
    const adminDocs = db.prepare(`
      SELECT d.action, d.reference, d.reason, d.actor, d.created, p.delta, p.balance
      FROM user_point_entries p JOIN user_admin_documents d ON d.id=p.document
      WHERE p.owner=? ORDER BY d.created DESC LIMIT 20
    `).all(req.owner);
    for (const row of adminDocs) {
      const selfService = row.actor === 'self-service';
      events.push({
        kind: 'points_admin',
        title: selfService
          ? (row.reason || (row.action === 'membership.grant' ? '自助开通会员' : '自助积分充值'))
          : (row.action === 'membership.grant' ? '会员套餐积分发放' : row.delta >= 0 ? '运营增加积分' : '运营扣减积分'),
        detail: selfService ? '' : (row.reason || row.reference),
        pointsDelta: row.delta,
        status: '已入账',
        created: row.created,
      });
    }
  }
  const ledgerTargetTitle = (row, fallbackVideo, fallbackImage) => {
    if (row.kind === 'image') {
      if (row.imageKind === 'avatar') return 'AI 专属形象生成';
      if (row.imageKind === 'product') return 'AI 产品图生成';
      if (row.imageKind === 'environment') return 'AI 环境图生成';
      return fallbackImage;
    }
    if (row.jobInput) {
      try {
        const parsed = JSON.parse(row.jobInput);
        if (parsed?.facts?.dish) return `视频 · ${parsed.facts.dish}`;
        if (parsed?.templateName) return `视频 · ${parsed.templateName}`;
      } catch {}
    }
    return fallbackVideo;
  };
  if (hasTable('points_usage')) {
    const used = db.prepare(`
      SELECT u.kind, u.points,
             COALESCE(j.state, i.state) AS state,
             COALESCE(j.created, i.created) AS created,
             j.input AS jobInput,
             i.kind AS imageKind
      FROM points_usage u
      LEFT JOIN jobs j ON u.kind='video' AND j.id=u.target_id
      LEFT JOIN image_requests i ON u.kind='image' AND i.id=u.target_id
      WHERE u.owner=? ORDER BY created DESC LIMIT 20
    `).all(req.owner);
    for (const row of used) {
      const title = ledgerTargetTitle(row, 'AI 视频积分消耗', 'AI 生图积分消耗');
      const status = row.state === 'READY' ? '已扣减' : row.state === 'FAILED' ? '失败已退还' : '冻结中';
      events.push({
        kind: 'points_usage',
        title,
        pointsDelta: row.state === 'FAILED' ? 0 : -row.points,
        pointsAmount: row.points,
        status,
        created: row.created || Date.now(),
      });
    }
  }
  if (alipay && hasTable('alipay_credits')) {
    const credits = db.prepare('SELECT amount_fen, credited, trade_no FROM alipay_credits WHERE owner=? ORDER BY credited DESC LIMIT 20').all(req.owner);
    for (const row of credits) {
      events.push({
        kind: 'wallet_credit',
        title: '支付宝钱包充值',
        detail: row.trade_no ? `单号尾号 ${row.trade_no.slice(-6)}` : '',
        amountFenDelta: row.amount_fen,
        status: '已到账',
        created: row.credited,
      });
    }
    const spent = db.prepare(`
      SELECT u.kind, u.amount_fen,
             COALESCE(j.state, i.state) AS state,
             COALESCE(j.created, i.created) AS created,
             j.input AS jobInput,
             i.kind AS imageKind
      FROM wallet_usage u
      LEFT JOIN jobs j ON u.kind='video' AND j.id=u.target_id
      LEFT JOIN image_requests i ON u.kind='image' AND i.id=u.target_id
      WHERE u.owner=? ORDER BY created DESC LIMIT 20
    `).all(req.owner);
    for (const row of spent) {
      const title = ledgerTargetTitle(row, 'AI 视频钱包消费', 'AI 生图钱包消费');
      const status = row.state === 'READY' ? '已扣费' : row.state === 'FAILED' ? '失败已释放' : '预占中';
      events.push({
        kind: 'wallet_usage',
        title,
        amountFenDelta: row.state === 'FAILED' ? 0 : -row.amount_fen,
        amountFen: row.amount_fen,
        status,
        created: row.created || Date.now(),
      });
    }
  }
  if (hasTable('commerce_orders')) {
    const purchases = db.prepare("SELECT title, amount_fen, paid_at, created FROM commerce_orders WHERE owner=? AND channel='wallet' AND status='PAID' ORDER BY paid_at DESC LIMIT 20").all(req.owner);
    for (const row of purchases) {
      events.push({
        kind: 'wallet_commerce',
        title: `余额购买 · ${row.title}`,
        amountFenDelta: -row.amount_fen,
        amountFen: row.amount_fen,
        status: '已完成',
        created: row.paid_at || row.created,
      });
    }
  }
  events.sort((a, b) => (b.created || 0) - (a.created || 0));
  res.json({ items: events.slice(0, 30) });
});
const voicePreviewDir = resolve(config.dataDir, 'voice-previews');
const voiceSamples = {
  zh: {
    standard: '欢迎来到本店，今天主推这道招牌美食！',
    yue: '欢迎嚟到我哋铺头，今日推介呢道招牌美食！',
    sichuan: '欢迎来到我们店，今天安利这道巴适得很的招牌菜！',
    dongbei: '欢迎来到咱家小店，今儿推荐这道贼拉香的招牌菜！',
  },
  en: { standard: 'Welcome in! Today we are featuring our signature dish.' },
  es: { standard: 'Bienvenidos, hoy te presentamos nuestro plato estrella.' },
};
app.post('/api/studio/voice-preview', async (req, res) => {
  const { language = 'zh', voice = 'natural', accent = 'standard' } = req.body || {};
  if (!providers.languages.some(item => item.id === language) || !providers.validVoice(voice, accent, language)) {
    return problem(res, 400, '请选择有效的配音音色或方言口音。');
  }
  const sampleText = voiceSamples[language]?.[accent] || voiceSamples.zh.standard;
  if (!providers.speechReady) {
    return res.status(503).json({ message: '当前服务未开启在线配音，使用系统语音试听。', sampleText });
  }
  const voiceObj = providers.voices.find(item => item.id === voice);
  const file = resolve(voicePreviewDir, `${language}_${voice}_${accent}.wav`);
  try {
    mkdirSync(voicePreviewDir, { recursive: true });
    if (!existsSync(file)) {
      const tmp = resolve(voicePreviewDir, `${language}_${voice}_${accent}_${randomUUID()}.wav`);
      await providers.speech(sampleText, tmp, language, '女', voiceObj, accent);
      const bytes = await readFile(tmp);
      await writeFile(file, bytes);
      await rm(tmp, { force: true });
    }
    res.set('Cache-Control', 'private, max-age=86400');
    res.type('audio/wav').send(await readFile(file));
  } catch {
    return res.status(503).json({ message: '在线配音暂时不可用，使用系统语音试听。', sampleText });
  }
});
mountPaymentAccount(app, alipay);
catalog.registerCatalog(app, alipay, controls, pointsUsage);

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
    if (config.live || (process.env.MODERATION_URL && process.env.MODERATION_TOKEN)) {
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

require('./screenshots').register(app, upload, savePhoto, users.isBanned);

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

function parseFacts(body, template = false) {
  const { shop, dish, detail = '' } = body || {};
  if ([shop, dish, detail].some(value => typeof value !== 'string')) return null;
  const clean = { shop: shop.trim(), dish: dish.trim(), detail: detail.trim() };
  if (template) {
    for (const [name, limit] of [['address', 60], ['intro', 80]]) {
      if (body[name] === undefined) continue;
      if (typeof body[name] !== 'string' || body[name].trim().length > limit) return null;
      if (body[name].trim()) clean[name] = body[name].trim();
    }
  }
  return clean.shop && clean.shop.length <= 20 && clean.dish && clean.dish.length <= 20 &&
    clean.detail.length <= (template ? 120 : 36) ? clean : null;
}

app.post('/api/draft', allowGeneration, async (req, res) => {
  const facts = req.body?.studio === true || req.body?.productId
    ? catalog.draftFacts(req.owner, req.body.productId ?? '') : parseFacts(req.body);
  if (!facts) return problem(res, 400, '请填写 20 字以内的店名和菜名，卖点最多 36 字。');
  const { language = 'zh', idea = '', templateId = '', direct = false, avatarMode = 'custom', variant = 0 } = req.body || {};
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
  res.json({ lines: await providers.draft(facts, { language, idea: idea.trim(), productionTemplate: template, avatarMode, variant }) });
});

function jobResponse(row) {
  const input = JSON.parse(row.input);
  const deliveryHeld = row.state === 'READY' && delivery.read(row.id).held;
  const deliverable = row.state === 'READY' && !deliveryHeld;
  return {
    id: row.id, state: row.state === 'PREPARING' ? 'QUEUED' : row.state, created: row.created, error: row.error,
    ...(deliveryHeld ? { deliveryHeld: true } : {}),
    title: input.facts.shop + ' · ' + input.facts.dish,
    mode: input.mode,
    ...(input.templateGeneration ? { generationKind: (input.presenterRemix ? 'presenter-' : 'template-') +
      (input.provider === 'apimart' ? 'magi2' : 'preview'), templateCopy: input.templateCopy,
      ...(input.presenterRemix ? { presenterCopy: input.templateCopy } : {}) } : {}),
    aspectRatio: input.aspectRatio || '9:16',
    topic: input.topic || null,
    templateName: input.templateName || findTemplate(input.templateId)?.name || null,
    retryDraft: {
      templateId: input.templateId || '',
      shop: input.facts?.shop || '',
      dish: input.facts?.dish || '',
      detail: input.facts?.detail || '',
      address: input.facts?.address || '',
      intro: input.facts?.intro || '',
      aspectRatio: input.aspectRatio || '9:16',
      language: input.language || 'zh',
      voice: input.voice || 'natural',
      accent: input.accent || 'standard',
      templateCopy: input.templateCopy || '',
      storyboard: input.storyboard || '',
      avatarMode: input.avatarMode || 'auto',
    },
    videoUrl: deliverable ? assetUrl(row.id, 'output.mp4') : null,
    previewUrl: deliverable && !config.live && existsSync(resolve(media.jobPath(row.id), 'preview.webm'))
      ? assetUrl(row.id, 'preview.webm') : null,
    posterUrl: deliverable && existsSync(resolve(media.jobPath(row.id), 'poster.jpg'))
      ? assetUrl(row.id, 'poster.jpg') : null,
  };
}

app.get('/api/jobs', (req, res) => {
  const limitRaw = Number(req.query.limit);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50) : 30;
  const before = Number(req.query.before);
  const rows = Number.isFinite(before) && before > 0
    ? db.prepare('SELECT * FROM jobs WHERE owner=? AND deleted_at IS NULL AND created<? ORDER BY created DESC LIMIT ?').all(req.owner, before, limit + 1)
    : db.prepare('SELECT * FROM jobs WHERE owner=? AND deleted_at IS NULL ORDER BY created DESC LIMIT ?').all(req.owner, limit + 1);
  res.set('X-Has-More', rows.length > limit ? '1' : '0');
  res.json(rows.slice(0, limit).map(jobResponse));
});
const ownedJob = db.prepare('SELECT * FROM jobs WHERE owner=? AND id=?');
app.get('/api/jobs/:id', (req, res) => {
  const row = ownedJob.get(req.owner, req.params.id);
  if (!row || row.deleted_at != null) return problem(res, 404, '找不到这条作品。');
  res.json(jobResponse(row));
});
app.delete('/api/jobs/:id', (req, res) => {
  const row = ownedJob.get(req.owner, req.params.id);
  if (!row) return problem(res, 404, '找不到这条作品。');
  if (row.deleted_at != null) return res.sendStatus(204);
  if (row.state !== 'READY' && row.state !== 'FAILED') {
    return problem(res, 409, '生成中的任务请等待完成后再删除。');
  }
  // Wallet settlement, duplicate requests and daily quotas all depend on the original task.
  db.prepare('UPDATE jobs SET deleted_at=? WHERE owner=? AND id=?').run(Date.now(), req.owner, req.params.id);
  res.sendStatus(204);
});

function prepareVideo(owner, body = {}, topic) {
  if (findTemplate(body.templateId)?.remix) return { error: '请在固定模板的复刻页按镜头选择素材。' };
  const selected = Object.hasOwn(body, 'productId')
    ? catalog.selection(owner, body.productId, body.avatarId, body.excludedAssets) : null;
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
function replyToVideoRequest(res, row) {
  if (row.deleted_at != null) return problem(res, 410, '该请求生成的作品已删除。');
  return res.status(202).json(jobResponse(row));
}
function queueVideo(res, owner, key, input, metered = false, expectedProviderVersion) {
  const parsed = JSON.parse(input);
  const billingMode = metered === true ? 'wallet' : typeof metered === 'string' ? metered : parsed.paymentMethod;
  const outcome = transaction(() => {
    const existing = lookup.get(owner, key);
    if (existing) return { row: existing, replayed: true };
    if (!controls.enabled('generation')) return { status: 503, message: generationPaused };
    if (expectedProviderVersion !== undefined && expectedProviderVersion !== config.providerVersion) {
      return { status: 409, message: '生成服务配置已更新，请重新确认本次生成。' };
    }
    const pending = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state NOT IN ('READY','FAILED') AND owner=?").get(owner);
    const queue = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state NOT IN ('READY','FAILED')").get();
    const profile = users.selfView(owner);
    const maxPending = !profile?.memberActive ? 2 : profile.memberPlan === 'yearly' ? 4 : 3;
    if (pending.n >= maxPending || queue.n >= 24) return { message: '待生成任务已满，请等待现有任务完成。' };
    if ((config.live || config.android) && (!billingMode || process.env.LIVE_USER_RENDER_LIMIT)) {
      const since = Date.now() - 86400000;
      const user = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE owner=? AND created>=?').get(owner, since);
      const total = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE created>=?').get(since);
      if (user.n >= config.userLimit || total.n >= config.studioLimit) {
        return { message: '近 24 小时的试用生成额度已用完，请稍后再试。' };
      }
    }
    const id = randomUUID();
    const now = Date.now();
    if (billingMode === 'wallet') {
      if (!alipay.usage.reserve({ owner, kind: 'video', request: key, id, fingerprint: parsed.fingerprint,
        duration: parsed.paidDuration, template: Boolean(parsed.paidTemplate) })) {
        return { status: 402, message: '可用余额不足，请先充值。' };
      }
    } else if (billingMode === 'points') {
      if (!pointsUsage.reserve({ owner, kind: 'video', request: key, id, fingerprint: parsed.fingerprint,
        duration: parsed.paidDuration, template: Boolean(parsed.paidTemplate) })) {
        return { status: 402, message: '可用积分不足，请先充值积分。' };
      }
    }
    db.prepare("INSERT INTO jobs (id, owner, request, input, state, created, updated) VALUES (?,?,?,?,'QUEUED',?,?)")
      .run(id, owner, key, input, now, now);
    return { row: lookup.get(owner, key), replayed: false };
  });
  if (!outcome.row) return problem(res, outcome.status || 429, outcome.message);
  if (outcome.replayed) {
    res.locals.replayed = true;
    let samePayload = outcome.row.input === input;
    if (!samePayload && parsed.fingerprint) {
      try { samePayload = JSON.parse(outcome.row.input)?.fingerprint === parsed.fingerprint; } catch {}
    }
    if (!samePayload) return problem(res, 409, '此请求编号已用于另一条作品。');
  } else if (outcome.row.input !== input) {
    return problem(res, 409, '此请求编号已用于另一条作品。');
  }
  replyToVideoRequest(res, outcome.row);
  if (!outcome.replayed) void media.drain().catch(error => console.error('Queue:', error.name));
}

if (config.android || config.mode === 'preview') {
  app.post(['/api/template-reels','/api/android/reels'], (req, res, next) => {
    const key = req.get('Idempotency-Key');
    if (!key || !/^[a-zA-Z0-9_-]{8,100}$/.test(key) || key.startsWith('checkout-')) {
      return problem(res, 400, '生成请求编号无效。');
    }
    if (!controls.enabled('generation') && !lookup.get(req.owner, key)) return problem(res, 503, generationPaused);
    res.locals.providerVersion = config.providerVersion;
    next();
  });
  require('./template-reels').registerTemplateReels(app, { lookup, replyToVideoRequest, queueVideo, parseFacts, controls });
}

if (config.android) {
  app.get('/api/android/capabilities', (req, res) => res.json(androidCapabilities(req.owner)));
  app.post('/api/android/product-prompt', allowGeneration, async (req, res) => {
    const description = req.body?.description;
    if (typeof description !== 'string' || !description.trim() || description.length > 300) {
      return problem(res, 400, '请填写 1–300 字的产品描述。');
    }
    await providers.moderate('text', { text: description.trim() });
    res.json({ prompt: await providers.optimizeProductPrompt(description) });
  });
  app.post('/api/android/storyboard', allowGeneration, async (req, res) => {
    const { idea, language = 'zh', templateId = '', avatarMode = 'custom', variant = 0 } = req.body || {};
    const template = templateId && findTemplate(templateId);
    const facts = parseFacts(req.body, Boolean(template));
    if (template && !facts) return problem(res, 400, '店名和产品名限20字，补充要求限120字，地址限60字，环境介绍限80字。');
    if (!facts || typeof idea !== 'string' || !idea.trim() || idea.length > 300 ||
        (templateId && !template) || !providers.languages.some(item => item.id === language)) {
      return problem(res, 400, '请填写 1–300 字的视频想法，并核对出片设置。');
    }
    const plan = template ? generationPlan(template, template.duration ?? config.apimart?.duration ?? 8, req.body.aspectRatio || '9:16', avatarMode !== 'none') : null;
    const lines = await providers.draft(facts, { language, idea: idea.trim(), productionTemplate: plan, avatarMode, variant });
    const visualCue = providers.getVisualCue(lines);
    const shotDirections = providers.getShotDirections(lines);
    res.json({
      storyboard: storyboardText(idea, lines, template?.order, { template, visualCue, shotDirections, avatarMode }),
      ...(visualCue ? { visualCue } : {}),
      ...(shotDirections.length ? { shotDirections } : {}),
      skills: providers.listSkills().filter(s => s.stage !== 'image-prompt').map(s => s.key),
      ...(template ? { templateCopy: template.order.map(i => lines[i]).join(language === 'en' ? ' ' : '') } : {}),
    });
  });
}
if (config.android || config.mode === 'preview') {
  const androidUpload = multer({
    dest: media.uploadsDir,
    limits: { files: 13, fields: 1, fileSize: 2 * 1024 * 1024, fieldSize: 8192 },
  });
  const ownedGeneratedAvatar = db.prepare("SELECT id FROM assets WHERE owner=? AND id=? AND kind='avatar' AND generated=1");
  app.post('/api/android/reels', androidUpload.array('image', 13), async (req, res) => {
    const providerVersion = res.locals.providerVersion;
    const files = req.files || [];
    const normalized = [];
    let accepted = false;
    try {
      const key = req.get('Idempotency-Key');
      let manifest;
      try { manifest = JSON.parse(req.body?.manifest); } catch { return problem(res, 400, '生成请求格式不正确。'); }
      const {
        environmentCount, productCount, preset, generatedAvatarId, avatarMode, lines, storyboard, aspectRatio = '9:16', language = 'zh', voice = 'natural',
        accent = 'standard', templateId = '', videoModel = 'standard', generatedProduct = false, visualCue, shotDirections,
      } = manifest || {};
      const template = templateId && findTemplate(templateId);
      const facts = parseFacts(manifest, Boolean(template));
      if (template && !facts) return problem(res, 400, '店名和产品名限20字，补充要求限120字，地址限60字，环境介绍限80字。');
      const presenterRemix = template?.presenterRemix;
      const fixed = presenterRemix || template?.aiRemix;
      if (config.mode === 'preview' && !template) return problem(res, 400, '本地模板试剪需要选择模板。');
      if (template?.remix && !fixed) return problem(res, 400, '请在固定模板的复刻页按镜头选择素材。');
      if (config.android && fixed && !config.apimart) return problem(res, 503, '此模板的 AI 生成需要启用 Magi-2。');
      if (config.android && !config.androidStandardRender) return problem(res, 503, '自由创作的出片服务尚未配置。');
      const noAvatar = avatarMode === 'none';
      const host = noAvatar ? null : catalog.presets.find(item => item.id === preset && item.id !== 'host-configured');
      if (generatedAvatarId !== undefined && ((!config.apimart && !(template && config.mode === 'preview')) || noAvatar || preset !== undefined ||
          typeof generatedAvatarId !== 'string' || !idPattern.test(generatedAvatarId))) {
        return problem(res, 400, '请选择有效的 AI 出镜形象。');
      }
      const modern = storyboard !== undefined;
      if (modern && !fixed && (typeof storyboard !== 'string' || !storyboard.trim() || storyboard.length > 1200)) {
        return problem(res, 400, '请核对提交的分镜。');
      }
      const copyField = manifest?.templateCopy ?? manifest?.presenterCopy;
      if (manifest?.templateCopy !== undefined && manifest?.presenterCopy !== undefined && manifest.templateCopy !== manifest.presenterCopy) {
        return problem(res, 400, '请确认本条视频使用的口播。');
      }
      if (template && copyField !== undefined && (typeof copyField !== 'string' || [...copyField].length > 192)) {
        return problem(res, 400, '模板口播需在192字以内。');
      }
      if (visualCue !== undefined && (typeof visualCue !== 'string' || [...visualCue.trim()].length > 200)) {
        return problem(res, 400, '导演画面提示需在200字以内。');
      }
      if (shotDirections !== undefined && (!Array.isArray(shotDirections) || shotDirections.length > 8 ||
          shotDirections.some(item => typeof item !== 'string' || [...item.trim()].length > 160))) {
        return problem(res, 400, '逐镜画面指引格式无效。');
      }
      const cleanVisualCue = typeof visualCue === 'string' && visualCue.trim() ? visualCue.trim() : '';
      const cleanShotDirections = Array.isArray(shotDirections) ? shotDirections.map(item => item.trim()).filter(Boolean) : [];
      const useTemplateCopy = Boolean(template && (fixed || copyField?.trim() || (!modern && !Array.isArray(lines))));
      const validScript = useTemplateCopy || (modern ? typeof storyboard === 'string' && storyboard.trim().length > 0 && storyboard.length <= 1200 :
        Array.isArray(lines) && lines.length === 3 && lines.every(line => typeof line === 'string' && line.trim().length <= 64 && (templateId || line.trim())) && lines.some(line => line.trim()));
      const consentedPortrait = template && !noAvatar && !host && !generatedAvatarId && manifest.portraitConsent === true;
      if ((presenterRemix && noAvatar) || (fixed && aspectRatio !== fixed.aspectRatio) ||
          (template && (config.apimart || config.mode === 'preview') && ((!noAvatar && !host && !generatedAvatarId && !consentedPortrait) ||
          environmentCount !== 1 || productCount !== 1))) {
        return problem(res, 400, '请确认模板画幅、出镜授权，并各选择一张门店场景图和产品图。');
      }
      if (config.apimart && ((!noAvatar && !host && !generatedAvatarId && !consentedPortrait) || manifest?.cloudMediaConsent !== true)) {
        return problem(res, 400, '云端出片请确认出镜设置，并在 Android App 确认允许将本次素材发给 APIMart。');
      }
      if (!facts || ![environmentCount, productCount].every(count => Number.isInteger(count) && count >= 1 && count <= 6) ||
          (avatarMode !== undefined && !['auto', 'custom', 'none'].includes(avatarMode)) ||
          (noAvatar && preset !== undefined) ||
          (!noAvatar && preset !== undefined && !host) ||
          files.length !== environmentCount + productCount + (noAvatar || host || generatedAvatarId ? 0 : 1) ||
          (templateId && !findTemplate(templateId)) || !providers.languages.some(item => item.id === language) ||
          !providers.validVoice(voice, accent, language) || !providers.videoModels.some(model => model.id === videoModel) ||
          !['9:16', '16:9'].includes(aspectRatio) || !validScript) {
        return problem(res, 400, '请核对门店、菜品、素材、出镜设置、文案和输出画幅。');
      }
      // This workflow assigns one reference to each role in the generated prompt.
      if (config.apimart && (environmentCount > 1 || productCount > 1)) {
        return problem(res, 400, 'APIMart 出片每次只使用一张门店图和一张产品图，请移除多余素材后重试。');
      }
      const autoDraft = useTemplateCopy && !copyField?.trim() && config.apimart && providers.scriptAI;
      const templateCopy = useTemplateCopy && !autoDraft ? copyField?.trim() || defaultPresenterCopy(facts, language) : undefined;
      const narration = useTemplateCopy ? (templateCopy ? [templateCopy] : []) : modern ? storyboardSpeech(storyboard, template?.order) : lines.map(line => line.trim());
      if (!useTemplateCopy && modern && !config.apimart) {
        if (!narration.some(Boolean)) return problem(res, 400, '请用「口播：台词」标明需要配音的文字。');
        if (narration.some(line => [...line].length > 64)) return problem(res, 400, '每个镜头的口播最多 64 字，请缩短台词。');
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
          ? replyToVideoRequest(res, existing) : problem(res, 409, '此请求编号已用于另一条作品。');
      };
      if (replay()) return;
      if (!controls.enabled('generation')) return problem(res, 503, generationPaused);
      if (generatedAvatarId && !ownedGeneratedAvatar.get(req.owner, generatedAvatarId)) {
        return problem(res, 400, '此 AI 出镜形象不可用，请重新选择。');
      }
      const split = environmentCount + productCount;
      const walletMetered = alipay?.billing(req.owner) === true;
      const duration = fixed?.duration ?? template?.duration ?? config.apimart?.duration ?? 8;
      const charge = resolveBilling({
        kind: 'video',
        duration,
        template: Boolean(template),
        owner: req.owner,
        walletMetered,
        pointsUsage,
        strictPoints: process.env.POINTS_BILLING === '1',
        paymentMethod: manifest.paymentMethod,
        walletQuoteFen: manifest.walletQuoteFen,
        pointsQuote: manifest.pointsQuote,
        supportsVideo: Boolean(config.apimart),
      });
      if (charge.status) return problem(res, charge.status, charge.message);
      const chargeMode = charge.mode === 'free' ? null : charge.mode;
      const editedStoryboard = modern && !fixed ? (useTemplateCopy ? storyboardVisuals(storyboard) : storyboard.trim()) : '';
      const modTexts = [templateCopy, editedStoryboard, cleanVisualCue, ...cleanShotDirections,
        ...(!useTemplateCopy && Array.isArray(narration) ? narration : []), facts.shop, facts.dish, facts.detail].filter(Boolean);
      if (modTexts.length) {
        await providers.moderate('text', { text: modTexts.join('\n') });
      }
      const imgModActive = Boolean(config.live || (process.env.MODERATION_URL && process.env.MODERATION_TOKEN));
      for (const [index, file] of files.entries()) {
        const id = randomUUID();
        normalized.push(id);
        const dest = media.assetsPath(id);
        try {
          if (index < split) await normalizeAlbumImage(file.path, dest, media.normalizeImage, config.ffmpeg);
          else await media.normalizeImage(file.path, dest);
        } catch { return problem(res, 422, '素材中有无法读取的照片，请重新选择。'); }
        if (imgModActive) {
          await providers.moderate('image', { imageBase64: (await readFile(dest)).toString('base64'), mime: 'image/jpeg' });
        }
      }
      if (replay()) return;
      const canLocalTemplate = !config.apimart && (config.mode === 'preview' || (config.androidStandardRender && environmentCount === 1 && productCount === 1));
      queueVideo(res, req.owner, key, JSON.stringify({
        mode: config.mode, fingerprint, facts, aspectRatio, lines: narration,
        ...(template && (config.apimart || canLocalTemplate) ? { templateGeneration: generationPlan(template, duration, aspectRatio, !noAvatar),
          templateName: template.name, templateCopy: templateCopy ?? (!useTemplateCopy && !modern ? template.order.map(i => narration[i]).filter(Boolean).join(language === 'en' ? ' ' : '') : undefined),
          ...(autoDraft ? { templateDraft: 'pending' } : {}),
          ...(presenterRemix ? { presenterRemix } : {}), ...(consentedPortrait ? { portraitConsent: true } : {}),
          ...(canLocalTemplate ? { provider: 'template-preview' } : {}) } : {}),
        ...(cleanVisualCue ? { visualCue: cleanVisualCue } : {}),
        ...(cleanShotDirections.length ? { shotDirections: cleanShotDirections } : {}),
        ...(editedStoryboard ? { storyboard: editedStoryboard } : {}),
        ...(config.apimart ? { provider: 'apimart', providerModel: config.apimart.model,
          providerDuration: duration, cloudMediaConsent: true } : {}),
        ...(chargeMode ? { paidDuration: duration, ...(template ? { paidTemplate: true } : {}), paymentMethod: chargeMode } : {}),
        language, voice, accent, templateId, videoModel, generatedProduct: generatedProduct === true,
        avatarMode: noAvatar ? 'none' : avatarMode || 'auto',
        environment: normalized.slice(0, environmentCount),
        productPhotos: normalized.slice(environmentCount, split),
        avatar: noAvatar ? null : (host ? { preset: host.id, gender: host.gender } : { asset: generatedAvatarId || normalized[split] }),
      }), chargeMode || false, providerVersion);
      accepted = res.statusCode === 202 && !res.locals.replayed;
    } finally {
      const temporary = files.map(file => file.path);
      if (!accepted) temporary.push(...normalized.map(media.assetsPath));
      await Promise.allSettled(temporary.map(path => rm(path, { force: true })));
    }
  });
}

if (config.mode === 'preview') {
  const pricing = providers.previewCheckout;
  const getOrder = db.prepare('SELECT * FROM checkout_orders WHERE owner=? AND id=?');
  const orderKey = id => 'checkout-' + id;
  function orderResponse(order) {
    const job = lookup.get(order.owner, orderKey(order.id));
    if (job?.deleted_at != null) return null;
    return {
      id: order.id, amount: order.amount, expires: order.expires, path: '/?checkout=' + order.id,
      jobId: job?.id || null,
      topic: JSON.parse(order.input).topic || null,
    };
  }
  function quoteAmount(topic) {
    return topic === pricing.topic ? pricing.promotion : pricing.standard;
  }
  function unavailableOrder(result) {
    if (!result) return '这笔订单生成的作品已删除。';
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
    const now = Date.now();
    const order = {
      id: randomUUID(), owner: req.owner, input, amount: quoteAmount(appliedTopic),
      created: now, expires: now + 15 * 60000,
    };
    const created = transaction(() => {
      if (!controls.enabled('payment')) return false;
      // Keep order references for support after expiry, without retaining the abandoned production input.
      db.prepare("UPDATE checkout_orders SET input='{}' WHERE expires<? AND owner=? AND input<>'{}' AND NOT EXISTS (SELECT 1 FROM jobs WHERE owner=checkout_orders.owner AND request='checkout-'||checkout_orders.id)")
        .run(Date.now(), req.owner);
      db.prepare('INSERT INTO checkout_orders (id,owner,input,amount,expires,created) VALUES (?,?,?,?,?,?)')
        .run(order.id, order.owner, order.input, order.amount, order.expires, order.created);
      return true;
    });
    if (!created) return problem(res, 503, paymentPaused);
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
    if (_req.path === '/api/template-reels') {
      return problem(res, error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, '请按模板要求的数量上传素材。每张照片最大 2 MB，过程视频最大 32 MB。');
    }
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

function startQueue() {
  media.resume();
  void media.drain().catch(error => console.error('Queue:', error.name));
  const sweep = () => void runMediaCleanup({ db, jobsDir: media.jobsDir, uploadsDir: media.uploadsDir }).catch(() => {});
  setTimeout(sweep, 30000).unref();
  setInterval(sweep, 6 * 3600 * 1000).unref();
}
if (require.main === module) {
  app.listen(config.port, config.bind, () => {
    console.log('Shop Reel ' + config.mode + ' | ' + config.base);
    startQueue();
  });
}
module.exports = { app, startQueue };

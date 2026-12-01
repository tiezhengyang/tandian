const { randomUUID, createHash } = require('node:crypto');
const { RATES } = require('./wallet-usage');
const { resolve, join } = require('node:path');
const { readFile, writeFile, rm } = require('node:fs/promises');
const config = require('./config');
const { db, transaction } = require('./db');
const { sign, verify } = require('./auth');
const providers = require('./providers');
const media = require('./render');
const { findTemplate, listTemplates } = require('./templates');
const dianping = require('./dianping');

const presets = [
  { id: 'host-street', name: '小满', age: '青年', gender: '女', look: '东亚', skin: '浅肤色', style: '抖音探店' },
  { id: 'host-cafe', name: '阿岸', age: '青年', gender: '男', look: '东亚', skin: '浅肤色', style: '小红书日常' },
  { id: 'host-bistro', name: '露西亚', age: '青年', gender: '女', look: '东亚', skin: '中等肤色', style: 'INS 生活方式' },
  { id: 'host-lin', name: '林晓', age: '青年', gender: '女', look: '东亚', skin: '浅肤色', style: '小红书日常' },
  { id: 'host-chen', name: '陈远', age: '中年', gender: '男', look: '东亚', skin: '中等肤色', style: '抖音探店' },
  { id: 'host-kai', name: '小凯', age: '青年', gender: '男', look: '东亚', skin: '浅肤色', style: '抖音探店' },
  { id: 'host-mara', name: '玛拉', age: '中年', gender: '女', look: '非裔', skin: '深肤色', style: 'INS 生活方式' },
  { id: 'host-anika', name: '安妮卡', age: '青年', gender: '女', look: '南亚', skin: '中等肤色', style: '小红书日常' },
  { id: 'host-daniel', name: '丹尼尔', age: '银龄', gender: '男', look: '欧洲', skin: '浅肤色', style: 'INS 生活方式' },
  { id: 'host-mei', name: '梅姐', age: '银龄', gender: '女', look: '东亚', skin: '浅肤色', style: '小红书日常' },
  { id: 'host-mateo', name: '马特奥', age: '中年', gender: '男', look: '拉美', skin: '中等肤色', style: '抖音探店' },
];
const approvedPortrait = process.env.AVATAR_IMAGE_PATH;
if (config.live && approvedPortrait) {
  presets.push({ id: 'host-configured', name: '品牌网红', description: '品牌专属形象' });
}

function presetPath(id) {
  return id === 'host-configured' ? resolve(approvedPortrait) : join(__dirname, '..', 'miniprogram', 'assets', id + '.jpg');
}

const { imageAI, imageEditAI } = providers;
const idPattern = /^[a-f0-9-]{36}$/;
const invalid = (res, message, status = 400) => res.status(status).json({ message });
const getAsset = db.prepare('SELECT * FROM assets WHERE owner=? AND id=? AND kind=?');
const getStore = db.prepare('SELECT name,address,intro FROM stores WHERE owner=?');
const getProduct = db.prepare('SELECT * FROM products WHERE owner=? AND id=?');
const getEnvironment = db.prepare("SELECT * FROM assets WHERE owner=? AND kind='environment' ORDER BY created,id");
const getDraft = db.prepare('SELECT product AS productId,avatar AS avatarId,language,idea,lines FROM studio_drafts WHERE owner=?');
const getSettings = db.prepare('SELECT template AS templateId,voice,accent FROM studio_settings WHERE owner=?');
const setDraftProduct = db.prepare(`INSERT INTO studio_drafts (owner,product) VALUES (?,?)
  ON CONFLICT(owner) DO UPDATE SET product=excluded.product`);
const setDraftAvatar = db.prepare(`INSERT INTO studio_drafts (owner,avatar,language) VALUES (?,?,?)
  ON CONFLICT(owner) DO UPDATE SET avatar=excluded.avatar,language=excluded.language`);
const setDraftCopy = db.prepare(`INSERT INTO studio_drafts (owner,idea,lines) VALUES (?,?,?)
  ON CONFLICT(owner) DO UPDATE SET idea=excluded.idea,lines=excluded.lines`);
const insertAsset = db.prepare('INSERT INTO assets (id, owner, created, kind, generated) VALUES (?,?,?,?,?)');
const imageStatus = db.prepare('UPDATE image_requests SET state=?,error=? WHERE id=?');

async function completeImage(id, owner, kind, description, reference) {
  const source = join(media.uploadsDir, id + '.image');
  const target = media.assetsPath(id);
  let saved = false;
  try {
    const data = reference ? (await readFile(media.assetsPath(reference.id))).toString('base64') : undefined;
    await writeFile(source, await providers.image(kind, description, data));
    await media.normalizeImage(source, target);
    if (config.live) await providers.moderate('image', { imageBase64: (await readFile(target)).toString('base64') });
    transaction(() => {
      insertAsset.run(id, owner, Date.now(), kind, 1);
      imageStatus.run('READY', null, id);
    });
    saved = true;
  } catch (error) {
    console.error('Image request failed', id, error.code || error.name);
    imageStatus.run('FAILED', '图片生成或审核未通过，请修改描述后重试。', id);
  } finally {
    await rm(source, { force: true });
    if (!saved) await rm(target, { force: true });
  }
}

function imageUrl(id) {
  return config.base + '/studio-image/' + id + '?token=' + sign('studio-image', id, 86400);
}

function assetResponse(asset) {
  return { id: asset.id, url: imageUrl(asset.id), generated: Boolean(asset.generated) };
}

function productResponse(row, owner) {
  return {
    id: row.id, name: row.name, detail: row.detail,
    photos: JSON.parse(row.photos).map(id => getAsset.get(owner, id, 'product')).filter(Boolean).map(assetResponse),
  };
}

function textField(value, limit, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length <= limit && (optional || trimmed) ? trimmed : null;
}

function findAvatar(owner, id) {
  return presets.find(item => item.id === id) || getAsset.get(owner, id, 'avatar');
}

function studioFacts(store, product) {
  return { shop: store?.name || '', dish: product?.name || '', detail: product?.detail || '',
    address: store?.address || '', intro: store?.intro || '' };
}

function draftFacts(owner, productId) {
  if (typeof productId !== 'string') return null;
  const product = productId ? getProduct.get(owner, productId) : null;
  if (productId && !product) return null;
  return studioFacts(getStore.get(owner), product);
}

function selection(owner, productId, avatarId) {
  const store = getStore.get(owner);
  const product = typeof productId === 'string' && getProduct.get(owner, productId);
  const environment = getEnvironment.all(owner);
  const productPhotos = product ? JSON.parse(product.photos).map(id => getAsset.get(owner, id, 'product')).filter(Boolean) : [];
  const missingPhotos = [];
  if (!environment.length) missingPhotos.push('门店环境照');
  if (!productPhotos.length) missingPhotos.push('产品图');
  if (missingPhotos.length) return { error: '请先补充' + missingPhotos.join('和') + '。' };
  const avatar = typeof avatarId === 'string' && findAvatar(owner, avatarId);
  if (!avatar) return { error: '请先选择一位 AI 网红。' };
  const preset = avatar.id.startsWith('host-');
  const facts = studioFacts(store, product);
  return {
    facts: { ...facts, shop: facts.shop || '门店', dish: facts.dish || '产品' },
    environment: environment.map(asset => asset.id),
    productPhotos: productPhotos.map(asset => asset.id),
    generatedProduct: productPhotos.some(asset => asset.generated),
    avatar: preset ? { preset: avatar.id, ...(avatar.gender ? { gender: avatar.gender } : {}) } : { asset: avatar.id },
  };
}

function registerImages(app) {
  app.get('/studio-image/:id', (req, res, next) => {
    const { id } = req.params;
    const preset = presets.some(item => item.id === id);
    const publicPreset = preset && id !== 'host-configured';
    if (!publicPreset && verify(req.query.token, 'studio-image') !== id) return invalid(res, '图片链接已失效。', 404);
    if (!preset && (!idPattern.test(id) || !db.prepare('SELECT 1 FROM assets WHERE id=?').get(id))) {
      return invalid(res, '找不到图片。', 404);
    }
    res.set('Cache-Control', 'private, no-store');
    res.sendFile(preset ? presetPath(id) : media.assetsPath(id), { cacheControl: false, dotfiles: 'allow' }, error => {
      if (error) next(error);
    });
  });
}

function registerCatalog(app, alipay) {
  db.prepare("UPDATE image_requests SET state='FAILED',error='服务已重启，请重新发起生图。' WHERE state='WORKING'").run();
  app.get('/api/studio', (req, res) => {
    const owner = req.owner;
    const products = db.prepare('SELECT * FROM products WHERE owner=? ORDER BY created DESC,id').all(owner);
    const avatars = db.prepare("SELECT * FROM assets WHERE owner=? AND kind='avatar' ORDER BY created DESC").all(owner);
    const saved = new Set(db.prepare('SELECT avatar FROM saved_avatars WHERE owner=?').all(owner).map(row => row.avatar));
    const draft = getDraft.get(owner);
    res.json({
      store: getStore.get(owner) || null,
      environment: getEnvironment.all(owner).map(assetResponse),
      products: products.map(row => productResponse(row, owner)),
      draft: draft ? { ...draft, lines: JSON.parse(draft.lines) } : null,
      settings: getSettings.get(owner) || null,
      templates: listTemplates(config.base),
      voices: providers.voices.map(({ id, name }) => ({ id, name })),
      accents: providers.accents,
      dianpingImport: dianping.available(owner),
      avatars: [
        ...presets.map(preset => ({
          ...preset, description: preset.description || [preset.age, preset.gender, preset.look].join(' · '),
          url: imageUrl(preset.id), generated: true, saved: saved.has(preset.id),
        })),
        ...avatars.map((asset, index) => ({
          ...assetResponse(asset), name: (asset.generated ? '自定义网红 ' : '授权出镜形象 ') + (avatars.length - index),
          description: asset.generated ? '我的虚拟形象' : '已确认肖像授权', saved: true,
        })),
      ],
      imageAI, imageEditAI, scriptAI: providers.scriptAI, languages: providers.languages,
      videoModels: providers.videoModels.map(({ id, name }) => ({ id, name })),
      checkout: config.live ? null : providers.previewCheckout,
    });
  });

  app.put('/api/studio/settings', (req, res) => {
    const { templateId, voice, accent } = req.body || {};
    if ((templateId !== '' && !findTemplate(templateId)) || !providers.validVoice(voice, accent)) {
      return invalid(res, '请选择可用的模板、音色和口音。');
    }
    db.prepare(`INSERT INTO studio_settings VALUES (?,?,?,?) ON CONFLICT(owner) DO UPDATE
      SET template=excluded.template, voice=excluded.voice, accent=excluded.accent`).run(req.owner, templateId, voice, accent);
    res.sendStatus(204);
  });

  app.put('/api/studio/draft/:section', (req, res) => {
    const { productId, avatarId, language, idea, lines } = req.body || {};
    if (req.params.section === 'product' && typeof productId === 'string' && (!productId || getProduct.get(req.owner, productId))) {
      setDraftProduct.run(req.owner, productId);
    } else if (req.params.section === 'avatar' && typeof avatarId === 'string' &&
        (!avatarId || findAvatar(req.owner, avatarId)) && providers.languages.some(item => item.id === language)) {
      setDraftAvatar.run(req.owner, avatarId, language);
    } else if (req.params.section === 'copy' && typeof idea === 'string' && idea.length <= 300 &&
        Array.isArray(lines) && (lines.length === 0 || lines.length === 3) &&
        lines.every(line => typeof line === 'string' && line.length <= 64)) {
      setDraftCopy.run(req.owner, idea, JSON.stringify(lines));
    } else {
      return invalid(res, '草稿内容无效，请检查后重试。');
    }
    res.sendStatus(204);
  });

  app.put('/api/studio/avatars/:id', (req, res) => {
    const { id } = req.params;
    const { saved } = req.body || {};
    if (typeof saved !== 'boolean' || !presets.some(preset => preset.id === id)) {
      return invalid(res, '找不到可收藏的预置形象。', 404);
    }
    if (saved) db.prepare('INSERT OR IGNORE INTO saved_avatars VALUES (?,?)').run(req.owner, id);
    else db.prepare('DELETE FROM saved_avatars WHERE owner=? AND avatar=?').run(req.owner, id);
    res.json({ saved });
  });

  app.put('/api/studio/store', async (req, res) => {
    const { name, address, intro } = req.body || {};
    const fields = [textField(name, 20, true), textField(address, 60, true), textField(intro, 80, true)];
    if (fields.includes(null)) return invalid(res, '请检查门店名称、地址和简介长度。');
    if (fields.some(Boolean)) await providers.moderate('text', { text: fields.join('\n') });
    db.prepare(`INSERT INTO stores VALUES (?,?,?,?) ON CONFLICT(owner) DO UPDATE
      SET name=excluded.name,address=excluded.address,intro=excluded.intro`).run(req.owner, ...fields);
    res.json(getStore.get(req.owner));
  });

  app.delete('/api/studio/environment/:id', (req, res) => {
    // Keep the underlying file for already submitted jobs.
    const result = db.prepare("UPDATE assets SET kind='archived' WHERE owner=? AND id=? AND kind='environment'")
      .run(req.owner, req.params.id);
    if (!result.changes) return invalid(res, '找不到这张门店图。', 404);
    res.sendStatus(204);
  });

  app.post('/api/studio/products', async (req, res) => {
    const { id, name, detail, photos, select } = req.body || {};
    const label = textField(name, 20, true);
    const notes = textField(detail, 36, true);
    if (label === null || notes === null || !Array.isArray(photos) || photos.length > 6 ||
        new Set(photos).size !== photos.length ||
        photos.some(photo => typeof photo !== 'string' || !getAsset.get(req.owner, photo, 'product'))) {
      return invalid(res, '请检查产品信息，每个产品最多保存 6 张图。');
    }
    if (id !== undefined && (typeof id !== 'string' || !getProduct.get(req.owner, id))) {
      return invalid(res, '找不到这个产品。', 404);
    }
    if (label || notes) await providers.moderate('text', { text: label + '\n' + notes });
    const productId = id || randomUUID();
    transaction(() => {
      if (id) db.prepare('UPDATE products SET name=?,detail=?,photos=? WHERE owner=? AND id=?')
        .run(label, notes, JSON.stringify(photos), req.owner, id);
      else db.prepare('INSERT INTO products VALUES (?,?,?,?,?,?)')
        .run(productId, req.owner, label, notes, JSON.stringify(photos), Date.now());
      if (select === true) setDraftProduct.run(req.owner, productId);
    });
    res.status(id ? 200 : 201).json(productResponse(getProduct.get(req.owner, productId), req.owner));
  });

  app.post('/api/studio/images', async (req, res) => {
    const { kind, prompt, referenceId } = req.body || {};
    const maxPrompt = config.android && kind === 'product' ? 450 : 300;
    const description = textField(prompt, maxPrompt);
    if (!imageAI) return invalid(res, '出片服务尚未配置 AI 生图。', 503);
    if (!['product', 'avatar'].includes(kind) || description === null) return invalid(res, `请输入图片描述，最多 ${maxPrompt} 字。`);
    const reference = typeof referenceId === 'string' && getAsset.get(req.owner, referenceId, 'product');
    if (referenceId && (kind !== 'product' || !reference)) return invalid(res, '参考图不可用。');
    if (reference && !imageEditAI) return invalid(res, '出片服务尚未配置参考图编辑。', 503);
    const metered = alipay?.billing(req.owner) === true;
    const request = req.get('Idempotency-Key');
    if (metered && (!/^[a-zA-Z0-9_-]{8,100}$/.test(request || '') || req.body.walletQuoteFen !== RATES.image)) {
      return invalid(res, '请确认本张图片的价格再提交。', 409);
    }
    const fingerprint = metered ? createHash('sha256').update(JSON.stringify([kind, description, reference?.id || null])).digest('hex') : '';
    const id = randomUUID();
    const allowed = transaction(() => {
      const prior = metered && alipay.usage.find(req.owner, 'image', request);
      if (prior) return prior.fingerprint === fingerprint ? { existing: prior.target_id } : { status: 409, message: '此请求编号已用于另一张图片。' };
      const since = Date.now() - 86400000;
      const own = db.prepare('SELECT COUNT(*) n FROM image_requests WHERE owner=? AND created>=?').get(req.owner, since);
      const total = db.prepare('SELECT COUNT(*) n FROM image_requests WHERE created>=?').get(since);
      if (own.n >= 8 || total.n >= 60) return { status: 429, message: '今日生图额度已用完，请稍后再试。' };
      if (metered && !alipay.usage.reserve({ owner: req.owner, kind: 'image', request, id, fingerprint })) {
        return { status: 402, message: '可用余额不足，请先充值。' };
      }
      db.prepare("INSERT INTO image_requests (id,owner,kind,created,state) VALUES (?,?,?,?,'WORKING')")
        .run(id, req.owner, kind, Date.now());
      return {};
    });
    if (allowed.status) return invalid(res, allowed.message, allowed.status);
    if (allowed.existing) return res.status(202).json({ id: allowed.existing });
    res.status(202).json({ id });
    void completeImage(id, req.owner, kind, description, reference).catch(error => console.error('Image cleanup:', error.name));
  });

  app.get('/api/studio/images/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM image_requests WHERE id=? AND owner=?').get(req.params.id, req.owner);
    if (!row) return invalid(res, '找不到这项生图任务。', 404);
    const result = row.state === 'READY' ? assetResponse({ id: row.id, generated: true }) : null;
    res.json({ state: row.state, error: row.error, image: result });
  });
}

module.exports = { registerCatalog, registerImages, draftFacts, selection, presets, presetPath, assetResponse };

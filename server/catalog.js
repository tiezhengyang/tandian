const { randomUUID, createHash } = require('node:crypto');
const { resolveBilling } = require('./wallet-usage');
const { generationPaused } = require('./admin-controls');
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

const idPattern = /^[a-f0-9-]{36}$/;
const invalid = (res, message, status = 400) => res.status(status).json({ message });
const getAsset = db.prepare('SELECT * FROM assets WHERE owner=? AND id=? AND kind=?');
const ownsAsset = db.prepare('SELECT 1 FROM assets WHERE owner=? AND id=?');
const getStore = db.prepare('SELECT name,address,intro FROM stores WHERE owner=?');
const getProduct = db.prepare('SELECT * FROM products WHERE owner=? AND id=?');
const getEnvironment = db.prepare("SELECT * FROM assets WHERE owner=? AND kind='environment' ORDER BY created,id");
const getDraft = db.prepare(`SELECT product AS productId,avatar AS avatarId,language,idea,lines,
  excluded_assets AS excludedAssets FROM studio_drafts WHERE owner=?`);
const getSettings = db.prepare('SELECT template AS templateId,voice,accent FROM studio_settings WHERE owner=?');
const setDraftProduct = db.prepare(`INSERT INTO studio_drafts (owner,product) VALUES (?,?)
  ON CONFLICT(owner) DO UPDATE SET product=excluded.product`);
const setDraftAvatar = db.prepare(`INSERT INTO studio_drafts (owner,avatar,language) VALUES (?,?,?)
  ON CONFLICT(owner) DO UPDATE SET avatar=excluded.avatar,language=excluded.language`);
const setDraftCopy = db.prepare(`INSERT INTO studio_drafts (owner,idea,lines) VALUES (?,?,?)
  ON CONFLICT(owner) DO UPDATE SET idea=excluded.idea,lines=excluded.lines`);
const setDraftAssets = db.prepare(`INSERT INTO studio_drafts (owner,excluded_assets) VALUES (?,?)
  ON CONFLICT(owner) DO UPDATE SET excluded_assets=excluded.excluded_assets`);
const insertAsset = db.prepare('INSERT INTO assets (id, owner, created, kind, generated) VALUES (?,?,?,?,?)');
const imageStatus = db.prepare("UPDATE image_requests SET state=?,error=? WHERE id=? AND state NOT IN ('READY','FAILED')");
const processingImages = new Set();
const imagePendingSince = new Map();

async function completeImage(id, owner, kind, description, reference, providerTask) {
  if (processingImages.has(id)) return;
  processingImages.add(id);
  const source = join(media.uploadsDir, id + '.image');
  const target = media.assetsPath(id);
  let saved = false;
  let retryScheduled = false;
  try {
    const current = db.prepare('SELECT state FROM image_requests WHERE id=?').get(id);
    if (!current || ['READY', 'FAILED'].includes(current.state)) {
      imagePendingSince.delete(id);
      return;
    }
    const data = reference ? (await readFile(media.assetsPath(reference.id))).toString('base64') : undefined;
    const image = providerTask ? await config.apimartCreative.waitImage(providerTask) :
      await providers.image(kind, description, data, task => {
        db.prepare('UPDATE image_requests SET provider_task=? WHERE id=?').run(task, id);
      });
    await writeFile(source, image);
    await media.normalizeImage(source, target);
    if (config.live || (process.env.MODERATION_URL && process.env.MODERATION_TOKEN)) {
      await providers.moderate('image', { imageBase64: (await readFile(target)).toString('base64') });
    }
    const committed = transaction(() => {
      const res = imageStatus.run('READY', null, id);
      if (!res.changes) return false;
      insertAsset.run(id, owner, Date.now(), kind, 1);
      return true;
    });
    saved = committed;
    imagePendingSince.delete(id);
  } catch (error) {
    if (error.code === 'APIMART_IMAGE_PENDING') {
      const row = db.prepare('SELECT state, provider_task FROM image_requests WHERE id=?').get(id);
      if (!row || ['READY', 'FAILED'].includes(row.state)) {
        imagePendingSince.delete(id);
        return;
      }
      const startedAt = imagePendingSince.get(id) ?? Date.now();
      imagePendingSince.set(id, startedAt);
      if (row.provider_task && Date.now() - startedAt < 25 * 60 * 1000) {
        retryScheduled = true;
        setTimeout(() => {
          processingImages.delete(id);
          void completeImage(id, owner, kind, description, reference, row.provider_task)
            .catch(err => console.error('Image retry:', err.name));
        }, 60000).unref();
        return;
      }
      imagePendingSince.delete(id);
      imageStatus.run('FAILED', '生图超时，已自动退还本次冻结积分，请稍后重试。', id);
    } else {
      imagePendingSince.delete(id);
      console.error('Image request failed', id, error.code || error.name);
      imageStatus.run('FAILED', '图片生成或审核未通过，请修改描述后重试。', id);
    }
  } finally {
    try {
      await rm(source, { force: true });
      if (!saved) await rm(target, { force: true });
    } finally {
      if (!retryScheduled) processingImages.delete(id);
    }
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

function validExcludedAssets(owner, ids) {
  return Array.isArray(ids) && ids.length <= 13 && new Set(ids).size === ids.length &&
    ids.every(id => typeof id === 'string' &&
      (presets.some(avatar => avatar.id === id) || (idPattern.test(id) && ownsAsset.get(owner, id))));
}

function selection(owner, productId, avatarId, excludedAssets = []) {
  if (!validExcludedAssets(owner, excludedAssets)) return { error: '本条视频的素材选择已失效，请重新确认。' };
  const excluded = new Set(excludedAssets);
  const store = getStore.get(owner);
  const product = typeof productId === 'string' && getProduct.get(owner, productId);
  const environment = getEnvironment.all(owner).filter(asset => !excluded.has(asset.id));
  const productPhotos = product ? JSON.parse(product.photos)
    .filter(id => !excluded.has(id)).map(id => getAsset.get(owner, id, 'product')).filter(Boolean) : [];
  const missingPhotos = [];
  if (!environment.length) missingPhotos.push('门店环境照');
  if (!productPhotos.length) missingPhotos.push('产品图');
  if (missingPhotos.length) return { error: '请先补充' + missingPhotos.join('和') + '。' };
  if (excluded.has(avatarId)) return { error: '出镜形象已在本条视频移除，请重新选择出镜形象。' };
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

function registerImages(app, isBanned) {
  app.get('/studio-image/:id', (req, res, next) => {
    const { id } = req.params;
    const preset = presets.some(item => item.id === id);
    const publicPreset = preset && id !== 'host-configured';
    if (!publicPreset && verify(req.query.token, 'studio-image') !== id) return invalid(res, '图片链接已失效。', 404);
    if (!preset) {
      const row = idPattern.test(id) && db.prepare('SELECT owner FROM assets WHERE id=?').get(id);
      if (!row || isBanned(row.owner)) return invalid(res, '找不到图片。', 404);
    }
    res.set('Cache-Control', 'private, no-store');
    res.sendFile(preset ? presetPath(id) : media.assetsPath(id), { cacheControl: false, dotfiles: 'allow' }, error => {
      if (error) next(error);
    });
  });
}

function registerCatalog(app, alipay, controls, pointsUsage = null) {
  db.prepare("UPDATE image_requests SET state='FAILED',error='服务重启时未记录上游任务，请先核对后重试。' WHERE state='WORKING' AND provider_task IS NULL").run();
  const resumeImage = row => {
    if (config.apimartCreative && row.state === 'WORKING' && row.provider_task) {
      void completeImage(row.id, row.owner, row.kind, null, null, row.provider_task)
        .catch(error => console.error('Image recovery:', error.name));
    }
  };
  for (const row of db.prepare("SELECT * FROM image_requests WHERE state='WORKING' AND provider_task IS NOT NULL").all()) resumeImage(row);
  app.get('/api/studio', (req, res) => {
    const owner = req.owner;
    const products = db.prepare('SELECT * FROM products WHERE owner=? ORDER BY created DESC,id').all(owner);
    const avatars = db.prepare("SELECT * FROM assets WHERE owner=? AND kind='avatar' ORDER BY created DESC").all(owner);
    const saved = new Set(db.prepare('SELECT avatar FROM saved_avatars WHERE owner=?').all(owner).map(row => row.avatar));
    const avatarProfiles = new Map(db.prepare('SELECT avatar, name, description FROM avatar_profiles WHERE owner=?')
      .all(owner).map(row => [row.avatar, row]));
    const savedTemplates = new Set(db.prepare('SELECT template FROM saved_templates WHERE owner=?').all(owner).map(row => row.template));
    const row = getDraft.get(owner);
    let draft = null;
    if (row) {
      const { lines, excludedAssets, ...fields } = row;
      const exclusions = JSON.parse(excludedAssets);
      draft = { ...fields, lines: JSON.parse(lines) };
      if (exclusions.length) draft.excludedAssets = exclusions;
    }
    res.json({
      store: getStore.get(owner) || null,
      environment: getEnvironment.all(owner).map(assetResponse),
      products: products.map(row => productResponse(row, owner)),
      draft,
      settings: getSettings.get(owner) || null,
      templates: listTemplates(config.base).map(item => ({ ...item, saved: savedTemplates.has(item.id) })),
      voices: providers.voices.map(({ id, name }) => ({ id, name })),
      accents: providers.accents,
      dianpingImport: dianping.available(owner),
      avatars: [
        ...presets.map(preset => ({
          ...preset, description: preset.description || [preset.age, preset.gender, preset.look].join(' · '),
          url: imageUrl(preset.id), generated: true, saved: saved.has(preset.id),
        })),
        ...avatars.map((asset, index) => {
          const profile = avatarProfiles.get(asset.id);
          return {
            ...assetResponse(asset),
            name: profile?.name || (asset.generated ? '自定义网红 ' : '授权出镜形象 ') + (avatars.length - index),
            description: profile?.description || (asset.generated ? '我的虚拟形象' : '已确认肖像授权'),
            saved: true,
          };
        }),
      ],
      imageAI: providers.imageAI, imageEditAI: providers.imageEditAI, scriptAI: providers.scriptAI, languages: providers.languages,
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
    const { productId, avatarId, language, idea, lines, excludedAssets } = req.body || {};
    if (req.params.section === 'product' && typeof productId === 'string' && (!productId || getProduct.get(req.owner, productId))) {
      setDraftProduct.run(req.owner, productId);
    } else if (req.params.section === 'avatar' && typeof avatarId === 'string' &&
        (!avatarId || findAvatar(req.owner, avatarId)) && providers.languages.some(item => item.id === language)) {
      setDraftAvatar.run(req.owner, avatarId, language);
    } else if (req.params.section === 'copy' && typeof idea === 'string' && idea.length <= 300 &&
        Array.isArray(lines) && (lines.length === 0 || lines.length === 3) &&
        lines.every(line => typeof line === 'string' && line.length <= 64)) {
      setDraftCopy.run(req.owner, idea, JSON.stringify(lines));
    } else if (req.params.section === 'assets' && validExcludedAssets(req.owner, excludedAssets)) {
      setDraftAssets.run(req.owner, JSON.stringify(excludedAssets));
    } else {
      return invalid(res, '草稿内容无效，请检查后重试。');
    }
    res.sendStatus(204);
  });

  app.put('/api/studio/avatars/:id', async (req, res) => {
    const { id } = req.params;
    const body = req.body || {};
    if (body.name !== undefined || body.description !== undefined) {
      if (!getAsset.get(req.owner, id, 'avatar')) return invalid(res, '找不到可编辑的专属形象。', 404);
      const label = textField(body.name ?? '', 16, true);
      const desc = textField(body.description ?? '', 36, true);
      if (label === null || desc === null || !label) return invalid(res, '请填写 1–16 字的人物名称，备注最多 36 字。');
      await providers.moderate('text', { text: label + '\n' + desc });
      db.prepare(`INSERT INTO avatar_profiles VALUES (?,?,?,?) ON CONFLICT(owner, avatar) DO UPDATE
        SET name=excluded.name, description=excluded.description`).run(req.owner, id, label, desc);
      return res.json({ id, name: label, description: desc });
    }
    const { saved } = body;
    if (typeof saved !== 'boolean' || !presets.some(preset => preset.id === id)) {
      return invalid(res, '找不到可收藏的预置形象。', 404);
    }
    if (saved) db.prepare('INSERT OR IGNORE INTO saved_avatars VALUES (?,?)').run(req.owner, id);
    else db.prepare('DELETE FROM saved_avatars WHERE owner=? AND avatar=?').run(req.owner, id);
    res.json({ saved });
  });

  app.delete('/api/studio/avatars/:id', (req, res) => {
    const result = db.prepare("UPDATE assets SET kind='archived' WHERE owner=? AND id=? AND kind='avatar'")
      .run(req.owner, req.params.id);
    if (!result.changes) return invalid(res, '找不到这个专属形象。', 404);
    db.prepare('DELETE FROM avatar_profiles WHERE owner=? AND avatar=?').run(req.owner, req.params.id);
    res.sendStatus(204);
  });

  app.put('/api/studio/templates/:id', (req, res) => {
    const { id } = req.params;
    const { saved } = req.body || {};
    if (typeof saved !== 'boolean' || !findTemplate(id)) {
      return invalid(res, '找不到可收藏的模板。', 404);
    }
    if (saved) db.prepare('INSERT OR IGNORE INTO saved_templates VALUES (?,?)').run(req.owner, id);
    else db.prepare('DELETE FROM saved_templates WHERE owner=? AND template=?').run(req.owner, id);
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

  app.delete('/api/studio/products/:id', (req, res) => {
    const existing = getProduct.get(req.owner, req.params.id);
    if (!existing) return invalid(res, '找不到这个产品。', 404);
    transaction(() => {
      db.prepare('DELETE FROM products WHERE owner=? AND id=?').run(req.owner, req.params.id);
      const draft = getDraft.get(req.owner);
      if (draft?.productId === req.params.id) setDraftProduct.run(req.owner, '');
    });
    res.sendStatus(204);
  });

  app.post('/api/studio/images', async (req, res) => {
    const providerVersion = config.providerVersion;
    const { kind, prompt, referenceId } = req.body || {};
    const maxPrompt = config.android && kind === 'product' ? 450 : 300;
    const description = textField(prompt, maxPrompt);
    if (!providers.imageAI) return invalid(res, '出片服务尚未配置 AI 生图。', 503);
    if (!['product', 'avatar'].includes(kind) || description === null) return invalid(res, `请输入图片描述，最多 ${maxPrompt} 字。`);
    const reference = typeof referenceId === 'string' && getAsset.get(req.owner, referenceId, 'product');
    if (referenceId && (kind !== 'product' || !reference)) return invalid(res, '参考图不可用。');
    if (reference && !providers.imageEditAI) return invalid(res, '出片服务尚未配置参考图编辑。', 503);
    const walletMetered = alipay?.billing(req.owner) === true;
    const request = req.get('Idempotency-Key');
    if (request !== undefined && !/^[a-zA-Z0-9_-]{8,100}$/.test(request)) return invalid(res, '生图请求编号无效。');
    const charge = resolveBilling({
      kind: 'image',
      owner: req.owner,
      walletMetered,
      pointsUsage,
      strictPoints: process.env.POINTS_BILLING === '1',
      paymentMethod: req.body.paymentMethod,
      walletQuoteFen: req.body.walletQuoteFen,
      pointsQuote: req.body.pointsQuote,
    });
    if (charge.status) return invalid(res, charge.message, charge.status);
    if (charge.mode !== 'free' && !/^[a-zA-Z0-9_-]{8,100}$/.test(request || '')) {
      return invalid(res, '请确认本张图片的价格再提交。', 409);
    }
    const fingerprint = request ? createHash('sha256').update(JSON.stringify([kind, description, reference?.id || null])).digest('hex') : null;
    const id = randomUUID();
    const allowed = transaction(() => {
      const prior = request && (db.prepare('SELECT id AS target_id, fingerprint FROM image_requests WHERE owner=? AND request=?').get(req.owner, request)
        || (alipay?.billing(req.owner) && alipay.usage.find(req.owner, 'image', request))
        || pointsUsage?.find(req.owner, 'image', request));
      if (prior) return prior.fingerprint === fingerprint ? { existing: prior.target_id } : { status: 409, message: '此请求编号已用于另一张图片。' };
      if (providerVersion !== config.providerVersion) return { status: 409, message: '生成供应商已更新，请刷新后重新确认。' };
      if (!controls.enabled('generation')) return { status: 503, message: generationPaused };
      const since = Date.now() - 86400000;
      const own = db.prepare('SELECT COUNT(*) n FROM image_requests WHERE owner=? AND created>=?').get(req.owner, since);
      const total = db.prepare('SELECT COUNT(*) n FROM image_requests WHERE created>=?').get(since);
      if (own.n >= 8 || total.n >= 60) return { status: 429, message: '今日生图额度已用完，请稍后再试。' };
      if (charge.mode === 'wallet' && !alipay.usage.reserve({ owner: req.owner, kind: 'image', request, id, fingerprint })) {
        return { status: 402, message: '可用余额不足，请先充值。' };
      }
      if (charge.mode === 'points' && (!pointsUsage || !pointsUsage.reserve({ owner: req.owner, kind: 'image', request, id, fingerprint }))) {
        return { status: 402, message: '可用积分不足，请先充值积分。' };
      }
      db.prepare("INSERT INTO image_requests (id,owner,kind,created,state,request,fingerprint) VALUES (?,?,?,?,'WORKING',?,?)")
        .run(id, req.owner, kind, Date.now(), request ?? null, fingerprint);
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
    resumeImage(row);
    const result = row.state === 'READY' ? assetResponse({ id: row.id, generated: true }) : null;
    res.json({ state: row.state, error: row.error, image: result });
  });
}

module.exports = { registerCatalog, registerImages, draftFacts, selection, presets, presetPath, assetResponse };

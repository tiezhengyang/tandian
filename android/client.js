(() => {
  const local = location.origin;
  const native = window.StellarNative;
  const previewSim = !native && typeof location !== 'undefined' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
  const demoJobsKey = 'stellar-preview-demo-jobs-v1';
  const fixedPreviewSessionKey = 'stellar-preview-template-session-v1';
  let fixedPreviewLogin;
  const stateKey = 'stellar-android-workspace-v1';
  const endpointKey = 'stellar-android-endpoint-v1';
  const sessionKey = 'stellar-android-auth-v1';
  const accountKey = 'stellar-android-account-v1';
  const lastPhoneKey = 'stellar-android-last-phone-v1';
  const idKey = 'stellar-android-installation';
  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const id = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
  };
  const installation = localStorage.getItem(idKey) || uuid();
  localStorage.setItem(idKey, installation);
  function emptyWorkspace() {
    return { environment: [], products: [], portraits: [], storePresets: [], activeStoreId: '', draft: {}, settings: null };
  }
  function activeWorkspaceStorageKey() {
    const phone = localStorage.getItem(lastPhoneKey);
    return phone ? `${stateKey}:${phone}` : stateKey;
  }
  function loadWorkspaceState() {
    const raw = JSON.parse(localStorage.getItem(activeWorkspaceStorageKey()) || localStorage.getItem(stateKey) || '{}');
    const next = { ...emptyWorkspace(), ...raw };
    if ((!next.storePresets || !next.storePresets.length) && next.store?.name) {
      next.storePresets = [{
        id: 'store-default',
        name: next.store.name,
        address: next.store.address || '',
        intro: next.store.intro || '',
        environmentIds: (next.environment || []).slice(),
      }];
      next.activeStoreId = 'store-default';
      next.products = next.products.map(product => ({ ...product, storeId: product.storeId || 'store-default' }));
    }
    return next;
  }
  let state = loadWorkspaceState();
  const objectUrls = new Map();
  const shots = new Map();
  const imageOperations = new Map();
  const templateRenders = new Map();
  let capabilityRefresh;
  let bundledAccents, bundledTemplates, onServiceFeaturesChanged;
  const dataset = fetch('/catalog.json').then(response => response.json());
  const control = id => document.getElementById(id);
  const database = new Promise((resolve, reject) => {
    const operation = indexedDB.open('stellar-materials', 1);
    operation.onupgradeneeded = () => operation.result.createObjectStore('images');
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(new Error('无法打开本机素材库。'));
  });

  function store() { localStorage.setItem(activeWorkspaceStorageKey(), JSON.stringify(state)); }
  function switchWorkspaceForPhone(phoneLabel) {
    if (!phoneLabel) return;
    const prevPhone = localStorage.getItem(lastPhoneKey);
    if (prevPhone === phoneLabel) return;
    if (prevPhone) {
      localStorage.setItem(`${stateKey}:${prevPhone}`, JSON.stringify(state));
    } else {
      // Preserve initial anonymous workspace for first-time phone sign-in.
      localStorage.setItem(`${stateKey}:${phoneLabel}`, JSON.stringify(state));
    }
    localStorage.setItem(lastPhoneKey, phoneLabel);
    for (const id of Array.from(objectUrls.keys())) releaseAssetUrl(id);
    const saved = localStorage.getItem(`${stateKey}:${phoneLabel}`);
    state = saved ? { ...emptyWorkspace(), ...JSON.parse(saved) } : emptyWorkspace();
    store();
  }
  async function fileRecord(id, file) {
    const db = await database;
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('images', file ? 'readwrite' : 'readonly');
      const images = transaction.objectStore('images');
      const request = file ? images.put(file, id) : images.get(id);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(new Error('无法读写图片。'));
      transaction.onabort = transaction.onerror;
    });
  }
  async function deleteFileRecord(id) {
    if (!id) return;
    try {
      const db = await database;
      await new Promise(resolve => {
        const tx = db.transaction('images', 'readwrite');
        const images = tx.objectStore('images');
        if (typeof images.delete !== 'function') return resolve();
        images.delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    } catch {}
  }
  function collectReferencedIds() {
    const refs = new Set([
      ...(state.environment || []),
      ...(state.portraits || []),
      ...(state.generated || []),
    ]);
    for (const preset of state.storePresets || []) {
      for (const id of preset.environmentIds || []) refs.add(id);
    }
    for (const prod of state.products || []) {
      for (const id of prod.photos || []) refs.add(id);
    }
    return refs;
  }
  function cleanupUnreferencedIds(candidateIds) {
    const refs = collectReferencedIds();
    for (const id of candidateIds) {
      if (id && !refs.has(id)) {
        releaseAssetUrl(id);
        void deleteFileRecord(id);
      }
    }
  }
  function releaseAssetUrl(id) {
    if (!id) return;
    const url = objectUrls.get(id);
    if (url) {
      URL.revokeObjectURL(url);
      objectUrls.delete(id);
    }
  }
  async function asset(id) {
    if (!objectUrls.has(id)) {
      const file = await fileRecord(id);
      if (!file) return null;
      objectUrls.set(id, URL.createObjectURL(file));
    }
    return { id, url: objectUrls.get(id), generated: Boolean(state.generated?.includes(id)) };
  }
  async function assets(ids) { return (await Promise.all(ids.map(asset))).filter(Boolean); }
  async function keepImage(file, kind, generated = false, staged = false) {
    if (!file?.size || file.size > 12 * 1024 * 1024) throw new Error('请选择小于 12 MB 的图片。');
    if (kind === 'environment' && !staged && state.environment.length >= 6) throw new Error('门店最多保存 6 张图片。');
    const id = uuid();
    await fileRecord(id, file);
    if (kind === 'environment' && !staged) {
      state.environment.push(id);
      if (state.activeStoreId) {
        state.storePresets = (state.storePresets || []).map(item => (item.id === state.activeStoreId
          ? { ...item, environmentIds: state.environment.slice() }
          : item));
      }
    }
    if (kind === 'avatar') state.portraits.push(id);
    if (generated) state.generated = [...(state.generated || []), id];
    store();
    return asset(id);
  }
  async function bitmap(file) {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      if (image.naturalWidth < 16 || image.naturalHeight < 16) throw new Error();
      return image;
    } catch {
      throw new Error('无法读取图片，请选用系统相册中的截图。');
    } finally { URL.revokeObjectURL(url); }
  }
  function canvas(width, height) {
    const sheet = document.createElement('canvas');
    sheet.width = width;
    sheet.height = height;
    return sheet;
  }
  function asJpeg(sheet) {
    return new Promise((resolve, reject) => sheet.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法导出裁剪图片。')), 'image/jpeg', 0.9));
  }
  async function materialJpeg(id) {
    const image = await fileRecord(id);
    if (!image) throw new Error('素材已失效，请重新添加。');
    const decoded = await bitmap(image);
    const size = Math.min(1, 1400 / Math.max(decoded.naturalWidth, decoded.naturalHeight));
    const sheet = canvas(Math.max(1, Math.round(decoded.naturalWidth * size)), Math.max(1, Math.round(decoded.naturalHeight * size)));
    sheet.getContext('2d').drawImage(decoded, 0, 0, sheet.width, sheet.height);
    return asJpeg(sheet);
  }
  async function inspect(file, kind) {
    if (!file?.size || file.size > 12 * 1024 * 1024) throw new Error('请选择小于 12 MB 的截图。');
    const image = await bitmap(file);
    const ratio = image.naturalHeight / image.naturalWidth;
    const height = Math.min(1600, Math.max(16, Math.round(192 * ratio)));
    const sheet = canvas(192, height);
    const context = sheet.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, 192, height);
    const rgba = context.getImageData(0, 0, 192, height).data;
    const rgb = new Uint8Array(192 * height * 3);
    for (let from = 0, to = 0; from < rgba.length; from += 4, to += 3) {
      rgb[to] = rgba[from]; rgb[to + 1] = rgba[from + 1]; rgb[to + 2] = rgba[from + 2];
    }
    const regions = window.StellarDetectRegions(rgb, 192, height)
      .filter(box => box.right - box.left >= 8 && box.bottom - box.top >= 8);
    const id = uuid();
    const imageUrl = URL.createObjectURL(file);
    shots.set(id, { image, imageUrl, kind, saved: new Map() });
    return {
      id, imageUrl, width: image.naturalWidth, height: image.naturalHeight, detected: Boolean(regions.length),
      regions: regions.length ? regions : [{ left: 4, top: 9, right: 96, bottom: 90 }],
    };
  }
  async function crop(id, box) {
    const shot = shots.get(id);
    if (!shot) throw new Error('请重新选择截图。');
    const key = [box.left, box.top, box.right, box.bottom].join(',');
    if (shot.saved.has(key)) return shot.saved.get(key);
    const { image } = shot;
    const x = Math.round(image.naturalWidth * box.left / 100);
    const y = Math.round(image.naturalHeight * box.top / 100);
    const w = Math.max(1, Math.round(image.naturalWidth * box.right / 100) - x);
    const h = Math.max(1, Math.round(image.naturalHeight * box.bottom / 100) - y);
    const scale = Math.min(1, 1600 / Math.max(w, h));
    const sheet = canvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    sheet.getContext('2d').drawImage(image, x, y, w, h, 0, 0, sheet.width, sheet.height);
    const result = await keepImage(await asJpeg(sheet), shot.kind);
    shot.saved.set(key, result);
    return result;
  }
  async function savedCatalog() {
    const bundled = await dataset;
    bundledAccents = bundled.accents;
    bundledTemplates = bundled.templates;
    if (connected()) {
      capabilityRefresh ??= refreshCapabilities();
      await capabilityRefresh;
    } else if (previewSim && !capabilityRefresh) {
      capabilityRefresh = fixedPreviewRequest('/android/capabilities')
        .then(saveCapabilities)
        .catch(() => {
          for (const key of ['remoteAI', 'remoteImage', 'remoteImageEdit', 'remoteApimart', 'remoteAccents']) delete state[key];
          onServiceFeaturesChanged?.(serviceFeatures());
        });
      await capabilityRefresh;
    }
    return {
      ...bundled,
      templates: (bundled.templates || []).map(item => ({ ...item, saved: Boolean(state.favoriteTemplates?.includes(item.id)) })),
      store: state.store || null,
      activeStoreId: state.activeStoreId || '',
      storePresets: await Promise.all((state.storePresets || []).map(async item => ({
        ...item,
        environment: await assets(item.environmentIds || []),
      }))),
      environment: await assets(state.environment),
      products: await Promise.all(state.products.map(async product => ({ ...product, photos: await assets(product.photos) }))),
      avatars: [...bundled.avatars.map(person => ({ ...person, source: 'preset', requiresPortraitConsent: false, saved: Boolean(state.favorites?.includes(person.id)) })),
        ...(await assets(state.portraits)).map((person, index) => {
          const meta = state.avatarMeta?.[person.id];
          return {
            ...person,
            source: person.generated ? 'generated' : 'album',
            requiresPortraitConsent: !serviceAvatarId(person.id),
            name: meta?.name || ('我的出镜形象 ' + (index + 1)),
            description: meta?.description || (person.generated ? '我的虚拟形象' : '本机图片'),
            saved: true,
          };
        })],
      settings: state.settings, draft: state.draft, checkout: null,
      ...serviceFeatures(),
    };
  }
  function serviceFeatures() {
    const cloudReady = connected() || (previewSim && Boolean(state.remoteApimart || state.remoteAI));
    return {
      accents: cloudReady && Array.isArray(state.remoteAccents) ? state.remoteAccents : bundledAccents,
      imageAI: cloudReady && Boolean(state.remoteImage ?? state.remoteAI),
      imageEditAI: cloudReady && state.remoteImageEdit === true,
      scriptAI: cloudReady && Boolean(state.remoteAI),
    };
  }
  function localDraft(input, product, model) {
    if (input.direct) {
      const text = input.idea.trim();
      if (!text || text.length > 192) throw new Error('原文请填写 1–192 个字符。');
      const lines = ['', '', ''];
      let remainder = text;
      for (const i of model?.order || [0, 1, 2]) {
        let end = Math.min(64, remainder.length);
        if (remainder.length > 64 && /[\uD800-\uDBFF]/.test(remainder[end - 1])) end -= 1;
        lines[i] = remainder.slice(0, end).trim();
        remainder = remainder.slice(end).trimStart();
      }
      if (remainder) throw new Error('请缩短原文再试。');
      return { lines };
    }
    const shop = String(input.shopName || state.store?.name || '这家店').trim();
    const dish = String(input.dishName || product?.name || '这道招牌菜').trim();
    const sigDish = dish.startsWith('招牌') ? dish : `招牌${dish}`;
    const rawDetail = String(input.highlight ?? product?.detail ?? '').trim();
    const cleanHighlight = (/^按.+风格展示.+口播自然真实$|^纯门店与菜品实拍空镜展示/.test(rawDetail) ? '' : rawDetail)
      .replace(/[。！？!?]+$/u, '').trim();
    const intro = String(input.intro || (input.shopName && state.store?.name && input.shopName !== state.store.name ? '' : state.store?.intro) || '').trim().slice(0, 64);
    const v = Math.abs(Number(input.variant || 0)) % 3;
    const english = input.language === 'en';
    if (english) {
      const openings = input.avatarMode === 'none'
        ? [`Step inside ${shop} for ${dish}.`, `A closer look at ${dish} at ${shop}.`, `Fresh out of the kitchen at ${shop}: ${dish}.`]
        : [`Come explore ${shop} with me, starting with ${dish}.`, `Today I'm visiting ${shop} to try ${dish}.`, `Let's take a look at ${dish} right inside ${shop}.`];
      const place = intro || 'Warm light and a welcoming dining space inside.';
      const highlightClause = cleanHighlight ? ` ${cleanHighlight.split(/[。！？!?\n]/u)[0]}.` : '';
      const prods = [
        `This is ${dish}.${highlightClause}`,
        `Here's a close-up of ${dish}.${highlightClause}`,
        `Don't miss ${dish} when you visit.${highlightClause}`,
      ];
      return { lines: [openings[v], place, prods[v]].map(line => line.slice(0, 64)) };
    }
    const cat = String(model?.category || '');
    const id = String(model?.id || '');
    const formatHighlight = (prefix = '') => {
      if (!cleanHighlight) return '';
      const firstSentence = cleanHighlight.split(/[。！？!?\n]/u)[0].trim();
      if (!firstSentence) return '';
      const full = `${prefix}${firstSentence}。`;
      return full.length <= 64 ? full : `${firstSentence.slice(0, 62)}。`;
    };
    const isSlow = cat.includes('氛围') || /bistro|cafe/.test(id);
    const isDeal = cat.includes('团购') || /combo|deal|notebook/.test(id);
    const isWalk = cat.includes('动线') || /atmosphere|patio|taste/.test(id);
    const isHeat = /hotpot|bbq/.test(id);
    if (input.avatarMode === 'none') {
      const openings = isHeat ? [
        `开锅瞬间太香了，来${shop}直接冲这份${dish}。`,
        `${shop}这桌${sigDish}烟火气拉满，镜头直击细节。`,
        `进${shop}必点的${dish}，现上桌还冒着热气。`,
      ] : isSlow ? [
        `找个午后静静逛${shop}，先看这份${dish}的质感。`,
        `光影刚好落在${shop}桌面，主角是这份${dish}。`,
        `在${shop}慢下来放空一会，试试店里的${sigDish}。`,
      ] : isDeal ? [
        `${shop}这套${dish}安排得太明白，一桌实拍全看清。`,
        `聚餐省心看这里，${shop}的${sigDish}分量很实在。`,
        `直接对准${shop}这份${dish}，细节质感一步到位。`,
      ] : isWalk ? [
        `跟着镜头从门头走进${shop}，最后直奔${dish}。`,
        `从街角门面一路看进${shop}，今天拍招牌${dish}。`,
        `打卡${shop}全店实景，主角锁定这一份${dish}。`,
      ] : [
        `来${shop}必点这一份${dish}，近景细节很有食欲。`,
        `实拍记录${shop}的人气${sigDish}，上桌颜值很稳。`,
        `今天镜头对准${shop}，带你近看这道${dish}。`,
      ];
      const envs = [
        intro || (isWalk ? '从门口一步步看进堂食区，光线干净又好逛。' : '店里光线温和舒服，桌椅与吧台布置很有质感。'),
        intro || '落座环境安静敞亮，整个用餐区氛围很融洽。',
        intro || '门头清晰好认，室内灯光暖调自然特别出片。',
      ];
      const prods = [
        formatHighlight('主打亮点是') || `拉近看这份${dish}，色泽与摆盘层次都很清晰。`,
        formatHighlight('仔细看') || `${sigDish}刚端上桌质感十足，细节每一帧都经得起放大。`,
        formatHighlight('值得留意的是') || `来店常被翻牌的${dish}，份量和卖相都很扎实。`,
      ];
      return { lines: [openings[v], envs[v], prods[v]].map(line => line.slice(0, 64)) };
    }
    const hostOpenings = isHeat ? [
      `进${shop}别犹豫，我先替你们点好这锅${dish}。`,
      `来${shop}最香的就是这一幕，带你们近看${sigDish}。`,
      `今天跟我的镜头进${shop}，主角就是现上桌的${dish}。`,
    ] : isSlow ? [
      `今天带你们到${shop}坐坐，点了一份${dish}慢慢聊。`,
      `想找地方安静喝杯吃口好的，来${shop}看看这份${dish}。`,
      `跟我进${shop}挑个舒服位置，主角就是这桌${sigDish}。`,
    ] : isDeal ? [
      `带朋友来${shop}怎么点不踩雷？先看这份${dish}。`,
      `帮你们实拍过${shop}了，这份${sigDish}搭配很扎实。`,
      `想在${shop}吃得省心又满足，直接看我面前的${dish}。`,
    ] : isWalk ? [
      `从门头带你们走一遍${shop}，一路直奔${dish}。`,
      `跟我从门口进${shop}逛一圈，今天重点拍${sigDish}。`,
      `第一次来${shop}这样逛就对了，最后锁定这份${dish}。`,
    ] : [
      model?.id === 'signature-dish' ? `一开场就看${sigDish}，今天带你们逛${shop}。` : `今天带大家打卡${shop}，先看这盘${dish}。`,
      `朋友常提到的${shop}，这份${sigDish}实拍到底怎么样？`,
      `跟我镜头进${shop}探一探，一进门就冲着${dish}来的。`,
    ];
    const hostEnvs = [
      intro || (isWalk ? '从门头往里走环境宽敞亮堂，坐着特别舒服。' : '看看店里的环境细节，整体装修很有格调。'),
      intro || '坐下来环境很安静惬意，拍照出片率很高。',
      intro || '门店干净亮堂，服务员上菜速度也很快。',
    ];
    const hostProds = [
      formatHighlight(`${dish}主打`) || `近距离看看${dish}，刚上桌就能闻到香味。`,
      formatHighlight(`这份${dish}`) || `尝一口${dish}，新鲜现做确实名不虚传。`,
      formatHighlight(`实测${dish}`) || `来店记得点这份${dish}，亲测不踩雷。`,
    ];
    return { lines: [hostOpenings[v], hostEnvs[v], hostProds[v]].map(line => line.slice(0, 64)) };
  }
  function httpsOrigin(value) {
    if (!value) return '';
    try {
      const url = new URL(value);
      return /^https:\/\/[^/?#\\\s@]+\/?$/.test(value) && url.protocol === 'https:' && url.pathname === '/' ? url.origin : '';
    } catch { return ''; }
  }
  const bundledOrigin = httpsOrigin(document.querySelector('meta[name="stellar-service-origin"]')?.content);
  function remoteAddress() { return httpsOrigin(localStorage.getItem(endpointKey)); }
  function activationOrigin() { return bundledOrigin || remoteAddress(); }
  function connected() { return !previewSim && Boolean(remoteAddress() && localStorage.getItem(sessionKey)); }
  function imageCloudBridge() { return !connected() && previewSim && Boolean(state.remoteImage); }
  function imageServiceOrigin() { return connected() ? remoteAddress() : (imageCloudBridge() ? local : ''); }
  function callImageService(pathname, opts = {}) {
    return imageCloudBridge() ? fixedPreviewRequest(pathname, opts) : remote(pathname, opts);
  }
  function serviceAvatarId(id) {
    if ((!connected() && !imageCloudBridge()) || !state.remoteApimart) return null;
    const activeOrigin = imageServiceOrigin();
    return Object.entries(state.imageRequests || {}).find(([, item]) =>
      item.kind === 'avatar' && item.asset === id && (!item.origin || item.origin === activeOrigin))?.[0];
  }
  async function openServiceSession(code, signal) {
    const origin = activationOrigin();
    if (!origin || previewSim) throw new Error('请使用服务方提供的 Android 联调安装包。');
    if (typeof code !== 'string' || !code || code.length > 512) throw new Error('请输入设备接入码。');
    const response = await fetch(origin + '/api/session', {
      method: 'POST', redirect: 'error', credentials: 'omit', signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ androidCode: code, installation }),
    });
    if (!response.ok) throw new Error(response.status === 401 ? '接入码无效，请检查后重试。' : '出片服务暂时不可用，请稍后重试。');
    const reply = await response.json();
    if (reply.mode !== 'android' || typeof reply.token !== 'string' || !reply.token.trim()) throw new Error('出片服务返回了无效会话。');
    if (signal?.aborted) throw new Error('已取消连接。');
    if (native?.setBackend && !native.setBackend(origin)) throw new Error('设备无法连接此服务地址。');
    localStorage.removeItem(sessionKey);
    localStorage.setItem(endpointKey, origin);
    localStorage.setItem(sessionKey, reply.token);
    capabilityRefresh = null;
    saveCapabilities(reply);
  }
  function clearServiceSession() {
    localStorage.removeItem(sessionKey);
    if (native?.setBackend) native.setBackend('');
    capabilityRefresh = null;
    walletAvailable = false;
    acceptingNewOrders = false;
    walletBilling = null;
    templatePrices = null;
    pointsBilling = null;
    commerceChannels = null;
    lastWalletBalanceFen = 0;
    walletSync = null;
    rechargeAmount = 0;
    sdkActive = false;
    merchantOrder = null;
    canResume = false;
    accountVisit++;
    for (const key of ['remoteAI', 'remoteImage', 'remoteImageEdit', 'remoteApimart', 'remoteAccents']) delete state[key];
    onServiceFeaturesChanged?.(serviceFeatures());
    store();
    clearWalletDisplay();
    clearBenefits();
    if (control('account-payment-amount')) control('account-payment-amount').hidden = true;
    if (control('account-payment-note')) paymentStatus('请重新连接出片服务后查看充值金额。');
    updateRecharge();
    showService();
  }
  function saveCapabilities(reply) {
    state.remoteAI = Boolean(reply.scriptAI);
    state.remoteImage = Boolean(reply.imageAI ?? reply.scriptAI);
    state.remoteImageEdit = reply.imageEditAI === true;
    state.remoteApimart = reply.apimartVideo === true;
    state.remoteAccents = reply.accents;
    walletAvailable = reply.alipayRecharge?.enabled === true;
    acceptingNewOrders = walletAvailable && reply.alipayRecharge?.acceptingNewOrders !== false;
    walletBilling = reply.walletBilling || null;
    templatePrices = reply.templatePrices || null;
    pointsBilling = reply.pointsBilling || null;
    commerceChannels = reply.commerce || null;
    onServiceFeaturesChanged?.(serviceFeatures());
    store();
    showService();
    if (pointsBilling?.enabled && !benefits && (connected() || previewSim) && control('account-entry-credits-title')) {
      void refreshBenefits(accountVisit);
    }
  }
  async function refreshCapabilities() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1200);
    try { saveCapabilities(await remote('/android/capabilities', { signal: controller.signal })); }
    catch { /* Keep cached capabilities when the service is offline. */ }
    finally { clearTimeout(timeout); }
  }
  async function remote(path, options = {}) {
    if (!connected()) throw new Error('请先连接出片服务。');
    const origin = remoteAddress();
    const session = localStorage.getItem(sessionKey);
    const timeoutMs = options.method === 'POST' ? 60000 : 25000;
    const signal = options.signal || (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined);
    const result = await fetch(origin + '/api' + path, {
      ...options, ...(signal ? { signal } : {}), redirect: 'error', headers: { ...options.headers, Authorization: 'Bearer ' + session },
    });
    if (result.status === 401 && origin === remoteAddress() && session === localStorage.getItem(sessionKey)) {
      clearServiceSession();
      throw Object.assign(new Error('出片服务会话已失效，请重新连接。'), { status: 401 });
    }
    const content = result.status === 204 ? null : await result.json();
    if (origin !== remoteAddress() || session !== localStorage.getItem(sessionKey)) throw new Error('服务会话已变更，请重试。');
    if (!result.ok) throw Object.assign(new Error(content.message || '出片服务请求失败。'), { status: result.status });
    if (/^\/studio\/images(?:\/|$)/.test(path) || /^\/jobs(?:\/|$)/.test(path) || path === '/android/reels') {
      if (walletAvailable) void syncWallet();
      if (pointsBilling?.enabled || benefits) void refreshBenefits(accountVisit);
    }
    return content;
  }
  async function fixedPreviewRequest(pathname, options = {}, retrySession = true) {
    let token = localStorage.getItem(fixedPreviewSessionKey);
    if (!token) {
      fixedPreviewLogin ||= (async () => {
        const response = await fetch('/api/session', {
          method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: installation }),
        });
        if (!response.ok) throw new Error('无法连接本机模板出片服务。');
        const session = await response.json();
        if ((session.mode !== 'preview' && !session.simBridge) || !session.token) throw new Error('本机模板出片服务尚未就绪。');
        if (session.simBridge) saveCapabilities(session);
        localStorage.setItem(fixedPreviewSessionKey, session.token);
        return session.token;
      })().finally(() => { fixedPreviewLogin = null; });
      token = await fixedPreviewLogin;
    }
    const response = await fetch('/api' + pathname, {
      ...options, redirect: 'error', headers: { ...options.headers, Authorization: 'Bearer ' + token },
    });
    if (response.status === 204) return null;
    if (response.status === 401) {
      if (localStorage.getItem(fixedPreviewSessionKey) === token) localStorage.removeItem(fixedPreviewSessionKey);
      if (retrySession) return fixedPreviewRequest(pathname, options, false);
      throw new Error('本机预览会话已失效，请重新提交。');
    }
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.message || '本机模板出片请求失败。'), { status: response.status });
    if (/^\/studio\/images(?:\/|$)/.test(pathname) || /^\/jobs(?:\/|$)/.test(pathname) || pathname === '/android/reels') {
      if (pointsBilling?.enabled || benefits) void refreshBenefits(accountVisit);
    }
    return data;
  }
  function previewMediaFor(text = '', templateId = '') {
    const key = `${templateId} ${text}`;
    if (/咖啡|烘焙|可颂|拿铁|甜|茶/.test(key)) {
      return { videoUrl: '/template-media/cafe-dessert.mp4', posterUrl: '/template-media/cafe-dessert.jpg' };
    }
    if (/烤|牛|肉|锅|菜|餐|串/.test(key)) {
      return { videoUrl: '/template-media/signature-dish.mp4', posterUrl: '/template-media/signature-dish.jpg' };
    }
    return { videoUrl: '/template-media/store-atmosphere.mp4', posterUrl: '/template-media/store-atmosphere.jpg' };
  }
  function loadDemoJobs() {
    if (!previewSim) return [];
    try {
      const saved = localStorage.getItem(demoJobsKey);
      if (saved) return JSON.parse(saved);
    } catch { /* fallback to seed */ }
    const seed = [
      {
        id: 'demo-work-1',
        title: '河岸烘焙坊 · 招牌可颂',
        state: 'READY',
        aspectRatio: '9:16',
        posterUrl: '/template-media/cafe-dessert.jpg',
        videoUrl: '/template-media/cafe-dessert.mp4',
        topic: '#探店打卡 #招牌可颂',
      },
      {
        id: 'demo-work-2',
        title: '松林小馆 · 炭烤雪花牛小排',
        state: 'READY',
        aspectRatio: '9:16',
        posterUrl: '/template-media/signature-dish.jpg',
        videoUrl: '/template-media/signature-dish.mp4',
        topic: '#炭火烤肉 #美食探店',
      },
    ];
    saveDemoJobs(seed);
    return seed;
  }
  function saveDemoJobs(jobs) {
    if (!previewSim) return;
    try { localStorage.setItem(demoJobsKey, JSON.stringify(jobs)); } catch { /* ignore */ }
  }
  function resolveDemoJob(job) {
    if (job && !job.title?.startsWith('示例 · ')) job = { ...job, title: '示例 · ' + job.title, generationKind: 'demo' };
    if (!job || job.state === 'READY' || job.state === 'FAILED') return job;
    const elapsed = Date.now() - (job.startedAt || Date.now());
    let nextState = 'READY';
    if (elapsed < 600) nextState = 'QUEUED';
    else if (elapsed < 1800) nextState = 'VOICE';
    else if (elapsed < 3200) nextState = 'AVATAR';
    else if (elapsed < 4400) nextState = 'RENDER';
    if (nextState !== job.state) {
      job.state = nextState;
      if (nextState === 'READY') {
        const list = loadDemoJobs().map(item => (item.id === job.id ? job : item));
        saveDemoJobs(list);
      }
    }
    return job;
  }
  async function renderTemplate(input, template) {
    const plan = template.presenterRemix || template.aiRemix;
    const origin = previewSim ? local : remoteAddress();
    const session = localStorage.getItem(sessionKey);
    const product = state.products.find(item => item.id === input.productId);
    if (!product || (product.storeId && state.activeStoreId && product.storeId !== state.activeStoreId)) {
      throw new Error('请为当前门店选择产品。');
    }
    const excluded = new Set(state.draft?.excludedAssets || []);
    const selectPhoto = (id, candidates, label) => {
      const available = candidates.filter(item => !excluded.has(item));
      const choice = id ?? (available.length === 1 ? available[0] : '');
      if (!choice || !available.includes(choice)) throw new Error('请为本条视频选择一张' + label + '。');
      return choice;
    };
    const images = [
      selectPhoto(input.environmentId, state.environment, '门店环境图'),
      selectPhoto(input.productPhotoId, product.photos, '产品图'),
    ];
    const noAvatar = input.avatarMode === 'none';
    const manifest = {
      templateId: template.id, shop: input.shop ?? state.store?.name, dish: input.dish ?? product.name,
      detail: input.detail ?? product.detail ?? '', aspectRatio: plan?.aspectRatio || input.aspectRatio || '9:16',
      language: input.language || 'zh', environmentCount: 1, productCount: 1,
      generatedProduct: state.generated?.includes(images[1]) === true,
      avatarMode: noAvatar ? 'none' : 'custom', voice: input.voice || 'natural', accent: input.accent || 'standard',
      videoModel: input.videoModel || 'standard',
    };
    const address = input.address ?? (input.shop === undefined ? state.store?.address : '');
    const intro = input.intro ?? (input.shop === undefined ? state.store?.intro : '');
    if (address) manifest.address = address;
    if (intro) manifest.intro = intro;
    if (!manifest.shop?.trim() || !manifest.dish?.trim()) throw new Error('请填写本次门店和产品名称。');
    const copy = input.templateCopy ?? input.presenterCopy;
    if (typeof copy === 'string') manifest[template.presenterRemix ? 'presenterCopy' : 'templateCopy'] = copy.trim();
    if (typeof input.visualCue === 'string' && input.visualCue.trim()) manifest.visualCue = input.visualCue.trim().slice(0, 200);
    if (Array.isArray(input.shotDirections) && input.shotDirections.length) {
      const dirs = input.shotDirections.map(item => typeof item === 'string' ? item.trim().slice(0, 160) : '').filter(Boolean).slice(0, 8);
      if (dirs.length) manifest.shotDirections = dirs;
    }
    if (input.storyboard && (!plan || !template.fixedRemix)) manifest.storyboard = input.storyboard;
    if (noAvatar && template.presenterRemix) throw new Error('此模板需要选择出镜人物。');
    if (!previewSim) {
      if (!connected()) throw new Error('请先连接出片服务。');
      saveCapabilities(await remote('/android/capabilities', { signal: AbortSignal.timeout(8000) }));
      if (plan && !state.remoteApimart) throw new Error('当前服务尚未开通 Magi-2 模板生成。');
    }
    if (!noAvatar) {
      const id = input.avatarId;
      if (!id || excluded.has(id)) throw new Error('请重新选择本条视频的出镜人物。');
      const isPreset = (await dataset).avatars.some(person => person.id === id);
      if (isPreset) manifest.preset = id;
      else {
        if (!state.portraits.includes(id)) throw new Error('人物照片已失效，请重新选择。');
        const generatedId = serviceAvatarId(id);
        if (generatedId) manifest.generatedAvatarId = generatedId;
        else {
          if (input.portraitConsent !== true) throw new Error('请确认你本人或出镜人已授权使用该肖像。');
          manifest.portraitConsent = true;
          images.push(id);
        }
      }
    }
    if (!previewSim || state.remoteApimart) {
      const targetDuration = plan?.duration ?? template.duration ?? 15;
      const fee = previewSim ? 0 : videoQuote(template);
      const ptsCost = pointsBilling?.enabled ? (pointsBilling.videoPrices?.[targetDuration] ?? Math.round((targetDuration / 15) * 100)) : null;
      const usePoints = Boolean(ptsCost && (!benefits || benefits.points >= ptsCost || !Number.isSafeInteger(fee)));
      if (!previewSim && walletBilling && !Number.isSafeInteger(fee) && !usePoints) throw new Error('当前服务尚未开放此模板时长的付费生成。');
      const terms = [];
      if (usePoints) {
        terms.push(`本次视频消耗 ${ptsCost} 积分，成功后扣减，失败自动退还。`);
        manifest.paymentMethod = 'points';
        manifest.pointsQuote = ptsCost;
      } else if (fee) {
        terms.push(`本次视频 ${yuan(fee)}，成功后扣费，失败不扣费。`);
        manifest.walletQuoteFen = fee;
      }
      if (state.remoteApimart) terms.push('将本次门店图、产品图' + (noAvatar ? '' : '和选中的人物参考图') +
        '发送给 APIMart。参考图链接通常保留 3 天，请确认你有权使用这些素材。');
      else terms.push('将本次选择的素材提交给已连接的出片服务，请确认你有权使用这些素材。');
      if (!window.confirm(terms.join('\n') + '\n继续生成？')) throw new Error('已取消生成，素材未上传。');
      if (state.remoteApimart) manifest.cloudMediaConsent = true;
    }
    const signature = JSON.stringify([origin, manifest, images]);
    if (!templateRenders.has(signature)) {
      const submit = async () => {
        const form = new FormData();
        form.set('manifest', JSON.stringify(manifest));
        for (const id of images) form.append('image', await materialJpeg(id), 'material.jpg');
        if (!previewSim && (remoteAddress() !== origin || localStorage.getItem(sessionKey) !== session)) {
          throw new Error('出片服务已变更，请重新确认。');
        }
        const pending = state.pendingTemplateRenders ||= {};
        const key = pending[signature] ||= uuid();
        store();
        try {
          const send = previewSim ? fixedPreviewRequest : remote;
          const job = await send('/android/reels', { method:'POST', body:form, headers:{ 'Idempotency-Key':key } });
          delete pending[signature];
          store();
          if (pointsBilling?.enabled && (connected() || previewSim) && control('account-entry-credits-title')) void refreshBenefits(accountVisit);
          return job;
        } catch (error) {
          if (error.status === 410) { delete pending[signature]; store(); }
          throw error;
        }
      };
      templateRenders.set(signature, submit().finally(() => templateRenders.delete(signature)));
    }
    return templateRenders.get(signature);
  }
  async function render(input) {
    const template = input.templateId && (await dataset).templates.find(item => item.id === input.templateId);
    if (input.templateId && !template) throw new Error('模板已更新，请重新选择。');
    if (template && (previewSim || template.presenterRemix || template.aiRemix || input.environmentId || input.productPhotoId)) {
      return renderTemplate(input, template);
    }
    if (!connected() && previewSim) {
      const prod = state.products.find(item => item.id === input.productId);
      const shopName = state.store?.name || '探店门店';
      const dishName = prod?.name || '招牌推荐';
      const media = previewMediaFor(`${shopName} ${dishName}`, input.templateId || '');
      const created = {
        id: 'demo-' + Date.now().toString(36),
        title: `示例 · ${shopName} · ${dishName}`, generationKind: 'demo',
        state: 'QUEUED',
        startedAt: Date.now(),
        aspectRatio: input.aspectRatio === '16:9' ? '16:9' : '9:16',
        posterUrl: media.posterUrl,
        videoUrl: media.videoUrl,
        topic: `#${shopName.replace(/\s+/g, '')} #${dishName.replace(/\s+/g, '')}`,
      };
      const jobs = [created, ...loadDemoJobs().slice(0, 11)];
      saveDemoJobs(jobs);
      return { id: created.id };
    }
    if (!connected()) throw new Error('此设备尚未开通出片服务，请联系服务方。');
    // Read the server's current provider before sending any of this job's album files.
    saveCapabilities(await remote('/android/capabilities', { signal: AbortSignal.timeout(8000) }));
    const bundled = await dataset;
    const product = state.products.find(item => item.id === input.productId);
    const noAvatar = input.avatarMode === 'none';
    if (!product || (!noAvatar && !input.avatarId)) throw new Error('请补齐素材及出镜形象。');
    const isPreset = !noAvatar && bundled.avatars.some(item => item.id === input.avatarId);
    const apimart = state.remoteApimart;
    const videoFen = walletBilling?.videoFen;
    const videoPts = pointsBilling?.enabled ? pointsBilling.defaultVideoPoints : null;
    const usePoints = Boolean(videoPts && (!benefits || benefits.points >= videoPts || !Number.isSafeInteger(videoFen)));
    if (walletBilling && !Number.isSafeInteger(videoFen) && !usePoints) throw new Error('15 秒付费视频暂未开放，不会扣款。');
    if (usePoints) {
      if (!window.confirm(`生成 15 秒视频：消耗 ${videoPts} 积分 / 条。成功后扣减，失败自动退还。继续生成？`)) throw new Error('已取消生成。');
    } else if (videoFen && !window.confirm(`生成 15 秒视频：${yuan(videoFen)} / 条。成功后扣费，失败不扣费。继续生成？`)) {
      throw new Error('已取消生成。');
    }
    // Step 5 exclusions: images removed for THIS video stay out of the upload;
    // the originals remain in the local material library.
    const excluded = new Set(Array.isArray(state.draft?.excludedAssets) ? state.draft.excludedAssets : []);
    // The presenter is required by every video model when an avatar is selected: a 出镜 image removed in step 5
    // must not be silently re-attached from the draft — block and ask to re-select.
    if (!noAvatar && excluded.has(input.avatarId)) throw new Error('出镜形象已在本条视频移除，请重新选择出镜形象。');
    const environment = state.environment.filter(id => !excluded.has(id));
    const products = product.photos.filter(id => !excluded.has(id));
    if (!environment.length || !products.length) throw new Error('请补齐素材及出镜形象。');
    if (apimart && (environment.length > 1 || products.length > 1)) {
      throw new Error('APIMart 出片每次只使用一张门店图和一张产品图，请先移除多余素材再提交。');
    }
    let generatedAvatarId;
    if (apimart) {
      if (!noAvatar && !isPreset) {
        const record = Object.entries(state.imageRequests || {}).find(([, item]) =>
          item.kind === 'avatar' && item.asset === input.avatarId && (!item.origin || item.origin === remoteAddress()));
        generatedAvatarId = record?.[0];
        if (!generatedAvatarId) throw new Error('请选择内置形象或当前出片服务生成的 AI 出镜形象。');
      }
      const notice = noAvatar
        ? '将把处理后的门店环境图和产品图提交给 APIMart（无出镜人物）。参考图会生成公开可访问的链接，通常保留 3 天。请确认素材有使用权，不含私人信息或无授权人像。继续出片？'
        : '将把处理后的门店环境图、产品图和所选 AI 人物参考图提交给 APIMart。参考图会生成公开可访问的链接，通常保留 3 天。请确认素材有使用权，不含私人信息或无授权人像。继续出片？';
      if (!window.confirm(notice)) {
        throw new Error('已取消云端出片，照片未上传。');
      }
    }
    const form = new FormData();
    const manifest = JSON.stringify({
      shop: state.store?.name || '门店', dish: product.name || '主推菜', detail: product.detail || '',
      storyboard: input.storyboard, aspectRatio: input.aspectRatio, language: input.language, templateId: input.templateId, voice: input.voice, accent: input.accent,
      videoModel: input.videoModel,
      ...(input.avatarMode ? { avatarMode: input.avatarMode } : {}),
      ...(usePoints ? { paymentMethod: 'points', pointsQuote: videoPts } : videoFen ? { walletQuoteFen: videoFen } : {}),
      environmentCount: environment.length, productCount: products.length,
      generatedProduct: products.some(id => state.generated?.includes(id)),
      ...(apimart ? { cloudMediaConsent: true } : {}),
      ...(isPreset ? { preset: input.avatarId } : {}),
      ...(generatedAvatarId ? { generatedAvatarId } : {}),
    });
    form.set('manifest', manifest);
    const ids = [...environment, ...products, ...(!noAvatar && !isPreset && !generatedAvatarId ? [input.avatarId] : [])];
    for (const id of ids) {
      form.append('image', await materialJpeg(id), 'material.jpg');
    }
    const signature = JSON.stringify([remoteAddress(), manifest, ids]);
    if (state.pendingRender?.signature !== signature) {
      state.pendingRender = { signature, key: uuid() };
      store();
    }
    const pending = state.pendingRender;
    let resolved = false;
    try {
      const job = await remote('/android/reels', {
        method: 'POST', body: form, headers: { 'Idempotency-Key': pending.key },
      });
      resolved = true;
      if (pointsBilling?.enabled && connected() && control('account-entry-credits-title')) void refreshBenefits(accountVisit);
      return job;
    } catch (error) {
      resolved = error.status === 410;
      throw error;
    } finally {
      if (resolved && state.pendingRender === pending) {
        delete state.pendingRender;
        store();
      }
    }
  }

  function imageOperation(key, action) {
    if (!imageOperations.has(key)) imageOperations.set(key, action().finally(() => imageOperations.delete(key)));
    return imageOperations.get(key);
  }
  async function startImage(kind, prompt, referenceId, origin, signature) {
    if (!['avatar', 'product'].includes(kind) || (referenceId && kind !== 'product')) throw new Error('请选择有效的素材类型。');
    const accepted = Object.entries(state.imageRequests || {}).find(([, item]) => item.signature === signature && !item.asset && !item.failed);
    if (accepted) return { id: accepted[0] };
    saveCapabilities(await callImageService('/android/capabilities', { signal: AbortSignal.timeout(8000) }));
    const simCloud = imageCloudBridge();
    const imgPts = pointsBilling?.enabled ? pointsBilling.imagePoints : null;
    const rawFee = simCloud ? 0 : walletBilling?.imageFen;
    const usePoints = Boolean(imgPts && (!benefits || benefits.points >= imgPts || !Number.isSafeInteger(rawFee)));
    const fee = usePoints ? 0 : rawFee;
    const points = usePoints ? imgPts : 0;
    const slot = JSON.stringify([origin, kind]);
    state.pendingImages ||= {};
    // Older paid submissions retained their key but had no reference or remote image ID.
    const legacy = state.pendingImages[kind];
    const legacyInput = legacy && JSON.parse(legacy.signature);
    if (legacyInput?.[0] === origin) {
      if (legacyInput[2] !== prompt) throw new Error('上一笔生图尚未确认，请先按原描述重试：' + legacyInput[2]);
      state.pendingImages[slot] = { signature, key: legacy.key, fee: legacyInput[3], textOnly: true };
      delete state.pendingImages[kind];
      store();
    }
    let entry = state.pendingImages[slot];
    if (entry && entry.signature !== signature) throw new Error('上一笔生图提交尚未确认，请先按原描述和参考图重试。');
    if (!entry) {
      if (referenceId && !state.remoteImageEdit) throw new Error('当前服务尚未开通参考图生图。');
      const notice = [
        referenceId && '将把首张产品实拍图发送给出片服务及其 AI 生图供应商作为参考。',
        points ? '生成图片：消耗 ' + points + ' 积分 / 张。成功后扣减，失败自动退还。' : fee && '生成图片：' + yuan(fee) + ' / 张。成功后扣费，失败不扣费。',
      ].filter(Boolean);
      if (notice.length && !window.confirm(notice.join('\n') + '\n继续生成？')) throw new Error('已取消生成。');
      entry = { signature, key: uuid(), fee, ...(points ? { points } : {}) };
      state.pendingImages[slot] = entry;
      store();
    }
    if (referenceId && !entry.referenceId && !entry.textOnly) {
      try {
        const upload = new FormData();
        upload.append('image', await materialJpeg(referenceId), 'reference.jpg');
        if (origin !== imageServiceOrigin()) throw new Error('出片服务已变更，请重试。');
        const photo = await callImageService('/assets?kind=product', { method: 'POST', body: upload, signal: AbortSignal.timeout(30000) });
        if (!photo?.id) throw new Error('参考图上传未确认，请重试。');
        entry.referenceId = photo.id;
        store();
      } catch (error) {
        delete state.pendingImages[slot];
        store();
        throw error;
      }
    }
    try {
      if (origin !== imageServiceOrigin()) throw new Error('出片服务已变更，请重试。');
      const { id } = await callImageService('/studio/images', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': entry.key },
        body: JSON.stringify({ kind, prompt,
          ...(entry.points ? { paymentMethod: 'points', pointsQuote: entry.points } : entry.fee ? { walletQuoteFen: entry.fee } : {}),
          ...(entry.referenceId ? { referenceId: entry.referenceId } : {}) }),
        signal: AbortSignal.timeout(15000),
      });
      if (!id) throw new Error('生图提交结果未确认，请按原描述重试。');
      state.imageRequests = { ...state.imageRequests, [id]: { kind, origin, signature } };
      delete state.pendingImages[slot];
      store();
      if (pointsBilling?.enabled && (connected() || previewSim) && control('account-entry-credits-title')) void refreshBenefits(accountVisit);
      return { id };
    } catch (error) {
      if ([400, 402, 409, 413, 415, 422, 429].includes(error.status)) { delete state.pendingImages[slot]; store(); }
      throw error;
    }
  }
  async function pollImage(pathname) {
    const pending = state.imageRequests?.[pathname.split('/').pop()];
    const activeOrigin = imageServiceOrigin();
    if (!pending || (pending.origin && pending.origin !== activeOrigin)) throw new Error('找不到这项生图任务。');
    if (pending.asset) return { state: 'READY', image: await asset(pending.asset) };
    const result = await callImageService(pathname);
    if (result.state === 'FAILED') {
      pending.failed = true;
      store();
      if (pointsBilling?.enabled && (connected() || previewSim) && control('account-entry-credits-title')) void refreshBenefits(accountVisit);
    }
    if (result.state !== 'READY') return result;
    const target = new URL(result.image.url);
    if (target.origin !== activeOrigin || !target.pathname.startsWith('/studio-image/')) throw new Error('图片地址无效。');
    const image = await fetch(target, { redirect: 'error' });
    if (!image.ok) throw new Error('无法下载 AI 图片。');
    result.image = await keepImage(await image.blob(), pending.kind, true);
    pending.asset = result.image.id;
    store();
    if (pointsBilling?.enabled && (connected() || previewSim) && control('account-entry-credits-title')) void refreshBenefits(accountVisit);
    return result;
  }

  async function request(path, options = {}) {
    const route = new URL(path, local);
    const pathname = route.pathname;
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : {};
    const method = options.method || 'GET';
    if (pathname === '/session' && method === 'POST') return openServiceSession(body.androidCode, options.signal);
    if (pathname === '/session' && method === 'DELETE') {
      profileAvatarUrl = '';
      localStorage.removeItem(fixedPreviewSessionKey);
      saveAccount(null);
      clearServiceSession();
      return;
    }
    if (pathname === '/studio') return savedCatalog();
    if (pathname === '/assets') return keepImage(options.body.get('image'), route.searchParams.get('kind'), false, route.searchParams.get('stage') === '1');
    if (pathname === '/studio/screenshots') return inspect(options.body.get('image'), route.searchParams.get('kind'));
    const shot = /^\/studio\/screenshots\/([^/]+)(\/import)?$/.exec(pathname);
    if (shot) {
      if (shot[2]) return crop(shot[1], body.box);
      if (shots.has(shot[1])) URL.revokeObjectURL(shots.get(shot[1]).imageUrl);
      shots.delete(shot[1]);
      return;
    }
    if (pathname === '/studio/store') {
      state.store = body;
      const presetsList = state.storePresets || [];
      if (state.activeStoreId && presetsList.some(item => item.id === state.activeStoreId)) {
        state.storePresets = presetsList.map(item => (item.id === state.activeStoreId
          ? { ...item, name: body.name || '', address: body.address || '', intro: body.intro || '', environmentIds: (state.environment || []).slice() }
          : item));
      } else if ((body.name || '').trim()) {
        const id = uuid();
        state.activeStoreId = id;
        state.storePresets = [{ id, name: body.name.trim(), address: body.address || '', intro: body.intro || '', environmentIds: (state.environment || []).slice() }, ...presetsList];
      }
      store();
      return body;
    }
    if (pathname === '/studio/store-presets') {
      const name = String(body.name || '').trim().slice(0, 20);
      const address = String(body.address || '').trim().slice(0, 60);
      const intro = String(body.intro || '').trim().slice(0, 80);
      if (!name) throw new Error('请先填写门店名称。');
      const id = body.id || uuid();
      const envIds = Array.isArray(body.environmentIds) ? body.environmentIds.slice(0, 6) : (state.environment || []).slice(0, 6);
      const entry = { id, name, address, intro, environmentIds: envIds };
      state.storePresets = [entry, ...(state.storePresets || []).filter(item => item.id !== id)];
      if (body.select !== false || id === state.activeStoreId || !state.activeStoreId) {
        state.activeStoreId = id;
        state.store = { name, address, intro };
        if (Array.isArray(body.environmentIds)) state.environment = envIds.slice();
      }
      store();
      return {
        preset: { ...entry, environment: await assets(entry.environmentIds) },
        activeStoreId: state.activeStoreId,
      };
    }
    if (pathname === '/studio/store-presets/select') {
      const target = (state.storePresets || []).find(item => item.id === body.id);
      if (!target) throw new Error('找不到这条预设门店资料。');
      state.activeStoreId = target.id;
      state.store = { name: target.name || '', address: target.address || '', intro: target.intro || '' };
      if (Array.isArray(target.environmentIds)) state.environment = target.environmentIds.slice();
      const storeProducts = state.products.filter(item => item.storeId === target.id);
      const matchedProduct = storeProducts.find(item => item.photos?.length)
        || storeProducts[0]
        || null;
      state.draft.productId = matchedProduct?.id || '';
      store();
      return {
        store: state.store,
        activeStoreId: state.activeStoreId,
        environment: await assets(state.environment),
        product: matchedProduct ? { ...matchedProduct, photos: await assets(matchedProduct.photos) } : null,
      };
    }
    if (pathname.startsWith('/studio/store-presets/')) {
      const id = pathname.split('/').pop();
      const targetPreset = (state.storePresets || []).find(item => item.id === id);
      state.storePresets = (state.storePresets || []).filter(item => item.id !== id);
      const clearOrphans = !state.storePresets.length;
      const removedProductsList = (state.products || []).filter(item => item.storeId === id || (clearOrphans && !item.storeId));
      const removedProducts = new Set(removedProductsList.map(item => item.id));
      state.products = (state.products || []).filter(item => !removedProducts.has(item.id));
      if (removedProducts.has(state.draft?.productId)) state.draft.productId = '';
      if (state.activeStoreId === id) {
        const next = state.storePresets[0] || null;
        state.activeStoreId = next?.id || '';
        state.store = next ? { name: next.name, address: next.address, intro: next.intro } : null;
        state.environment = next ? (next.environmentIds || []).slice() : [];
        if (!state.draft.productId && state.activeStoreId) {
          const nextProd = state.products.find(item => item.storeId === state.activeStoreId);
          if (nextProd) state.draft.productId = nextProd.id;
        }
      }
      store();
      cleanupUnreferencedIds([
        ...(targetPreset?.environmentIds || []),
        ...removedProductsList.flatMap(item => item.photos || []),
      ]);
      return null;
    }
    if (pathname.startsWith('/studio/environment/')) {
      const removedId = pathname.split('/').pop();
      state.environment = state.environment.filter(id => id !== removedId);
      if (state.activeStoreId) {
        state.storePresets = (state.storePresets || []).map(item => (item.id === state.activeStoreId
          ? { ...item, environmentIds: state.environment.slice() }
          : item));
      }
      store();
      cleanupUnreferencedIds([removedId]);
      return;
    }
    if (pathname === '/studio/settings') { state.settings = body; store(); showService(); return; }
    if (pathname.startsWith('/studio/draft/')) { Object.assign(state.draft, body); store(); return; }
    if (pathname.startsWith('/studio/avatars/')) {
      const id = pathname.split('/').pop();
      if (options.method === 'DELETE') {
        state.portraits = (state.portraits || []).filter(item => item !== id);
        if (state.avatarMeta) delete state.avatarMeta[id];
        if (state.draft?.avatarId === id) state.draft.avatarId = '';
        store();
        cleanupUnreferencedIds([id]);
        return null;
      }
      if (body.name !== undefined || body.description !== undefined) {
        const name = String(body.name || '').trim().slice(0, 16);
        const description = String(body.description || '').trim().slice(0, 36);
        if (!name) throw new Error('请填写人物名称。');
        state.avatarMeta = { ...(state.avatarMeta || {}), [id]: { name, description } };
        store();
        return { id, name, description };
      }
      state.favorites = [...new Set([...(state.favorites || []).filter(item => item !== id), ...(body.saved ? [id] : [])])];
      store(); return { saved: body.saved };
    }
    if (pathname.startsWith('/studio/templates/')) {
      const id = pathname.split('/').pop();
      state.favoriteTemplates = [...new Set([...(state.favoriteTemplates || []).filter(item => item !== id), ...(body.saved ? [id] : [])])];
      store(); return { saved: body.saved };
    }
    if (pathname.startsWith('/studio/products/') && method === 'DELETE') {
      const id = pathname.split('/').pop();
      const targetProd = state.products.find(item => item.id === id);
      state.products = state.products.filter(item => item.id !== id);
      if (state.draft?.productId === id) state.draft.productId = '';
      store();
      if (targetProd?.photos) cleanupUnreferencedIds(targetProd.photos);
      return null;
    }
    if (pathname === '/studio/products') {
      const existing = body.id ? state.products.find(item => item.id === body.id) : null;
      const product = {
        id: body.id || uuid(),
        name: body.name,
        detail: body.detail,
        photos: body.photos || [],
        storeId: body.storeId !== undefined ? body.storeId : (existing?.storeId ?? (state.activeStoreId || '')),
      };
      state.products = [product, ...state.products.filter(item => item.id !== product.id)];
      if (body.select) state.draft.productId = product.id;
      store();
      return { ...product, photos: await assets(product.photos) };
    }
    if (pathname === '/studio/images') {
      const { kind, prompt, referenceId } = body;
      const origin = imageServiceOrigin();
      const signature = JSON.stringify([origin, kind, prompt, referenceId || null]);
      return imageOperation(signature, () => startImage(kind, prompt, referenceId, origin, signature));
    }
    if (pathname.startsWith('/studio/images/')) {
      return imageOperation(imageServiceOrigin() + pathname, () => pollImage(pathname));
    }
    if (pathname === '/android/product-prompt') {
      const call = (!connected() && previewSim && state.remoteAI) ? fixedPreviewRequest : remote;
      return call(pathname, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
    }
    if (pathname === '/draft') {
      const product = state.products.find(item => item.id === body.productId);
      const template = (await dataset).templates.find(item => item.id === body.templateId);
      if (connected() || (previewSim && state.remoteAI)) {
        const call = previewSim ? fixedPreviewRequest : remote;
        return call('/android/storyboard', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...body, studio: false, productId: '',
            shop: body.shopName || state.store?.name || '门店',
            dish: body.dishName || product?.name || '主推菜',
            detail: body.highlight ?? product?.detail ?? '',
          }),
        });
      }
      const { lines } = localDraft(body, product, template);
      const order = template?.order || [0, 1, 2];
      const names = ['开场', '门店', '产品'];
      const storyboard = order.map(i => `${names[i]}｜口播「${lines[i]}」`).join('\n');
      return { lines, storyboard };
    }
    if (pathname === '/jobs' && method === 'POST') return render(body);
    if (pathname === '/template-reels' && method === 'POST') {
      return !connected() && previewSim ? fixedPreviewRequest(pathname, options) : remote(pathname, options);
    }
    if (pathname === '/jobs' && !connected()) {
      if (!previewSim) return [];
      const fixed = await fixedPreviewRequest(path);
      return path.includes('before=') ? fixed : [...fixed, ...loadDemoJobs().map(resolveDemoJob)];
    }
    if (pathname.startsWith('/jobs/') && !connected() && previewSim && !pathname.slice('/jobs/'.length).startsWith('demo-')) {
      return fixedPreviewRequest(pathname, options);
    }
    if (pathname.startsWith('/jobs/') && method === 'DELETE') {
      const id = pathname.split('/').pop();
      if (!connected() && previewSim) {
        if (!id.startsWith('demo-')) return fixedPreviewRequest('/jobs/' + id, { method: 'DELETE' });
        const list = loadDemoJobs();
        const found = list.find(item => item.id === id);
        if (!found) throw new Error('找不到该作品任务。');
        const resolved = resolveDemoJob(found);
        if (resolved.state !== 'READY' && resolved.state !== 'FAILED') {
          throw new Error('生成中的任务请等待完成后再删除。');
        }
        saveDemoJobs(list.filter(item => item.id !== id));
        return null;
      }
      return remote(pathname, { method: 'DELETE' });
    }
    if (pathname.startsWith('/jobs/') && !connected() && previewSim) {
      const id = pathname.split('/').pop();
      const job = loadDemoJobs().find(item => item.id === id);
      if (!job) throw new Error('找不到该作品任务。');
      return resolveDemoJob(job);
    }
    if (pathname.startsWith('/jobs')) return remote(path);
    throw new Error('当前操作在 Android 版不可用。');
  }
  function getVideo(url, title, share) {
    if (!native && previewSim) {
      return fetch(url).then(r => {
        if (!r.ok) throw new Error('作品下载失败，请重新打开后重试。');
        return r.blob();
      }).then(blob => {
        const object = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = object;
        link.download = `${(title || '探店成片').replace(/[<>:"/\\|?*]/g, '-')}.mp4`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(object), 30000);
        const msg = control('message');
        if (msg) {
          msg.textContent = share ? '已开始导出视频，真机可调用系统分享。' : '已开始下载作品 MP4。';
          msg.classList.add('success');
          msg.hidden = false;
        }
      });
    }
    if (!native) throw new Error('请在 Android App 中保存。');
    native.saveVideo(url, title, Boolean(share));
  }
  let rechargeAmount = 0, rechargeBusy = false, sdkActive = false, merchantOrder = null, canResume = false;
  let accountVisit = 0;
  let walletAvailable = false, acceptingNewOrders = false, walletBilling = null, templatePrices = null, pointsBilling = null, commerceChannels = null, lastWalletBalanceFen = 0, walletSync = null;
  let benefits = null, benefitsRead = 0;
  function syncAssetEntryCards() {
    const vipCard = control('open-vip-sheet');
    const creditsCard = control('open-credits-sheet');
    const vipActive = Boolean(benefits?.memberActive);
    const pts = benefits?.points || 0;
    const held = benefits?.heldPoints || 0;
    const funded = pts > 0 || held > 0;
    if (vipCard) vipCard.classList.toggle('is-vip-active', vipActive);
    if (creditsCard) creditsCard.classList.toggle('is-credits-funded', funded);
    if (control('account-entry-vip-tag')) {
      control('account-entry-vip-tag').textContent = vipActive ? 'VIP 已开通' : (benefits?.memberUntil ? '已过期' : '未开通');
    }
    if (control('account-entry-vip-title')) {
      control('account-entry-vip-title').textContent = vipActive ? (benefits.memberLabel || '会员已开通') : '会员套餐';
    }
    if (control('account-entry-vip-sub')) {
      control('account-entry-vip-sub').textContent = vipActive && benefits.memberUntil
        ? `有效期至 ${new Date(benefits.memberUntil).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })} ›`
        : '月卡 / 季卡 / 年卡套餐 ›';
    }
    if (control('account-entry-credits-tag')) {
      control('account-entry-credits-tag').textContent = (pts > 0 || held > 0) ? '已生效' : '积分充值';
    }
    if (control('account-entry-credits-title')) {
      control('account-entry-credits-title').textContent = (pts > 0 || held > 0) ? `${pts} 积分` : '我的积分';
    }
    if (control('account-entry-balance')) {
      if (pts > 0 || held > 0) {
        control('account-entry-balance').textContent = (held > 0 ? `冻结 ${held} 积分 · 点击充值或查明细` : '点击充值或查明细') + ' ›';
      } else {
        control('account-entry-balance').textContent = '0 积分 · 点击立即充值 ›';
      }
    }
    syncLedgerSummary();
  }
  function syncLedgerSummary() {
    const ptsEl = control('ledger-stat-points');
    const heldEl = control('ledger-stat-held');
    const memberEl = control('ledger-stat-member');
    if (ptsEl) ptsEl.textContent = String(benefits?.points ?? 0);
    if (heldEl) heldEl.textContent = String(benefits?.heldPoints ?? 0);
    if (memberEl) {
      if (!connected() && !previewSim) {
        memberEl.textContent = '连接服务后可查看实时充值与扣分明细';
      } else if (benefits?.memberActive) {
        const until = benefits.memberUntil
          ? new Date(benefits.memberUntil).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })
          : '';
        memberEl.textContent = `${benefits.memberLabel || '会员已开通'}${until ? ' · 有效期至 ' + until : ''}`;
      } else if (benefits?.memberUntil) {
        memberEl.textContent = '会员已过期 · 剩余积分可继续使用';
      } else {
        memberEl.textContent = '未开通会员 · 支持按需充值积分';
      }
    }
  }
  function clearBenefits() {
    benefits=null;
    benefitsRead++;
    syncAssetEntryCards();
    const summary=control('benefits-summary');
    if (summary) summary.textContent='连接服务后查看会员和积分。';
    for (const id of ['benefits-contact','benefits-identity']) {
      const element=control(id);
      if (element) { element.hidden=true; element.open=false; }
    }
    if (control('benefits-owner')) control('benefits-owner').value='';
    if (control('benefits-phone-state')) control('benefits-phone-state').textContent='';
    if (control('benefits-contact-status')) control('benefits-contact-status').textContent='';
    if (control('benefits-contact-form')) control('benefits-contact-form').reset();
  }
  function displayBenefits(data) {
    benefits=data;
    const membership=data.memberActive?data.memberLabel+' · 有效至 '+new Date(data.memberUntil).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'}):
      data.memberUntil?'会员已结束':'未开通会员';
    const held = data.heldPoints ? `（冻结 ${data.heldPoints} 分）` : '';
    syncAssetEntryCards();
    if (control('benefits-summary')) control('benefits-summary').textContent = membership + '　·　可用积分 ' + data.points + ' 分' + held;
    if (!walletBilling && (pointsBilling?.enabled || data.earnedPoints > 0 || data.points > 0)) {
      const home = control('home-wallet-balance');
      if (home) { home.textContent = ''; home.hidden = true; }
      if (control('make-balance')) control('make-balance').textContent = data.points + ' 积分';
      if (control('make-held')) control('make-held').textContent = (data.heldPoints || 0) + ' 积分';
    }
    showService();
    if (control('benefits-identity')) control('benefits-identity').hidden=false;
    if (control('benefits-owner')) control('benefits-owner').value=data.owner;
    if (control('feedback-owner-copy')) control('feedback-owner-copy').value = data.owner;
    if (control('benefits-contact')) control('benefits-contact').hidden=false;
    if (control('benefits-phone-state')) {
      control('benefits-phone-state').textContent = data.contactMasked
        ? '已绑定 ' + data.contactMasked + (data.contactSource?.includes('核验') ? '（短信已核验）' : '（未验证）')
        : '尚未提供售后联系手机。';
    }
    if (control('benefits-revoke-phone')) control('benefits-revoke-phone').hidden=!data.contactMasked;
  }
  function benefitRequest(path,options) {
    if (connected()) return remote(path,options);
    if (previewSim) return fixedPreviewRequest(path,options);
    throw new Error('请先开通并连接出片服务。');
  }
  async function refreshBenefits(visit) {
    if (!control('account-entry-credits-title') && !control('benefits-summary')) return;
    clearBenefits();
    if (!connected() && !previewSim) return;
    const read=benefitsRead;
    if (control('benefits-summary')) control('benefits-summary').textContent='正在查询账户权益…';
    try {
      const info=await benefitRequest('/account/benefits',{signal:AbortSignal.timeout(6000)});
      if (read===benefitsRead && visit===accountVisit) displayBenefits(info);
    } catch(error) {
      if (read===benefitsRead && visit===accountVisit && control('benefits-summary')) {
        control('benefits-summary').textContent=error.message || '暂时无法查询账户权益，请刷新重试。';
      }
    }
  }
  let profileAvatarUrl = '';
  const termsVersion = 'stellar-recharge-v1';
  const yuan = fen => '¥' + (fen / 100).toFixed(2);
  function videoQuote(target) {
    const duration = target?.presenterRemix?.duration ?? target?.aiRemix?.duration ?? target?.duration;
    return Number.isInteger(duration)
      ? (templatePrices?.[duration] ?? (duration === 15 ? walletBilling?.presenterVideoFen : null))
      : walletBilling?.videoFen;
  }
  function readAccount() {
    try { return JSON.parse(localStorage.getItem(accountKey) || 'null'); }
    catch { return null; }
  }
  function saveAccount(profile) {
    if (profile) localStorage.setItem(accountKey, JSON.stringify(profile));
    else localStorage.removeItem(accountKey);
  }
  async function loadProfileAvatar() {
    const id = readAccount()?.avatarId;
    if (!id) {
      if (profileAvatarUrl) { profileAvatarUrl = ''; showService(); }
      return;
    }
    try {
      const record = await asset(id);
      profileAvatarUrl = record?.url || '';
    } catch {
      profileAvatarUrl = '';
    }
    showService();
  }
  function showService() {
    const serviceConfigured = connected();
    const profile = readAccount();
    const phoneAuthed = profile?.mode === 'phone' && Boolean(previewSim ? localStorage.getItem(fixedPreviewSessionKey) : serviceConfigured);
    const canGenerateCloud = serviceConfigured || Boolean(previewSim && state.remoteApimart);
    const loggedIn = serviceConfigured || phoneAuthed || Boolean(profile?.label);
    const template = bundledTemplates?.find(item => item.id === state.settings?.templateId);
    const templatePlan = template?.presenterRemix || template?.aiRemix;
    const duration = templatePlan?.duration ?? 15;
    const videoFen = videoQuote(templatePlan);
    const quoted = Number.isSafeInteger(videoFen);
    const ptsCost = pointsBilling?.enabled
      ? (pointsBilling.videoPrices?.[duration] ?? (templatePlan ? Math.round((duration / 15) * 100) : pointsBilling.defaultVideoPoints))
      : null;
    const ptsActive = Boolean(ptsCost && (!benefits || benefits.points >= ptsCost || !quoted));
    const output = control('checkout-price');
    if (output) output.value = ptsActive ? `${ptsCost} 积分` : quoted ? yuan(videoFen) : !canGenerateCloud ? '待开通' : walletBilling ? '暂不可用' : '暂未提供';
    const label = control('checkout-label');
    if (label) label.textContent = ptsActive || quoted ? `${duration} 秒视频` : '生成费用';
    const note = control('make-service-note');
    if (note) {
      note.textContent = !canGenerateCloud ? (profile?.label ? '当前为本地体验账号，接入出片服务后可提交生成。' : '设备开通出片服务后可提交生成。') :
        ptsActive ? `成片通过校验后扣减 ${ptsCost} 积分，失败自动退还。` :
        quoted ? '成片通过校验后扣费，失败会释放预占。' :
        walletBilling ? '当前服务暂未开放付费视频。' : '';
      note.hidden = !note.textContent;
    }
    const makeLogin = control('make-login-prompt');
    if (makeLogin) makeLogin.hidden = serviceConfigured || phoneAuthed;
    const quickPrice = control('quick-price-pill');
    if (quickPrice) {
      quickPrice.hidden = !ptsActive && !quoted;
      if (ptsActive) quickPrice.textContent = `约 ${ptsCost} 积分/条`;
      else if (quoted) quickPrice.textContent = `约 ${yuan(videoFen)}/条`;
      quickPrice.classList.remove('is-action');
    }
    const quickNote = control('quick-ai-note');
    if (quickNote) {
      quickNote.textContent = !canGenerateCloud
        ? (previewSim ? '选择模板可用自己的素材在本机试剪。无模板自由创作将播放预置示例。' : '可在本机准备分镜，开通出片服务后即可提交生成。')
        : ptsActive ? `AI 自动编排完成，成片通过校验后扣减 ${ptsCost} 积分，失败自动退还` :
          quoted ? 'AI 自动编排完成，成片通过校验后扣费，失败不扣费' :
          walletBilling ? '当前服务暂未开放付费视频' : '';
      quickNote.hidden = !quickNote.textContent;
    }
    const quickLogin = control('quick-login-prompt');
    if (quickLogin) quickLogin.hidden = serviceConfigured || previewSim;
    const billing = control('make-billing');
    if (billing) billing.hidden = !walletBilling && !pointsBilling?.enabled;
    const status = control('account-service-state');
    if (status) {
      status.textContent = serviceConfigured ? '已开通' : phoneAuthed ? '已登录' : profile?.label ? '本地体验' : '待开通';
      status.dataset.state = (serviceConfigured || phoneAuthed) ? 'active' : profile?.label ? 'demo' : 'idle';
    }
    const userLabel = control('account-user-label');
    if (userLabel) userLabel.textContent = profile?.nickname || profile?.label || (serviceConfigured ? '已接入创作者' : '未登录账号');
    const userId = control('account-user-id');
    if (userId) userId.textContent = loggedIn ? `ID: SG-${(benefits?.owner || installation).slice(0, 6).toUpperCase()}` : 'ID: 未绑定';
    const shopName = control('account-shop-name');
    if (shopName) shopName.textContent = state.store?.name || '未设门店';
    const avatar = control('account-avatar');
    const avatarGlyph = control('account-avatar-glyph') || avatar;
    if (avatar && avatarGlyph) {
      const safeAvatarSrc = profileAvatarUrl || (profile?.avatarUrl && !profile.avatarUrl.startsWith('data:') ? profile.avatarUrl : '');
      if (safeAvatarSrc) {
        const img = document.createElement('img');
        img.src = safeAvatarSrc;
        img.alt = '用户头像';
        avatarGlyph.replaceChildren(img);
        avatar.classList.add('is-signed-in');
        avatar.dataset.avatarTheme = profile?.avatarTheme || 'vermilion';
      } else if (loggedIn) {
        const nameSource = profile?.nickname || (profile?.label && !/^1\d\d\*{4}\d{4}$/.test(profile.label) ? profile.label : '') || state.store?.name || '';
        const badgeChar = nameSource ? nameSource.slice(0, 1) : (profile?.label ? profile.label.slice(-2) : '商');
        avatarGlyph.textContent = badgeChar;
        avatar.classList.add('is-signed-in');
        avatar.dataset.avatarTheme = profile?.avatarTheme || 'vermilion';
      } else {
        avatarGlyph.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.2" r="3.4"/><path d="M5 19.5c.8-3.3 3.5-5 7-5s6.2 1.7 7 5"/></svg>';
        avatar.classList.remove('is-signed-in');
        delete avatar.dataset.avatarTheme;
      }
    }
    const authActions = control('account-auth-actions');
    if (authActions) authActions.hidden = serviceConfigured || phoneAuthed;
    const loginOpen = control('account-login-open');
    if (loginOpen) {
      loginOpen.hidden = serviceConfigured || phoneAuthed;
      loginOpen.textContent = (profile?.label || activationOrigin()) && !previewSim ? '开通出片服务' : '立即登录';
    }
    const profileLogoutBtn = control('profile-logout-btn');
    if (profileLogoutBtn) profileLogoutBtn.hidden = !loggedIn;
    const renderBtn = control('render');
    if (renderBtn) renderBtn.disabled = !serviceConfigured;
  }
  const paymentStatus = text => { control('account-payment-note').textContent = text; };
  const orderIdValid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(value);
  function showWallet(wallet) {
    const { balanceFen, spentFen, heldFen } = wallet;
    if (!Number.isSafeInteger(balanceFen) || balanceFen < 0) throw new Error('Invalid wallet balance');
    lastWalletBalanceFen = balanceFen;
    const text = '可用余额：' + yuan(balanceFen);
    const label = control('account-wallet-balance');
    if (label && label.textContent !== text) label.textContent = text;
    syncAssetEntryCards();
    const home = control('home-wallet-balance');
    if (home) { home.textContent = ''; home.hidden = true; }
    const make = control('make-balance');
    const makeText = yuan(balanceFen);
    if (make && make.textContent !== makeText) make.textContent = makeText;
    if (Number.isSafeInteger(spentFen) && Number.isSafeInteger(heldFen)) {
      const usage = control('account-wallet-usage');
      const detail = '累计消费 ' + yuan(spentFen) + (heldFen ? ' · 生成中预占 ' + yuan(heldFen) : '');
      if (usage.textContent !== detail) usage.textContent = detail;
      usage.hidden = false;
      const held = control('make-held');
      const heldText = yuan(heldFen);
      if (held && held.textContent !== heldText) held.textContent = heldText;
    }
  }
  function clearWalletDisplay() {
    lastWalletBalanceFen = 0;
    if (control('account-wallet-balance')) control('account-wallet-balance').textContent = '可用余额：暂不可查';
    syncAssetEntryCards();
    if (control('account-wallet-usage')) control('account-wallet-usage').hidden = true;
    if (control('home-wallet-balance')) control('home-wallet-balance').hidden = true;
    if (control('make-balance')) control('make-balance').textContent = '暂不可查';
    if (control('make-held')) control('make-held').textContent = '¥0.00';
  }
  function syncWallet() {
    if (!connected() || !walletAvailable || document.hidden) return Promise.resolve(null);
    if (walletSync) return walletSync;
    const refresh = remote('/android/alipay/wallet', { signal: AbortSignal.timeout(5000) })
      .then(wallet => { showWallet(wallet); return wallet; })
      .catch(() => {
        if (walletSync === refresh) clearWalletDisplay();
        return null;
      }).finally(() => { if (walletSync === refresh) walletSync = null; });
    walletSync = refresh;
    return refresh;
  }
  function updateRecharge() {
    const button = control('account-recharge');
    if (button) {
      button.disabled = !rechargeAmount || rechargeBusy || sdkActive || (merchantOrder ? !canResume : !acceptingNewOrders);
      button.textContent = merchantOrder && canResume ? '继续支付' : '充值';
    }
    const termsConfirm = control('terms-confirm-recharge');
    const agree = control('account-agree');
    if (termsConfirm && agree) {
      termsConfirm.disabled = !agree.checked;
    }
  }
  async function checkOrder(orderId) {
    if (!orderIdValid(orderId) || merchantOrder !== orderId) return;
    canResume = false;
    updateRecharge();
    paymentStatus('正在向服务端核实支付结果…');
    try {
      const result = await remote('/android/alipay/orders/' + orderId, { signal: AbortSignal.timeout(10000) });
      if (result.orderId !== orderId || merchantOrder !== orderId) return;
      showWallet(result);
      void syncWallet();
      if (result.status === 'CREDITED' || result.status === 'CLOSED') {
        merchantOrder = null;
        delete state.paymentOrder;
        delete state.paymentRequest;
        store();
        paymentStatus(result.status === 'CREDITED' ? '服务端已确认到账。' : '此订单已关闭，未到账。');
      } else if (result.status === 'PENDING') {
        canResume = result.canResume === true;
        paymentStatus(canResume ? '订单尚未确认。如未付款，可继续支付同一笔订单。' : '订单尚未确认，请稍后重新打开账户页查询。');
      } else throw new Error();
    } catch { if (merchantOrder === orderId) paymentStatus('暂时无法核实支付结果，请稍后重新打开账户页查询。'); }
    finally { updateRecharge(); }
  }
  async function onAlipayReturn(orderId) {
    if (merchantOrder !== orderId) return;
    sdkActive = false;
    await checkOrder(orderId);
  }
  function initializeTemplateSearch() {
    const toggle = control('template-search-toggle'), form = control('template-search');
    const input = control('template-search-input'), clear = control('template-search-clear');
    const list = control('template-list'), status = control('template-search-status');
    const normalize = value => value.normalize('NFKC').toLowerCase().trim();
    function filter() {
      const keywords = normalize(input.value).split(/\s+/).filter(Boolean);
      const activeCat = control('template-categories')?.dataset.active || '';
      const favOnly = control('template-fav-filter')?.getAttribute('aria-pressed') === 'true';
      list.classList.toggle('is-filtered', Boolean(activeCat || favOnly || keywords.length));
      let count = 0;
      for (const card of list.children) {
        const searchable = normalize(card.querySelector('.template-info').textContent);
        const catMatch = !activeCat || card.dataset.category === activeCat;
        const favMatch = !favOnly || card.dataset.saved === 'true';
        const kwMatch = keywords.every(keyword => searchable.includes(keyword));
        card.hidden = !(catMatch && favMatch && kwMatch);
        if (!card.hidden) count += 1;
      }
      clear.disabled = false;
      clear.textContent = input.value ? '清空' : '取消';
      const text = keywords.length && list.children.length
        ? (count ? `找到 ${count} 个模板` : '没有找到模板，试试「咖啡」或「招牌菜」。')
        : (favOnly && !count ? '还没有收藏模板，点卡片右上角小红心即可收藏。' : '');
      if (status.textContent !== text) status.textContent = text;
    }
    function setOpen(open) {
      form.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (!open) { input.value = ''; filter(); }
      else { clear.disabled = false; clear.textContent = input.value ? '清空' : '取消'; }
      (open ? input : toggle).focus();
    }
    toggle.onclick = () => setOpen(form.hidden);
    input.addEventListener('input', filter);
    input.addEventListener('search', () => {
      filter();
      if (!input.value) setOpen(false);
    });
    input.addEventListener('blur', event => {
      if (event.relatedTarget && form.contains(event.relatedTarget)) return;
      setTimeout(() => {
        if (!form.contains(document.activeElement) && !input.value.trim()) setOpen(false);
      }, 150);
    });
    clear.onclick = () => {
      const hadQuery = Boolean(input.value);
      input.value = '';
      filter();
      if (hadQuery) input.focus();
      else setOpen(false);
    };
    form.onsubmit = event => { event.preventDefault(); input.blur(); };
    form.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); setOpen(false); }
    });
    document.addEventListener('stellar:filter-templates', filter);
    new MutationObserver(filter).observe(list, { childList: true });
  }
  function initializeUI(serviceFeaturesChanged) {
    onServiceFeaturesChanged = serviceFeaturesChanged;
    const requestedTheme = new URLSearchParams(location.search).get('theme');
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.dataset.theme = requestedTheme === 'dark' || requestedTheme === 'light' ? requestedTheme : systemTheme;
    document.body.classList.add('android-client');
    initializeTemplateSearch();
    showService();
    void loadProfileAvatar();
    const home = document.querySelector('.top .brand');
    home.onclick = event => {
      event.preventDefault();
      control('nav-templates').click();
    };
    const account = control('android-account');
    const contactForm=control('benefits-contact-form');
    if (contactForm) {
      if (control('benefits-refresh')) control('benefits-refresh').onclick=()=>{void refreshBenefits(accountVisit);};
      async function changeContact(remove) {
        if (!benefits || contactForm.dataset.saving==='true') return;
        const visit=accountVisit,read=benefitsRead,contactVersion=benefits.contactVersion;
        const body=remove?{remove:true,contactVersion}:{phone:contactForm.elements.phone.value.trim(),consent:contactForm.elements.consent.checked,contactVersion};
        const state=control('benefits-contact-status');
        contactForm.dataset.saving='true';state.textContent='';
        for (const element of contactForm.elements) element.disabled=true;
        try {
          const data=await benefitRequest('/account/contact',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(6000)});
          if (visit!==accountVisit || read!==benefitsRead) return;
          contactForm.reset(); displayBenefits(data);
          state.textContent=remove?'授权已撤回，联系手机已删除。':'已保存本次填写的联系手机。';
        } catch(error) {
          if (visit===accountVisit && read===benefitsRead) state.textContent=error.message || '保存失败，请刷新账户权益后重试。';
        } finally {
          contactForm.dataset.saving='false';
          for (const element of contactForm.elements) element.disabled=false;
        }
      }
      contactForm.onsubmit=event=>{event.preventDefault();void changeContact(false);};
      control('benefits-revoke-phone').onclick=()=>{void changeContact(true);};
    }
    const accountButton = control('account-open');
    const amount = control('account-payment-amount');
    const agreement = control('account-agree');
    const termsDialog = control('android-recharge-terms-dialog');
    let termsAccepted = false;
    function openTerms(action = 'read') {
      termsDialog.dataset.action = action;
      agreement.checked = termsAccepted;
      control('terms-confirm-recharge').textContent = action === 'recharge'
        ? '同意并充值 ' + yuan(rechargeAmount) : '我已阅读并同意';
      updateRecharge();
      termsDialog.showModal();
    }
    agreement.onchange = updateRecharge;
    let accountOpener;
    async function openAccount(opener, section) {
      accountOpener = opener;
      const visit = ++accountVisit;
      void refreshBenefits(visit);
      account.scrollTop = 0;
      rechargeAmount = 0;
      amount.hidden = true;
      const shopNode = control('account-shop-name');
      if (shopNode) shopNode.textContent = state.store?.name || '未设门店';
      const envNode = control('asset-env-count');
      if (envNode) envNode.textContent = `${state.environment.length} 张环境 · ${state.products.length} 份产品图`;
      const hostNode = control('asset-host-count');
      if (hostNode) hostNode.textContent = `${state.portraits?.length || 0} 个我的形象`;
      const tplNode = control('asset-tpl-count');
      if (tplNode) tplNode.textContent = `${state.favoriteTemplates?.length || 0} 个收藏模板`;
      if (window.StellarAccountAssets?.syncCounts) window.StellarAccountAssets.syncCounts();

      termsAccepted = false;
      agreement.checked = false;
      if (control('wallet-cash-section')) control('wallet-cash-section').hidden = true;
      paymentStatus('支付宝充值暂未开通，不会扣款。');
      updateRecharge();
      if (window.StellarShowTab) window.StellarShowTab('account');
      else {
        account.hidden = false;
        accountButton.setAttribute('aria-pressed', 'true');
      }
      if (section) {
        const target = control(section);
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest' });
      }
      if (!connected() || typeof native?.payAlipay !== 'function') return;
      try {
        const reply = await remote('/android/capabilities', { signal: AbortSignal.timeout(6000) });
        saveCapabilities(reply);
        const quote = reply.alipayRecharge;
        if (quote?.enabled !== true || quote.termsVersion !== termsVersion || !Number.isSafeInteger(quote.amountFen) || quote.amountFen <= 0 || account.hidden || visit !== accountVisit) return;
        const wallet = await syncWallet();
        if (!wallet || account.hidden || visit !== accountVisit) return;
        if (control('wallet-cash-section')) control('wallet-cash-section').hidden = false;
        rechargeAmount = quote.amountFen;
        amount.textContent = '本次充值：¥' + (rechargeAmount / 100).toFixed(2);
        amount.hidden = false;
        paymentStatus(acceptingNewOrders?'通过支付宝支付，到账金额由服务端确认。':'新充值已暂停，已有订单仍可查询和继续支付。');
        const saved = state.paymentOrder?.origin === remoteAddress() ? state.paymentOrder.id : null;
        const current = wallet.pendingOrderId || saved;
        if (!sdkActive && !rechargeBusy && orderIdValid(current)) {
          merchantOrder = current;
          await checkOrder(current);
        }
      } catch (error) {
        if (account.hidden || visit !== accountVisit) return;
        paymentStatus(error?.name === 'TimeoutError' || error instanceof TypeError
          ? '网络连接超时，请检查网络后重新进入个人页刷新积分与权益状态。'
          : (error?.message || '暂未获取到权益状态，请稍后重试。'));
      }
      finally { updateRecharge(); }
    }
    accountButton.onclick = () => openAccount(accountButton);

    const authDialog = control('android-auth-dialog');
    if (authDialog) {
      const authStatus = control('auth-status');
      const onekeyForm = control('auth-panel-onekey');
      const smsForm = control('auth-panel-sms');
      const serviceForm = control('auth-panel-service');
      const serviceCode = control('auth-service-code');
      const serviceSubmit = control('auth-service-submit');
      const serviceSwitch = control('auth-service-switch');
      const smsPhoneInput = control('auth-sms-phone');
      const smsCodeInput = control('auth-sms-code');
      const smsSendBtn = control('auth-sms-send');
      const modeSwitchBtn = control('auth-mode-switch');
      const agreeCheck = control('auth-onekey-agree');
      const legalRow = control('auth-legal-check');
      const legalPreview = control('auth-legal-preview');
      let authMode = 'sms';
      let demoCode = '';
      let activation;
      const smsOrigin = () => (previewSim ? '' : activationOrigin() || (connected() ? remoteAddress() : null));

      const setAuthStatus = (text = '', isError = false) => {
        if (!authStatus) return;
        authStatus.textContent = text;
        authStatus.hidden = !text;
        authStatus.classList.toggle('is-error', isError);
      };

      const requireLegalAgree = () => {
        if (agreeCheck?.checked) return true;
        if (legalRow) {
          legalRow.classList.remove('is-attention');
          void legalRow.offsetWidth;
          legalRow.classList.add('is-attention');
        }
        setAuthStatus('请先阅读并勾选同意用户服务协议与隐私政策。', true);
        return false;
      };

      const setAuthMode = mode => {
        authMode = mode;
        if (onekeyForm) onekeyForm.hidden = authMode !== 'onekey';
        if (smsForm) smsForm.hidden = authMode !== 'sms';
        if (serviceForm) serviceForm.hidden = mode !== 'service';
        if (modeSwitchBtn) modeSwitchBtn.textContent = mode === 'sms' ? '本地匿名体验 ›' : '手机号验证码登录 ›';
        if (serviceSwitch) serviceSwitch.hidden = mode === 'service';
        const origin = activationOrigin();
        const available = Boolean(origin && !previewSim);
        if (serviceSubmit) serviceSubmit.disabled = !available || Boolean(activation);
        if (serviceCode) serviceCode.disabled = !available;
        const destination = control('auth-service-origin');
        if (destination) destination.textContent = previewSim ? '模拟器已直连本地/云端出片服务，请使用手机号验证码登录。' :
          origin ? '出片服务地址 ' + origin : '此安装包尚未配置出片服务，请向服务方领取联调安装包。';
        setAuthStatus();
        if (legalPreview) legalPreview.hidden = true;
      };

      const legalTexts = {
        terms: '《用户服务协议》摘要：本应用由星造娱乐传媒(深圳)有限公司提供探店短视频辅助创作服务，账号仅限合法商业宣传与个人授权肖像制作使用，禁止制作侵权、虚假或违法内容。',
        privacy: '手机号体验仅在本机保存脱敏号码。开通出片服务时，页面所示服务器将收到设备接入码和本次安装标识，用于识别本设备。',
      };

      authDialog.querySelectorAll('[data-auth-doc]').forEach(link => {
        link.onclick = () => {
          const kind = link.dataset.authDoc === 'privacy' ? 'privacy' : 'terms';
          if (typeof window.StellarOpenLegal === 'function') {
            window.StellarOpenLegal(kind);
            return;
          }
          if (!legalPreview || !legalTexts[kind]) return;
          const sameOpen = !legalPreview.hidden && legalPreview.dataset.doc === kind;
          legalPreview.dataset.doc = kind;
          legalPreview.textContent = legalTexts[kind];
          legalPreview.hidden = sameOpen;
        };
      });

      if (agreeCheck) {
        agreeCheck.onchange = () => {
          legalRow?.classList.remove('is-attention');
          if (agreeCheck.checked) setAuthStatus();
        };
      }

      if (modeSwitchBtn) {
        modeSwitchBtn.onclick = () => {
          setAuthMode(authMode === 'sms' ? 'onekey' : 'sms');
          if (authMode === 'sms') smsPhoneInput?.focus();
        };
      }

      const openAuth = (mode = !previewSim && activationOrigin() ? 'service' : 'sms') => {
        if (agreeCheck) agreeCheck.checked = false;
        if (smsCodeInput) smsCodeInput.value = '';
        if (serviceCode) serviceCode.value = '';
        demoCode = '';
        setAuthMode(mode);
        legalRow?.classList.remove('is-attention');
        if (!authDialog.open) authDialog.showModal();
      };
      const loginOpenBtn = control('account-login-open');
      if (loginOpenBtn) loginOpenBtn.onclick = () => openAuth();
      const makeLoginBtn = control('make-login-prompt');
      if (makeLoginBtn) makeLoginBtn.onclick = () => openAuth(previewSim ? 'sms' : 'service');
      const quickLoginBtn = control('quick-login-prompt');
      if (quickLoginBtn) quickLoginBtn.onclick = () => openAuth(previewSim ? 'sms' : 'service');
      const quickPricePill = control('quick-price-pill');
      if (quickPricePill) quickPricePill.onclick = () => { if (!connected()) openAuth(); };
      const authCloseBtn = control('auth-close');
      if (authCloseBtn) authCloseBtn.onclick = () => authDialog.close();
      authDialog.addEventListener('close', () => {
        activation?.abort();
        if (serviceCode) serviceCode.value = '';
        if (smsPhoneInput) smsPhoneInput.value = '';
        if (smsCodeInput) smsCodeInput.value = '';
        demoCode = '';
      });
      if (serviceSwitch) serviceSwitch.onclick = () => setAuthMode('service');
      if (serviceForm) serviceForm.onsubmit = async event => {
        event.preventDefault();
        if (!requireLegalAgree() || activation || serviceSubmit.disabled) return;
        activation = new AbortController();
        const timeout = setTimeout(() => activation?.abort(), 10000);
        serviceSubmit.disabled = true;
        modeSwitchBtn.disabled = true;
        setAuthStatus('正在连接出片服务…');
        try {
          await request('/session', { method: 'POST', body: JSON.stringify({ androidCode: serviceCode.value }), signal: activation.signal });
          authDialog.close();
          if (!account.hidden) await openAccount(accountButton);
          else void syncWallet();
        } catch (error) {
          if (authDialog.open) setAuthStatus(error.name === 'AbortError' || error instanceof TypeError ? '连接失败，请检查网络后重试。' : error.message, true);
        } finally {
          clearTimeout(timeout);
          activation = null;
          modeSwitchBtn.disabled = false;
          serviceSubmit.disabled = !activationOrigin() || previewSim;
        }
      };

      if (smsSendBtn) {
        smsSendBtn.onclick = async () => {
          const phone = (smsPhoneInput?.value || '').trim();
          if (!/^1[3-9]\d{9}$/.test(phone)) return setAuthStatus('请输入正确的 11 位手机号码。', true);
          const origin = smsOrigin();
          if (origin === null) {
            demoCode = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
            if (smsCodeInput && !smsCodeInput.value) smsCodeInput.value = demoCode;
            return setAuthStatus('本机体验码 ' + demoCode);
          }
          smsSendBtn.disabled = true;
          setAuthStatus('正在发送验证码…');
          try {
            const response = await fetch(origin + '/api/auth/sms/send', {
              method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ phone }), signal: AbortSignal.timeout(8000),
            });
            const reply = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(reply.message || '验证码发送失败，请稍后重试。');
            if (reply.devCode) {
              demoCode = '';
              if (smsCodeInput) smsCodeInput.value = reply.devCode;
              setAuthStatus('测试验证码 ' + reply.devCode);
            } else {
              setAuthStatus('验证码已发送至尾号 ' + phone.slice(-4) + '，请注意查收。');
            }
          } catch (error) {
            setAuthStatus(error?.message || '验证码发送失败，请稍后重试。', true);
          } finally {
            smsSendBtn.disabled = false;
          }
        };
      }

      if (onekeyForm) {
        onekeyForm.onsubmit = event => {
          event.preventDefault();
          if (!requireLegalAgree()) return;
          const prev = readAccount() || {};
          saveAccount({ ...prev, mode: 'local', label: prev.nickname || '本地体验用户', loggedInAt: Date.now() });
          showService();
          authDialog.close();
        };
      }

      if (smsForm) {
        smsForm.onsubmit = async event => {
          event.preventDefault();
          const phone = (smsPhoneInput?.value || '').trim();
          const code = (smsCodeInput?.value || '').trim();
          if (!/^1[3-9]\d{9}$/.test(phone)) return setAuthStatus('请输入正确的 11 位手机号码。', true);
          if (!/^\d{6}$/.test(code)) return setAuthStatus('请先获取并输入 6 位验证码。', true);
          if (!requireLegalAgree()) return;
          const origin = smsOrigin();
          const masked = phone.slice(0, 3) + '****' + phone.slice(7);
          if (origin === null) {
            if (!demoCode || code !== demoCode) return setAuthStatus('请查看并输入本页的 6 位体验码。', true);
            const prev = readAccount() || {};
            saveAccount({ ...prev, mode: 'sms', label: prev.nickname || masked, loggedInAt: Date.now() });
            if (smsCodeInput) smsCodeInput.value = '';
            showService();
            authDialog.close();
            return;
          }
          const smsSubmitBtn = control('auth-sms-submit');
          if (smsSubmitBtn) smsSubmitBtn.disabled = true;
          setAuthStatus('正在登录…');
          try {
            const response = await fetch(origin + '/api/auth/sms/verify', {
              method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ phone, code }), signal: AbortSignal.timeout(10000),
            });
            const reply = await response.json().catch(() => ({}));
            if (!response.ok || !reply.token) throw new Error(reply.message || '登录失败，请检查验证码。');
            if (previewSim) {
              localStorage.setItem(fixedPreviewSessionKey, reply.token);
              saveCapabilities(reply);
            } else {
              if (native?.setBackend && !native.setBackend(origin)) throw new Error('设备无法连接此服务地址。');
              localStorage.removeItem(sessionKey);
              localStorage.setItem(endpointKey, origin);
              localStorage.setItem(sessionKey, reply.token);
              capabilityRefresh = null;
              saveCapabilities(reply);
            }
            const prev = readAccount() || {};
            const phoneLabel = reply.phoneMasked || masked;
            switchWorkspaceForPhone(phoneLabel);
            saveAccount({ ...prev, mode: 'phone', phoneMasked: phoneLabel, label: prev.nickname || phoneLabel, loggedInAt: Date.now() });
            onServiceFeaturesChanged?.();
            if (smsCodeInput) smsCodeInput.value = '';
            showService();
            authDialog.close();
            if (!account.hidden) await openAccount(accountButton);
            else void refreshBenefits(accountVisit);
          } catch (error) {
            setAuthStatus(error?.message || '登录失败，请重试。', true);
          } finally {
            if (smsSubmitBtn) smsSubmitBtn.disabled = false;
          }
        };
      }
    }

    const profileDialog = control('android-profile-dialog');
    if (profileDialog) {
      const preview = control('profile-preview-avatar');
      const nicknameInput = control('profile-nickname');
      const shopInput = control('profile-shopname');
      const avatarFile = control('profile-avatar-file');
      const profileStatus = control('profile-status');
      const profileLogoutBtn = control('profile-logout-btn');
      const swatches = Array.from(profileDialog.querySelectorAll('[data-avatar-color]'));
      let draftAvatarBlob = null;
      let draftAvatarPreviewUrl = '';
      let draftColor = 'vermilion';

      const revokeDraftPreview = () => {
        if (draftAvatarPreviewUrl && draftAvatarPreviewUrl !== profileAvatarUrl) {
          URL.revokeObjectURL(draftAvatarPreviewUrl);
        }
        draftAvatarPreviewUrl = '';
      };
      const setProfileStatus = (text = '', isError = false) => {
        if (!profileStatus) return;
        profileStatus.textContent = text;
        profileStatus.hidden = !text;
        profileStatus.classList.toggle('is-error', isError);
      };
      const renderPreview = () => {
        if (!preview) return;
        swatches.forEach(s => s.setAttribute('aria-pressed', String(!draftAvatarPreviewUrl && s.dataset.avatarColor === draftColor)));
        preview.dataset.avatarTheme = draftColor;
        if (draftAvatarPreviewUrl) {
          const img = document.createElement('img');
          img.src = draftAvatarPreviewUrl;
          img.alt = '头像预览';
          preview.replaceChildren(img);
        } else {
          const nameVal = (nicknameInput?.value || '').trim() || (shopInput?.value || '').trim();
          preview.textContent = nameVal ? nameVal.slice(0, 1) : '商';
        }
      };
      const openProfileEditor = async () => {
        const current = readAccount() || {};
        revokeDraftPreview();
        draftAvatarBlob = null;
        if (current.avatarId && !profileAvatarUrl) await loadProfileAvatar();
        draftAvatarPreviewUrl = profileAvatarUrl || '';
        draftColor = current.avatarTheme || 'vermilion';
        if (nicknameInput) nicknameInput.value = current.nickname || (current.label && !/^1\d\d\*{4}\d{4}$/.test(current.label) && current.label !== '试点授权商户' ? current.label : '');
        if (shopInput) shopInput.value = state.store?.name || '';
        if (profileLogoutBtn) profileLogoutBtn.hidden = !(connected() || Boolean(current.label));
        setProfileStatus();
        renderPreview();
        if (!profileDialog.open) profileDialog.showModal();
      };
      if (profileLogoutBtn) {
        profileLogoutBtn.onclick = async () => {
          revokeDraftPreview();
          draftAvatarBlob = null;
          await request('/session', { method: 'DELETE' });
          profileDialog.close();
        };
      }
      control('account-avatar')?.addEventListener('click', () => { void openProfileEditor(); });
      document.querySelector('.account-profile-info')?.addEventListener('click', () => { void openProfileEditor(); });
      control('profile-close')?.addEventListener('click', () => { revokeDraftPreview(); profileDialog.close(); });
      nicknameInput?.addEventListener('input', renderPreview);
      shopInput?.addEventListener('input', renderPreview);
      swatches.forEach(swatch => {
        swatch.onclick = () => {
          revokeDraftPreview();
          draftAvatarBlob = null;
          draftColor = swatch.dataset.avatarColor || 'vermilion';
          renderPreview();
        };
      });
      control('profile-avatar-pick')?.addEventListener('click', () => avatarFile?.click());
      control('profile-avatar-reset')?.addEventListener('click', () => {
        revokeDraftPreview();
        draftAvatarBlob = null;
        renderPreview();
      });
      if (avatarFile) {
        avatarFile.onchange = async () => {
          const file = avatarFile.files?.[0];
          avatarFile.value = '';
          if (!file) return;
          try {
            if (!file.size || file.size > 12 * 1024 * 1024) throw new Error('请选择小于 12 MB 的图片。');
            const image = await bitmap(file);
            const size = 256;
            const sheet = canvas(size, size);
            const ctx = sheet.getContext('2d');
            const side = Math.min(image.naturalWidth, image.naturalHeight);
            const sx = Math.round((image.naturalWidth - side) / 2);
            const sy = Math.round((image.naturalHeight - side) / 2);
            ctx.drawImage(image, sx, sy, side, side, 0, 0, size, size);
            const blob = await asJpeg(sheet);
            revokeDraftPreview();
            draftAvatarBlob = blob;
            draftAvatarPreviewUrl = URL.createObjectURL(blob);
            setProfileStatus();
            renderPreview();
          } catch (error) {
            setProfileStatus(error?.message || '无法读取图片，请换一张照片试试。', true);
          }
        };
      }
      const profileForm = control('profile-edit-form');
      if (profileForm) {
        profileForm.onsubmit = async event => {
          event.preventDefault();
          const current = readAccount() || {};
          const nickname = (nicknameInput?.value || '').trim();
          const shopname = (shopInput?.value || '').trim();
          if (shopname) {
            state.store = { ...(state.store || {}), name: shopname };
            store();
          } else if (state.store?.name) {
            state.store = { ...(state.store || {}), name: '' };
            store();
          }
          let avatarId = current.avatarId || '';
          if (draftAvatarBlob) {
            avatarId = 'profile-avatar-' + uuid();
            await fileRecord(avatarId, draftAvatarBlob);
            const savedAsset = await asset(avatarId);
            profileAvatarUrl = savedAsset?.url || '';
          } else if (!draftAvatarPreviewUrl) {
            avatarId = '';
            profileAvatarUrl = '';
          }
          const updated = {
            ...current,
            mode: current.mode || 'local',
            label: nickname || current.label || shopname || '门店主理人',
            nickname,
            avatarId,
            avatarUrl: '',
            avatarTheme: draftColor,
            loggedInAt: current.loggedInAt || Date.now(),
          };
          saveAccount(updated);
          revokeDraftPreview();
          showService();
          profileDialog.close();
        };
      }
    }

    for (const jump of account.querySelectorAll('[data-account-jump]')) {
      jump.onclick = () => {
        const dest = jump.dataset.accountJump;
        if (dest === 'history') control('nav-history')?.click();
        else if (dest === 'store' || dest === 'products') {
          if (window.StellarAccountAssets) window.StellarAccountAssets.openStore();
          else document.querySelector('#steps [data-step="1"]')?.click();
        } else if (dest === 'avatars') {
          if (window.StellarAccountAssets) window.StellarAccountAssets.openHosts();
          else document.querySelector('#steps [data-step="3"]')?.click();
        } else if (dest === 'saved-templates') {
          control('nav-templates')?.click();
          const favBtn = control('template-fav-filter');
          if (favBtn && favBtn.getAttribute('aria-pressed') !== 'true') favBtn.click();
        }
      };
    }
    const walletSheet = control('android-wallet-sheet');
    if (walletSheet) {
      const walletTabs = Array.from(walletSheet.querySelectorAll('[data-wallet-tab]'));
      const vipPanel = control('wallet-panel-vip');
      const creditsPanel = control('wallet-panel-credits');
      const switchWalletTab = target => {
        walletTabs.forEach(tab => tab.setAttribute('aria-selected', String(tab.dataset.walletTab === target)));
        if (vipPanel) vipPanel.hidden = target !== 'vip';
        if (creditsPanel) creditsPanel.hidden = target !== 'credits';
      };
      walletTabs.forEach(tab => { tab.onclick = () => switchWalletTab(tab.dataset.walletTab); });
      const openWalletSheet = (tab = 'credits', scrollNotice = false) => {
        switchWalletTab(tab);
        walletSheet.scrollTop = 0;
        if (!walletSheet.open) walletSheet.showModal();
        if (scrollNotice) control('account-payment-footer')?.scrollIntoView({ block: 'start' });
      };
      const vipBtn = control('open-vip-sheet');
      if (vipBtn) vipBtn.onclick = () => openWalletSheet('vip');
      const creditsBtn = control('open-credits-sheet');
      if (creditsBtn) creditsBtn.onclick = () => openWalletSheet('credits');
      const closeSheet = control('wallet-sheet-close');
      if (closeSheet) closeSheet.onclick = () => walletSheet.close();
      const termsClose = control('terms-dialog-close');
      if (termsClose && termsDialog) termsClose.onclick = () => termsDialog.close();
      const vipCards = Array.from(walletSheet.querySelectorAll('.vip-tier-card'));
      const vipSubscribeBtn = control('vip-subscribe-btn');
      const vipNote = control('vip-payment-note');
      const pointsCards = Array.from(walletSheet.querySelectorAll('.points-pack-card'));
      const pointsBuyBtn = control('points-buy-btn');
      const pointsBuyNote = control('points-buy-note');
      const selectedVip = () => vipCards.find(card => card.getAttribute('aria-pressed') === 'true') || vipCards[0] || null;
      const selectedPack = () => pointsCards.find(card => card.getAttribute('aria-pressed') === 'true') || pointsCards[0] || null;
      const syncVipPlan = () => {
        const current = selectedVip();
        if (!current) return;
        const planName = current.dataset.vipName || '商家会员';
        const planPrice = current.dataset.vipPrice || '';
        if (vipSubscribeBtn) vipSubscribeBtn.textContent = `立即开通${planName.split('（')[0]} · ${planPrice.split('/')[0]}`;
        if (vipNote) vipNote.textContent = `当前方案为${planName}，方案价 ${planPrice}。`;
      };
      const syncPointsPack = () => {
        const current = selectedPack();
        if (!current) return;
        const label = current.dataset.pointsLabel || '积分包';
        const fen = Number(current.dataset.pointsFen || 0);
        const priceText = fen ? yuan(fen) : '';
        if (pointsBuyBtn) pointsBuyBtn.textContent = `立即充值 ${label.replace(/(体验包|超值包|店主包|机构包|尊享包)$/, '')} · ${priceText}`;
        if (pointsBuyNote) pointsBuyNote.textContent = `当前选中 ${label}（${priceText}）。`;
      };
      vipCards.forEach(card => {
        card.onclick = () => {
          vipCards.forEach(item => item.setAttribute('aria-pressed', String(item === card)));
          syncVipPlan();
        };
      });
      pointsCards.forEach(card => {
        card.onclick = () => {
          pointsCards.forEach(item => item.setAttribute('aria-pressed', String(item === card)));
          syncPointsPack();
        };
      });
      syncVipPlan();
      syncPointsPack();

      let commerceBusy = false;
      async function purchaseSku({ kind, skuId, label, amountFen, triggerBtn, noteEl }) {
        if (commerceBusy) return;
        if (!connected() && !previewSim) {
          if (noteEl) noteEl.textContent = '请先登录或接入出片服务后再开通/充值。';
          return;
        }
        if (!termsAccepted) {
          openTerms(kind === 'membership' ? 'vip' : 'points');
          return;
        }
        const canWallet = Boolean(walletAvailable && commerceChannels?.wallet && lastWalletBalanceFen >= amountFen);
        const canSandbox = Boolean(commerceChannels?.sandbox || (previewSim && !commerceChannels?.wallet));
        if (!canWallet && !canSandbox) {
          if (walletAvailable && noteEl) {
            noteEl.textContent = `当前账户额度不足（需 ${yuan(amountFen)}），请先完成充值后再开通。`;
          } else if (noteEl) {
            const ownerId = benefits?.owner || control('feedback-owner-copy')?.value || '';
            if (ownerId) { try { await navigator.clipboard?.writeText(ownerId); } catch {} }
            noteEl.textContent = `线上收银台暂未对接此商品，请联系运营协助开通「${label}」。`;
          }
          return;
        }
        const channel = canWallet ? 'wallet' : 'sandbox';
        const confirmMsg = channel === 'wallet'
          ? `确认使用钱包余额支付 ${yuan(amountFen)} 购买「${label}」并立即到账？`
          : `测试联调模式：确认模拟购买「${label}」（非真实扣款），立即激活权益并到账积分？`;
        if (!window.confirm(confirmMsg)) return;
        commerceBusy = true;
        if (triggerBtn) triggerBtn.disabled = true;
        if (noteEl) noteEl.textContent = '正在处理订单并到账…';
        try {
          const reply = await benefitRequest('/commerce/orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uuid() },
            body: JSON.stringify({ kind, skuId, channel, confirmNow: channel === 'sandbox' }),
            signal: AbortSignal.timeout(10000),
          });
          if (reply?.benefits) displayBenefits(reply.benefits);
          if (reply?.wallet) showWallet(reply.wallet);
          if (pointsBilling) pointsBilling = { ...pointsBilling, enabled: true };
          else pointsBilling = { enabled: true, imagePoints: 10, videoPrices: { 15: 100, 18: 120, 20: 130, 25: 160, 30: 200, 60: 400 }, defaultVideoPoints: 100 };
          showService();
          if (control('android-ledger-sheet')?.open) void loadLedger();
          if (noteEl) {
            noteEl.textContent = `已到账「${label}」，当前可用积分 ${reply?.benefits?.points ?? benefits?.points ?? 0} 分。`;
          }
        } catch (error) {
          if (noteEl) noteEl.textContent = error?.message || '订单处理失败，请重试。';
        } finally {
          commerceBusy = false;
          if (triggerBtn) triggerBtn.disabled = false;
        }
      }
      if (vipSubscribeBtn) {
        vipSubscribeBtn.onclick = () => {
          const current = selectedVip();
          if (!current) return;
          void purchaseSku({
            kind: 'membership',
            skuId: current.dataset.vipPlan,
            label: current.dataset.vipName || '商家会员',
            amountFen: Number(current.dataset.vipFen || 0),
            triggerBtn: vipSubscribeBtn,
            noteEl: vipNote,
          });
        };
      }
      if (pointsBuyBtn) {
        pointsBuyBtn.onclick = () => {
          const current = selectedPack();
          if (!current) return;
          void purchaseSku({
            kind: 'points',
            skuId: current.dataset.pointsSku,
            label: current.dataset.pointsLabel || '积分包',
            amountFen: Number(current.dataset.pointsFen || 0),
            triggerBtn: pointsBuyBtn,
            noteEl: pointsBuyNote,
          });
        };
      }
      const vipTermsBtn = control('vip-open-terms');
      if (vipTermsBtn && termsDialog) vipTermsBtn.onclick = () => openTerms();
      const termsConfirm = control('terms-confirm-recharge');
      if (termsConfirm && termsDialog) {
        termsConfirm.onclick = () => {
          if (!control('account-agree')?.checked) return;
          const action = termsDialog.dataset.action;
          termsAccepted = true;
          termsDialog.close();
          syncVipPlan();
          syncPointsPack();
          if (action === 'recharge' && !control('account-recharge').disabled) {
            control('account-recharge').click();
          } else if (action === 'vip' && vipSubscribeBtn) {
            vipSubscribeBtn.click();
          } else if (action === 'points' && pointsBuyBtn) {
            pointsBuyBtn.click();
          }
        };
      }
      const legalDialog = control('android-legal-dialog');
      const openLegal = (tab = 'terms') => {
        if (!legalDialog) return openTerms();
        legalDialog.querySelectorAll('[data-legal-tab]').forEach(btn => {
          const active = btn.dataset.legalTab === tab;
          btn.setAttribute('aria-selected', String(active));
        });
        if (control('legal-panel-terms')) control('legal-panel-terms').hidden = tab !== 'terms';
        if (control('legal-panel-privacy')) control('legal-panel-privacy').hidden = tab !== 'privacy';
        if (!legalDialog.open) legalDialog.showModal();
      };
      if (legalDialog) {
        control('legal-dialog-close').onclick = () => legalDialog.close();
        legalDialog.querySelectorAll('[data-legal-tab]').forEach(btn => {
          btn.onclick = () => openLegal(btn.dataset.legalTab);
        });
        const openRech = control('legal-open-recharge-terms');
        if (openRech) openRech.onclick = () => { legalDialog.close(); openTerms(); };
      }
      const termsBtn = control('account-jump-terms');
      if (termsBtn) termsBtn.onclick = () => openLegal('terms');
      const walletTermsBtn = control('wallet-open-terms');
      if (walletTermsBtn && termsDialog) walletTermsBtn.onclick = () => openTerms();
      window.StellarOpenLegal = openLegal;
    }
    const ledgerSheet = control('android-ledger-sheet');
    const ledgerList = control('benefits-ledger-list');
    const ledgerRefresh = control('ledger-refresh');
    const ledgerStatusNote = control('ledger-status-note');
    let ledgerItems = [];
    let ledgerFilter = 'all';
    let ledgerFetchBusy = false;

    function classifyLedgerItem(item) {
      if (item.kind === 'wallet_credit') return 'credit';
      if (item.kind === 'points_admin') return (item.pointsDelta ?? 0) >= 0 ? 'credit' : 'debit';
      return 'debit';
    }

    function renderLedgerList() {
      if (!ledgerList) return;
      const filtered = ledgerFilter === 'all'
        ? ledgerItems
        : ledgerItems.filter(item => classifyLedgerItem(item) === ledgerFilter);
      if (ledgerStatusNote) {
        if (!ledgerItems.length) {
          ledgerStatusNote.hidden = true;
        } else {
          ledgerStatusNote.textContent = `共显示最近 ${filtered.length} 条记录（最多保留 30 条）`;
          ledgerStatusNote.hidden = false;
        }
      }
      if (!filtered.length) {
        const emptyText = ledgerFilter === 'credit'
          ? '暂无充值入账记录。'
          : ledgerFilter === 'debit'
            ? '暂无使用扣分记录。'
            : '暂无充值或积分变动记录。';
        ledgerList.innerHTML = `<li class="ledger-empty-state">${emptyText}</li>`;
        return;
      }
      ledgerList.replaceChildren(...filtered.map(item => {
        const li = document.createElement('li');
        const category = classifyLedgerItem(item);
        const isRefunded = item.status === '失败已退还' || item.status === '失败已释放' || (typeof item.pointsDelta === 'number' && item.pointsDelta === 0 && (item.pointsAmount || 0) > 0);
        const isHeld = item.status === '冻结中' || item.status === '预占中';
        li.className = 'ledger-row';

        const left = document.createElement('div');
        left.className = 'ledger-row-main';

        const titleRow = document.createElement('div');
        titleRow.className = 'ledger-title-row';

        const kindTag = document.createElement('span');
        kindTag.className = 'ledger-kind-badge ' + (category === 'credit' ? 'is-credit' : isRefunded ? 'is-refund' : isHeld ? 'is-held' : 'is-debit');
        kindTag.textContent = category === 'credit' ? '充值' : isRefunded ? '退还' : isHeld ? '冻结' : '扣分';

        const strong = document.createElement('strong');
        strong.textContent = item.title || '账单记录';
        titleRow.append(kindTag, strong);

        const meta = document.createElement('small');
        meta.className = 'ledger-meta-line';
        const dt = item.created ? new Date(item.created).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
        meta.textContent = [dt, item.status, item.detail].filter(Boolean).join(' · ');

        left.append(titleRow, meta);

        const rightWrap = document.createElement('div');
        rightWrap.className = 'ledger-amount-wrap';
        const right = document.createElement('span');
        right.className = 'ledger-amount ' + (category === 'credit' ? 'is-credit' : isRefunded ? 'is-refund' : 'is-debit');
        if (typeof item.pointsDelta === 'number') {
          if (item.pointsDelta > 0) {
            right.textContent = `+${item.pointsDelta} 积分`;
          } else if (item.pointsDelta < 0) {
            right.textContent = `${item.pointsDelta} 积分`;
          } else {
            right.textContent = '已退回';
            const sub = document.createElement('small');
            sub.className = 'ledger-amount-sub';
            sub.textContent = `原 ${item.pointsAmount || 0} 分`;
            rightWrap.append(right, sub);
          }
        } else if (typeof item.amountFenDelta === 'number') {
          right.textContent = item.amountFenDelta > 0 ? `+${yuan(item.amountFenDelta)}` : item.amountFenDelta < 0 ? `-${yuan(Math.abs(item.amountFenDelta))}` : '已释放';
        }
        if (!rightWrap.contains(right)) rightWrap.prepend(right);
        li.append(left, rightWrap);
        return li;
      }));
    }

    async function loadLedger() {
      syncLedgerSummary();
      if (!ledgerList) return;
      if (!connected() && !previewSim) {
        ledgerItems = [];
        if (ledgerStatusNote) ledgerStatusNote.hidden = true;
        ledgerList.innerHTML = '<li class="ledger-empty-state">请先登录并连接服务后再查看明细。</li>';
        return;
      }
      if (ledgerFetchBusy) return;
      ledgerFetchBusy = true;
      if (ledgerRefresh) ledgerRefresh.disabled = true;
      ledgerList.innerHTML = '<li class="ledger-empty-state">正在读取充值与扣分明细…</li>';
      try {
        const { items = [] } = await benefitRequest('/account/ledger', { signal: AbortSignal.timeout(6000) });
        ledgerItems = Array.isArray(items) ? items : [];
        renderLedgerList();
      } catch (error) {
        if (ledgerStatusNote) ledgerStatusNote.hidden = true;
        ledgerList.innerHTML = `<li class="ledger-empty-state">${error?.message || '明细加载失败。'}</li>`;
      } finally {
        ledgerFetchBusy = false;
        if (ledgerRefresh) ledgerRefresh.disabled = false;
      }
    }

    const openLedgerSheet = (filter = 'all') => {
      if (!ledgerSheet) return;
      ledgerFilter = filter;
      ledgerSheet.querySelectorAll('[data-ledger-filter]').forEach(btn => {
        btn.setAttribute('aria-selected', String(btn.dataset.ledgerFilter === ledgerFilter));
      });
      syncLedgerSummary();
      ledgerSheet.scrollTop = 0;
      if (!ledgerSheet.open) ledgerSheet.showModal();
      void loadLedger();
      if (!benefits && (connected() || previewSim)) void refreshBenefits(accountVisit);
    };

    if (ledgerSheet) {
      control('ledger-sheet-close')?.addEventListener('click', () => ledgerSheet.close());
      ledgerSheet.querySelectorAll('[data-ledger-filter]').forEach(btn => {
        btn.addEventListener('click', () => {
          ledgerFilter = btn.dataset.ledgerFilter || 'all';
          ledgerSheet.querySelectorAll('[data-ledger-filter]').forEach(item => {
            item.setAttribute('aria-selected', String(item === btn));
          });
          renderLedgerList();
        });
      });
    }
    control('account-open-ledger')?.addEventListener('click', () => openLedgerSheet('all'));
    control('wallet-open-ledger')?.addEventListener('click', () => openLedgerSheet('all'));
    if (ledgerRefresh) ledgerRefresh.onclick = () => { void loadLedger(); };
    const feedbackDialog = control('android-feedback-dialog');
    const openFeedback = control('account-open-feedback');
    if (feedbackDialog && openFeedback) {
      const fbCats = { template:'模板/文案', billing:'会员/积分', bug:'功能故障', other:'其他咨询' };
      const fbList = control('feedback-history-list');
      const fbHistory = control('feedback-history');
      async function loadFeedbackHistory() {
        if (!fbList) return;
        let items = [];
        if (connected() || previewSim) {
          try {
            const res = await benefitRequest('/account/feedback', { signal: AbortSignal.timeout(6000) });
            items = res.items || [];
          } catch {}
        }
        if (!items.length && Array.isArray(state.localFeedback)) items = state.localFeedback;
        if (!items.length) {
          fbList.innerHTML = '<li class="hint">暂无提交记录</li>';
          return;
        }
        fbList.replaceChildren(...items.map(item => {
          const li = document.createElement('li');
          li.className = 'ledger-row';
          const left = document.createElement('div');
          const strong = document.createElement('strong');
          strong.textContent = `[${fbCats[item.category] || '其他'}] ${item.message}`;
          const meta = document.createElement('small');
          meta.className = 'hint';
          const dt = item.created ? new Date(item.created).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
          meta.textContent = item.adminNote ? `${dt} · 回复：${item.adminNote}` : `${dt} · ${item.status === 'resolved' ? '已处理' : '已登记，待处理'}`;
          left.append(strong, meta);
          const right = document.createElement('span');
          right.className = 'ledger-amount';
          right.textContent = item.status === 'resolved' ? '已处理' : '待处理';
          li.append(left, right);
          return li;
        }));
      }
      if (fbHistory) fbHistory.ontoggle = () => { if (fbHistory.open) void loadFeedbackHistory(); };
      openFeedback.onclick = () => {
        if (control('feedback-owner-copy')) control('feedback-owner-copy').value = benefits?.owner || control('benefits-owner')?.value || '未连接服务';
        if (control('feedback-status')) control('feedback-status').hidden = true;
        if (fbHistory?.open) void loadFeedbackHistory();
        feedbackDialog.showModal();
      };
      control('feedback-dialog-close').onclick = () => feedbackDialog.close();
      control('feedback-copy-owner-btn').onclick = async () => {
        const val = control('feedback-owner-copy')?.value || '';
        if (!val || val === '未连接服务') return;
        try { await navigator.clipboard?.writeText(val); } catch {}
        const st = control('feedback-status');
        st.textContent = '已复制服务用户编号。';
        st.hidden = false;
      };
      control('feedback-form').onsubmit = async event => {
        event.preventDefault();
        const st = control('feedback-status');
        const msgInput = control('feedback-message');
        const category = control('feedback-category')?.value || 'other';
        const messageText = msgInput?.value.trim() || '';
        if (!messageText) return;
        st.textContent = '正在提交反馈…';
        st.hidden = false;
        try {
          if (connected() || previewSim) {
            await benefitRequest('/account/feedback', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ category, message: messageText }),
              signal: AbortSignal.timeout(8000),
            });
          } else {
            state.localFeedback = [{ category, message: messageText, created: Date.now(), status: 'open' }, ...(state.localFeedback || []).slice(0, 19)];
            store();
          }
          msgInput.value = '';
          st.textContent = '感谢您的反馈！我们已记录并将尽快核查处理。';
          if (fbHistory) { fbHistory.open = true; void loadFeedbackHistory(); }
        } catch (error) {
          st.textContent = error?.message || '反馈提交失败，请复制用户编号联系运营。';
        }
      };
    }
    const deleteDialog = control('android-delete-dialog');
    const openDelete = control('account-open-delete');
    if (deleteDialog && openDelete) {
      openDelete.onclick = () => {
        if (control('delete-account-confirm')) control('delete-account-confirm').checked = false;
        if (control('delete-account-status')) control('delete-account-status').hidden = true;
        deleteDialog.showModal();
      };
      control('delete-dialog-close').onclick = () => deleteDialog.close();
      const deleteBtn = control('delete-account-submit');
      deleteBtn.onclick = async () => {
        if (deleteBtn.disabled) return;
        const confirmCheck = control('delete-account-confirm');
        const st = control('delete-account-status');
        if (!confirmCheck?.checked) {
          st.textContent = '请先勾选确认注销条款。';
          st.hidden = false;
          return;
        }
        deleteBtn.disabled = true;
        st.textContent = '正在注销并清除数据…';
        st.hidden = false;
        try {
          if (connected() || previewSim) {
            await benefitRequest('/account/delete', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ confirm: 'DELETE_MY_ACCOUNT' }),
              signal: AbortSignal.timeout(10000),
            });
          }
          if (native?.setBackend) native.setBackend('');
          localStorage.clear();
          for (const dbName of ['stellar-materials', 'stellar-fixed-remix', 'stellar-studio-assets']) {
            try { indexedDB.deleteDatabase(dbName); } catch {}
          }
          deleteDialog.close();
          location.reload();
        } catch (error) {
          deleteBtn.disabled = false;
          st.textContent = error?.message || '注销请求失败，请稍后重试。';
        }
      };
    }
    const tutorialBtn = control('account-open-tutorial');
    if (tutorialBtn) {
      tutorialBtn.onclick = () => {
        const stepTutorial = document.querySelector('.tutorial-button');
        if (stepTutorial) stepTutorial.click();
      };
    }
    control('account-recharge').onclick = async () => {
      if (control('account-recharge').disabled) return;
      if (!termsAccepted) {
        openTerms('recharge');
        return;
      }
      const visit = accountVisit;
      const quotedFen = rechargeAmount;
      rechargeBusy = true;
      updateRecharge();
      try {
        const origin = remoteAddress();
        if (state.paymentRequest?.origin !== origin) state.paymentRequest = { origin, key: uuid() };
        store();
        const order = await remote('/android/alipay/orders', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': state.paymentRequest.key },
          body: JSON.stringify({ amountFen: quotedFen, termsVersion }), signal: AbortSignal.timeout(10000),
        });
        if (!orderIdValid(order.orderId) || (merchantOrder && merchantOrder !== order.orderId)) throw new Error();
        merchantOrder = order.orderId;
        canResume = false;
        state.paymentOrder = { id: merchantOrder, origin };
        store();
        if (['PENDING', 'CLOSED', 'CREDITED'].includes(order.status)) {
          await checkOrder(order.orderId);
          return;
        }
        if (order.amountFen !== quotedFen || typeof order.orderStr !== 'string') throw new Error();
        if (account.hidden || visit !== accountVisit || !termsAccepted || !native.payAlipay(merchantOrder, order.orderStr)) {
          paymentStatus('未打开支付宝，已有订单请先核实状态。');
          return;
        }
        sdkActive = true;
        paymentStatus('已请求打开支付宝。请以服务端确认结果为准。');
      } catch { if (visit === accountVisit) paymentStatus('暂未取得可用订单，请稍后再试。'); }
      finally { rechargeBusy = false; updateRecharge(); }
    };
    if (native && connected()) native.setBackend(remoteAddress());
    for (const selector of ['#portrait-authorized', '#add-topic', '#approved']) {
      const element = document.querySelector(selector);
      if (element) (element.closest('label') || element).hidden = true;
    }
    control('add-topic').closest('label').nextElementSibling.hidden = true;
    control('upload-portrait').textContent = '从相册添加出镜照';
    control('screenshot-auth-row').hidden = true;
    control('edit').textContent = '分享视频';
    control('publish').hidden = true;
    const note = control('publish').closest('.panel')?.querySelector('.hint');
    if (note) note.hidden = true;
    const nextBtn = control('next');
    if (nextBtn) nextBtn.hidden = true;
    const resumeWallet = () => {
      if (connected() && !document.hidden) void refreshCapabilities().then(syncWallet);
    };
    document.addEventListener('visibilitychange', resumeWallet);
    window.addEventListener('focus', resumeWallet);
    window.setInterval(() => { void syncWallet(); }, 8000);
    resumeWallet();
  }
  const DIALOG_STACK_ORDER = [
    'android-image-lightbox',
    'android-host-edit-dialog',
    'android-recharge-terms-dialog',
    'android-ledger-sheet',
    'android-legal-dialog',
    'android-feedback-dialog',
    'android-delete-dialog',
    'android-profile-dialog',
    'android-hosts-sheet',
    'android-store-sheet',
    'android-wallet-sheet',
    'android-auth-dialog',
    'tutorial-dialog',
    'template-dialog',
    'screenshot-editor',
    'quick-preset-dialog',
  ];
  function topOpenDialog() {
    for (const id of DIALOG_STACK_ORDER) {
      const el = control(id);
      if (el?.open) return el;
    }
    const open = Array.from(document.querySelectorAll('dialog[open]'));
    return open.length ? open[open.length - 1] : null;
  }
  function back() {
    const dialog = topOpenDialog();
    if (dialog) {
      if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
      return true;
    }
    const button = control('back');
    if (button && !button.hidden && !button.disabled) { button.click(); return true; }
    const job = control('job');
    if (job && !job.hidden) {
      if (control('waiting') && !control('waiting').hidden) return true;
      control('nav-history').click();
      return true;
    }
    if (control('account-open')?.getAttribute('aria-pressed') === 'true') {
      control('nav-templates').click(); return true;
    }
    if (control('nav-templates')?.getAttribute('aria-pressed') !== 'true') {
      control('nav-templates').click(); return true;
    }
    return false;
  }
  function setKeyboardVisible(open) {
    document.documentElement.toggleAttribute('data-ime-open', open);
    if (!open) return;
    requestAnimationFrame(() => {
      const field = document.activeElement;
      if (!field?.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]')) return;
      const bounds = field.getBoundingClientRect();
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop || 0;
      const bottom = top + (viewport?.height || window.innerHeight);
      if (bounds.top < top + 10 || bounds.bottom > bottom - 10) {
        field.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      }
    });
  }
  async function voicePreview(payload) {
    const call = async (url, token) => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    let res;
    if (connected()) {
      res = await call(remoteAddress() + '/api/studio/voice-preview', localStorage.getItem(sessionKey));
    } else if (previewSim) {
      let token = localStorage.getItem(fixedPreviewSessionKey);
      if (!token) { await fixedPreviewRequest('/android/capabilities'); token = localStorage.getItem(fixedPreviewSessionKey); }
      res = await call('/api/studio/voice-preview', token);
    } else {
      return { sampleText: '欢迎来到本店，今天主推这道招牌美食！' };
    }
    if (res.ok && res.headers.get('content-type')?.includes('audio/')) return { blob: await res.blob() };
    const data = await res.json().catch(() => ({}));
    return { sampleText: data.sampleText || '欢迎来到本店，今天主推这道招牌美食！', message: data.message };
  }
  function onSaveVideoResult(ok, text) {
    const note = control('message');
    if (note && text) {
      note.textContent = text;
      note.hidden = false;
      note.classList.toggle('is-error', !ok);
      note.classList.toggle('success', Boolean(ok));
    }
  }
  window.StellarAndroid = {
    request, initializeUI, getVideo, voicePreview, connected,
    get apimartActive() { return Boolean(state.remoteApimart); },
    previewMode: previewSim, back, setKeyboardVisible, onAlipayReturn, onSaveVideoResult,
  };
})();

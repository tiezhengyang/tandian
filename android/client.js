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
  let state = JSON.parse(localStorage.getItem(stateKey) || '{}');
  state = { environment: [], products: [], portraits: [], storePresets: [], activeStoreId: '', draft: {}, settings: null, ...state };
  if ((!state.storePresets || !state.storePresets.length) && state.store?.name) {
    state.storePresets = [{
      id: 'store-default',
      name: state.store.name,
      address: state.store.address || '',
      intro: state.store.intro || '',
      environmentIds: (state.environment || []).slice(),
    }];
    state.activeStoreId = 'store-default';
    state.products = state.products.map(product => ({ ...product, storeId: product.storeId || 'store-default' }));
  }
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

  function store() { localStorage.setItem(stateKey, JSON.stringify(state)); }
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
  function serviceAvatarId(id) {
    if (!connected() || !state.remoteApimart) return null;
    return Object.entries(state.imageRequests || {}).find(([, item]) =>
      item.kind === 'avatar' && item.asset === id && (!item.origin || item.origin === remoteAddress()))?.[0];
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
    onServiceFeaturesChanged?.(serviceFeatures());
    store();
    showService();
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
    const result = await fetch(origin + '/api' + path, {
      ...options, redirect: 'error', headers: { ...options.headers, Authorization: 'Bearer ' + session },
    });
    if (result.status === 401 && origin === remoteAddress() && session === localStorage.getItem(sessionKey)) {
      clearServiceSession();
      throw Object.assign(new Error('出片服务会话已失效，请重新连接。'), { status: 401 });
    }
    const content = result.status === 204 ? null : await result.json();
    if (origin !== remoteAddress() || session !== localStorage.getItem(sessionKey)) throw new Error('服务会话已变更，请重试。');
    if (!result.ok) throw Object.assign(new Error(content.message || '出片服务请求失败。'), { status: result.status });
    if (walletAvailable && (/^\/studio\/images(?:\/|$)/.test(path) || /^\/jobs(?:\/|$)/.test(path) || path === '/android/reels')) void syncWallet();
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
      const fee = previewSim ? 0 : videoQuote(plan);
      if (!previewSim && walletBilling && !Number.isSafeInteger(fee)) throw new Error('当前服务尚未开放此模板时长的付费生成。');
      const terms = [];
      if (fee) {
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
    const requested = Number.isInteger(input.duration) && PAID_VIDEO_SECONDS.includes(input.duration) ? input.duration
      : (input.duration === undefined ? currentPaidSeconds() : null);
    if (walletBilling && requested == null) throw new Error(`${input.duration} 秒付费视频暂未开放，不会扣款。`);
    const seconds = requested || 15;
    const videoFen = walletBilling ? standardVideoQuote(seconds) : null;
    if (walletBilling && !Number.isSafeInteger(videoFen)) throw new Error(`${seconds} 秒付费视频暂未开放，不会扣款。`);
    if (videoFen && !window.confirm(`生成 ${seconds} 秒视频：${yuan(videoFen)} / 条。成功后扣费，失败不扣费。继续生成？`)) throw new Error('已取消生成。');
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
      ...(videoFen ? { walletQuoteFen: videoFen, duration: seconds } : {}),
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
    saveCapabilities(await remote('/android/capabilities', { signal: AbortSignal.timeout(8000) }));
    const fee = walletBilling?.imageFen;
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
      const notice = [referenceId && '将把首张产品实拍图发送给出片服务及其 AI 生图供应商作为参考。', fee && '生成图片：' + yuan(fee) + ' / 张。成功后扣费，失败不扣费。'].filter(Boolean);
      if (notice.length && !window.confirm(notice.join('\n') + '\n继续生成？')) throw new Error('已取消生成。');
      entry = { signature, key: uuid(), fee };
      state.pendingImages[slot] = entry;
      store();
    }
    if (referenceId && !entry.referenceId && !entry.textOnly) {
      try {
        const upload = new FormData();
        upload.append('image', await materialJpeg(referenceId), 'reference.jpg');
        if (origin !== remoteAddress()) throw new Error('出片服务已变更，请重试。');
        const photo = await remote('/assets?kind=product', { method: 'POST', body: upload, signal: AbortSignal.timeout(30000) });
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
      if (origin !== remoteAddress()) throw new Error('出片服务已变更，请重试。');
      const { id } = await remote('/studio/images', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': entry.key },
        body: JSON.stringify({ kind, prompt, ...(entry.fee ? { walletQuoteFen: entry.fee } : {}),
          ...(entry.referenceId ? { referenceId: entry.referenceId } : {}) }),
        signal: AbortSignal.timeout(15000),
      });
      if (!id) throw new Error('生图提交结果未确认，请按原描述重试。');
      state.imageRequests = { ...state.imageRequests, [id]: { kind, origin, signature } };
      delete state.pendingImages[slot];
      store();
      return { id };
    } catch (error) {
      if ([400, 402, 409, 413, 415, 422, 429].includes(error.status)) { delete state.pendingImages[slot]; store(); }
      throw error;
    }
  }
  async function pollImage(pathname) {
    const pending = state.imageRequests?.[pathname.split('/').pop()];
    if (!pending || (pending.origin && pending.origin !== remoteAddress())) throw new Error('找不到这项生图任务。');
    if (pending.asset) return { state: 'READY', image: await asset(pending.asset) };
    const result = await remote(pathname);
    if (result.state === 'FAILED') { pending.failed = true; store(); }
    if (result.state !== 'READY') return result;
    const target = new URL(result.image.url);
    if (target.origin !== remoteAddress() || !target.pathname.startsWith('/studio-image/')) throw new Error('图片地址无效。');
    const image = await fetch(target, { redirect: 'error' });
    if (!image.ok) throw new Error('无法下载 AI 图片。');
    result.image = await keepImage(await image.blob(), pending.kind, true);
    pending.asset = result.image.id;
    store();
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
      state.storePresets = (state.storePresets || []).filter(item => item.id !== id);
      const clearOrphans = !state.storePresets.length;
      const removedProducts = new Set((state.products || []).filter(item => item.storeId === id || (clearOrphans && !item.storeId)).map(item => item.id));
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
      store(); return;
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
      state.products = state.products.filter(item => item.id !== id);
      if (state.draft?.productId === id) state.draft.productId = '';
      store();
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
      const origin = remoteAddress();
      const signature = JSON.stringify([origin, kind, prompt, referenceId || null]);
      return imageOperation(signature, () => startImage(kind, prompt, referenceId, origin, signature));
    }
    if (pathname.startsWith('/studio/images/')) {
      return imageOperation(remoteAddress() + pathname, () => pollImage(pathname));
    }
    if (pathname === '/android/product-prompt') return remote(pathname, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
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
      const fixed = await fixedPreviewRequest(pathname);
      return [...fixed, ...loadDemoJobs().map(resolveDemoJob)];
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
    if (pathname.startsWith('/jobs')) return remote(pathname);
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
  let walletAvailable = false, acceptingNewOrders = false, walletBilling = null, walletSync = null;
  let benefits = null, benefitsRead = 0;
  function clearBenefits() {
    benefits=null;
    benefitsRead++;
    const summary=control('benefits-summary');
    if (!summary) return;
    summary.textContent='连接服务后查看会员和积分。';
    for (const id of ['benefits-contact','benefits-identity']) { const element=control(id); element.hidden=true; element.open=false; }
    control('benefits-owner').value='';
    control('benefits-phone-state').textContent='';
    control('benefits-contact-status').textContent='';
    control('benefits-contact-form').reset();
  }
  function displayBenefits(data) {
    benefits=data;
    const membership=data.memberActive?data.memberLabel+' · 有效至 '+new Date(data.memberUntil).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'}):
      data.memberUntil?'会员已结束':'未开通会员';
    control('benefits-summary').textContent=membership+'　·　积分余额 '+data.points+' 分';
    control('benefits-identity').hidden=false;
    control('benefits-owner').value=data.owner;
    control('benefits-contact').hidden=false;
    control('benefits-phone-state').textContent=data.contactMasked?'已提供 '+data.contactMasked+'（未验证）':'尚未提供售后联系手机。';
    control('benefits-revoke-phone').hidden=!data.contactMasked;
  }
  function benefitRequest(path,options) {
    if (connected()) return remote(path,options);
    if (previewSim) return fixedPreviewRequest(path,options);
    throw new Error('请先开通并连接出片服务。');
  }
  async function refreshBenefits(visit) {
    if (!control('benefits-summary')) return;
    clearBenefits();
    if (!connected() && !previewSim) return;
    const read=benefitsRead;
    control('benefits-summary').textContent='正在查询账户权益…';
    try {
      const info=await benefitRequest('/account/benefits',{signal:AbortSignal.timeout(6000)});
      if (read===benefitsRead && visit===accountVisit) displayBenefits(info);
    } catch(error) {
      if (read===benefitsRead && visit===accountVisit) control('benefits-summary').textContent=error.message || '暂时无法查询账户权益，请刷新重试。';
    }
  }
  let profileAvatarUrl = '';
  const termsVersion = 'stellar-recharge-v1';
  const yuan = fen => '¥' + (fen / 100).toFixed(2);
  const PAID_VIDEO_SECONDS = [15, 30, 60];
  function offeredPaidSeconds() {
    const prices = walletBilling?.videoPrices;
    if (prices && typeof prices === 'object') return PAID_VIDEO_SECONDS.filter(seconds => Number.isSafeInteger(prices[seconds]));
    return Number.isSafeInteger(walletBilling?.videoFen) ? [15] : [];
  }
  function currentPaidSeconds() {
    const seconds = PAID_VIDEO_SECONDS.includes(state.paidSeconds) ? state.paidSeconds : 15;
    const offered = offeredPaidSeconds();
    return offered.length && !offered.includes(seconds) ? offered[0] : seconds;
  }
  function standardVideoQuote(seconds) {
    const prices = walletBilling?.videoPrices;
    if (prices && Number.isSafeInteger(prices[seconds])) return prices[seconds];
    return seconds === 15 && Number.isSafeInteger(walletBilling?.videoFen) ? walletBilling.videoFen : null;
  }
  function videoQuote(plan) {
    return plan ? (plan.duration === 15 ? walletBilling?.presenterVideoFen : null) : standardVideoQuote(currentPaidSeconds());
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
    const loggedIn = serviceConfigured || Boolean(profile?.label);
    const template = bundledTemplates?.find(item => item.id === state.settings?.templateId);
    const plan = template?.presenterRemix || template?.aiRemix;
    const offered = offeredPaidSeconds();
    const showPicker = !plan && offered.length > 1;
    const seconds = plan?.duration || currentPaidSeconds();
    const field = control('paid-duration-field');
    const select = control('paid-duration');
    if (field) field.hidden = !showPicker;
    if (select && showPicker) {
      for (const option of select.options) {
        const value = Number(option.value);
        const fen = walletBilling?.videoPrices?.[value];
        option.hidden = !offered.includes(value);
        option.textContent = Number.isSafeInteger(fen) ? `${value} 秒 · ${yuan(fen)}` : `${value} 秒`;
      }
      select.value = String(currentPaidSeconds());
    }
    const group = control('quick-duration-switch');
    if (group) {
      group.hidden = !showPicker;
      for (const button of group.querySelectorAll('[data-paid-seconds]')) {
        const value = Number(button.dataset.paidSeconds);
        button.hidden = !offered.includes(value);
        button.setAttribute('aria-pressed', String(value === currentPaidSeconds()));
      }
    }
    const videoFen = videoQuote(plan);
    const quoted = Number.isSafeInteger(videoFen);
    const output = control('checkout-price');
    if (output) output.value = quoted ? yuan(videoFen) : !serviceConfigured ? '待开通' : walletBilling ? '暂不可用' : '暂未提供';
    const label = control('checkout-label');
    if (label) label.textContent = quoted ? `${seconds} 秒视频` : '生成费用';
    const note = control('make-service-note');
    if (note) {
      note.textContent = !serviceConfigured ? (profile?.label ? '当前为本地体验账号，接入出片服务后可提交生成。' : '设备开通出片服务后可提交生成。') :
        quoted ? '成片通过校验后扣费，失败会释放预占。' :
        walletBilling ? '当前服务暂未开放付费视频。' : '';
      note.hidden = !note.textContent;
    }
    const makeLogin = control('make-login-prompt');
    if (makeLogin) makeLogin.hidden = serviceConfigured;
    const quickPrice = control('quick-price-pill');
    if (quickPrice) {
      quickPrice.hidden = !quoted;
      if (quoted) quickPrice.textContent = `约 ${yuan(videoFen)}/条`;
      quickPrice.classList.remove('is-action');
    }
    const quickNote = control('quick-ai-note');
    if (quickNote) {
      quickNote.textContent = !serviceConfigured
        ? (previewSim ? '选择模板可用自己的素材在本机试剪。无模板自由创作将播放预置示例。' : '可在本机准备分镜，开通出片服务后即可提交生成。')
        : quoted ? 'AI 自动编排完成，成片通过校验后扣费，失败不扣费' :
          walletBilling ? '当前服务暂未开放付费视频' : '';
      quickNote.hidden = !quickNote.textContent;
    }
    const quickLogin = control('quick-login-prompt');
    if (quickLogin) quickLogin.hidden = serviceConfigured || previewSim;
    const billing = control('make-billing');
    if (billing) billing.hidden = !walletBilling;
    const status = control('account-service-state');
    if (status) {
      status.textContent = serviceConfigured ? '已开通' : profile?.label ? '本地体验' : '待开通';
      status.dataset.state = serviceConfigured ? 'active' : profile?.label ? 'demo' : 'idle';
    }
    const userLabel = control('account-user-label');
    if (userLabel) userLabel.textContent = profile?.nickname || profile?.label || (serviceConfigured ? '试点授权商户' : '未登录账号');
    const userId = control('account-user-id');
    if (userId) userId.textContent = loggedIn ? `ID: SG-${installation.slice(0, 6).toUpperCase()}` : 'ID: 未绑定';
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
    if (authActions) authActions.hidden = serviceConfigured;
    const loginOpen = control('account-login-open');
    if (loginOpen) {
      loginOpen.hidden = serviceConfigured;
      loginOpen.textContent = profile?.label || activationOrigin() ? '开通出片服务' : '登录 / 本地体验';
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
    const text = '可用余额：' + yuan(balanceFen);
    const label = control('account-wallet-balance');
    if (label && label.textContent !== text) label.textContent = text;
    const entryBalance = control('account-entry-balance');
    if (entryBalance) entryBalance.textContent = text + ' ›';
    const home = control('home-wallet-balance');
    const homeText = '余额 ' + yuan(balanceFen);
    if (home.textContent !== homeText) home.textContent = homeText;
    home.hidden = false;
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
    if (control('account-wallet-balance')) control('account-wallet-balance').textContent = '可用余额：暂不可查';
    if (control('account-entry-balance')) control('account-entry-balance').textContent = '可用余额：暂不可查 ›';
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
    input.addEventListener('blur', () => {
      if (!input.value.trim()) setOpen(false);
    });
    clear.onclick = () => {
      input.value = '';
      filter();
      setOpen(false);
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
    const paidSelect = control('paid-duration');
    if (paidSelect) paidSelect.onchange = () => {
      const next = Number(paidSelect.value);
      if (!PAID_VIDEO_SECONDS.includes(next) || state.paidSeconds === next) return;
      state.paidSeconds = next;
      store();
      showService();
    };
    const paidGroup = control('quick-duration-switch');
    if (paidGroup) paidGroup.addEventListener('click', event => {
      const button = event.target.closest('[data-paid-seconds]');
      if (!button) return;
      const next = Number(button.dataset.paidSeconds);
      if (!PAID_VIDEO_SECONDS.includes(next) || state.paidSeconds === next) return;
      state.paidSeconds = next;
      store();
      showService();
    });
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
      control('benefits-refresh').onclick=()=>{void refreshBenefits(accountVisit);};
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
      } catch { /* No live merchant setup, so no payment action is enabled. */ }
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
      let authMode = 'onekey';
      let demoCode = '';
      let activation;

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
        if (modeSwitchBtn) modeSwitchBtn.textContent = mode === 'onekey' ? '手机号本地体验 ›' : '返回本地体验';
        if (serviceSwitch) serviceSwitch.hidden = mode === 'service';
        const origin = activationOrigin();
        const available = Boolean(origin && !previewSim);
        if (serviceSubmit) serviceSubmit.disabled = !available || Boolean(activation);
        if (serviceCode) serviceCode.disabled = !available;
        const destination = control('auth-service-origin');
        if (destination) destination.textContent = previewSim ? '请在服务方提供的 Android 安装包内开通。' :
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
          const kind = link.dataset.authDoc;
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
          setAuthMode(authMode === 'onekey' ? 'sms' : 'onekey');
          if (authMode === 'sms') smsPhoneInput?.focus();
        };
      }

      const openAuth = (mode = activationOrigin() && !previewSim ? 'service' : 'onekey') => {
        if (agreeCheck) agreeCheck.checked = false;
        if (smsCodeInput) smsCodeInput.value = '';
        if (serviceCode) serviceCode.value = '';
        demoCode = '';
        setAuthMode(mode);
        legalRow?.classList.remove('is-attention');
        if (!authDialog.open) authDialog.showModal();
      };
      const loginOpenBtn = control('account-login-open');
      if (loginOpenBtn) loginOpenBtn.onclick = () => openAuth(readAccount()?.label ? 'service' : undefined);
      const makeLoginBtn = control('make-login-prompt');
      if (makeLoginBtn) makeLoginBtn.onclick = () => openAuth('service');
      const quickLoginBtn = control('quick-login-prompt');
      if (quickLoginBtn) quickLoginBtn.onclick = () => openAuth('service');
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
        smsSendBtn.onclick = () => {
          const phone = (smsPhoneInput?.value || '').trim();
          if (!/^1\d{10}$/.test(phone)) return setAuthStatus('请输入正确的 11 位手机号码。', true);
          demoCode = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
          setAuthStatus('本机体验码 ' + demoCode);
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
        smsForm.onsubmit = event => {
          event.preventDefault();
          const phone = (smsPhoneInput?.value || '').trim();
          const code = (smsCodeInput?.value || '').trim();
          if (!/^1\d{10}$/.test(phone)) return setAuthStatus('请输入正确的 11 位手机号码。', true);
          if (!demoCode || code !== demoCode) return setAuthStatus('请查看并输入本页的 6 位体验码。', true);
          if (!requireLegalAgree()) return;
          const masked = phone.slice(0, 3) + '****' + phone.slice(7);
          const prev = readAccount() || {};
          saveAccount({ ...prev, mode: 'sms', label: prev.nickname || masked, loggedInAt: Date.now() });
          if (smsCodeInput) smsCodeInput.value = '';
          showService();
          authDialog.close();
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
      const selectedVip = () => vipCards.find(card => card.getAttribute('aria-pressed') === 'true') || vipCards[0] || null;
      const syncVipPlan = () => {
        const current = selectedVip();
        if (!current) return;
        const planName = current.dataset.vipName || '商家会员';
        const planPrice = current.dataset.vipPrice || '';
        if (vipSubscribeBtn) vipSubscribeBtn.textContent = `查看${planName}开通说明`;
        if (vipNote) vipNote.textContent = `当前方案为${planName}，方案价 ${planPrice}。`;
      };
      vipCards.forEach(card => {
        card.onclick = () => {
          vipCards.forEach(item => item.setAttribute('aria-pressed', String(item === card)));
          syncVipPlan();
        };
      });
      syncVipPlan();
      const showVipInstructions = () => {
        const current = selectedVip();
        if (!current || !vipNote) return;
        vipNote.textContent = `「${current.dataset.vipName}」目前由运营登记开通。请提供「账户权益」中的服务用户编号，开通后刷新查看有效期和积分。`;
      };
      if (vipSubscribeBtn) {
        vipSubscribeBtn.onclick = showVipInstructions;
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
          if (action === 'recharge' && !control('account-recharge').disabled) {
            control('account-recharge').click();
          }
        };
      }
      const termsBtn = control('account-jump-terms');
      if (termsBtn && termsDialog) termsBtn.onclick = () => openTerms();
      const walletTermsBtn = control('wallet-open-terms');
      if (walletTermsBtn && termsDialog) walletTermsBtn.onclick = () => openTerms();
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
  function back() {
    const dialog = document.querySelector('dialog[open]');
    if (dialog) { dialog.close(); return true; }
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
  window.StellarAndroid = {
    request, initializeUI, getVideo, connected,
    get apimartActive() { return Boolean(state.remoteApimart); },
    previewMode: previewSim, back, setKeyboardVisible, onAlipayReturn,
  };
})();

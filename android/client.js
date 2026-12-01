(() => {
  const local = location.origin;
  const native = window.StellarNative;
  const stateKey = 'stellar-android-workspace-v1';
  const endpointKey = 'stellar-android-endpoint-v1';
  const sessionKey = 'stellar-android-auth-v1';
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
  state = { environment: [], products: [], portraits: [], draft: {}, settings: null, ...state };
  const objectUrls = new Map();
  const shots = new Map();
  let capabilityRefresh;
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
  async function keepImage(file, kind, generated = false) {
    if (!file?.size || file.size > 12 * 1024 * 1024) throw new Error('请选择小于 12 MB 的图片。');
    if (kind === 'environment' && state.environment.length >= 6) throw new Error('门店最多保存 6 张图片。');
    const id = uuid();
    await fileRecord(id, file);
    if (kind === 'environment') state.environment.push(id);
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
    if (connected()) {
      capabilityRefresh ??= refreshCapabilities();
      await capabilityRefresh;
    }
    return {
      ...bundled, store: state.store || null, environment: await assets(state.environment),
      products: await Promise.all(state.products.map(async product => ({ ...product, photos: await assets(product.photos) }))),
      avatars: [...bundled.avatars.map(person => ({ ...person, saved: Boolean(state.favorites?.includes(person.id)) })),
        ...(await assets(state.portraits)).map((person, index) => ({ ...person, name: '我的出镜形象 ' + (index + 1),
          description: person.generated ? '我的虚拟形象' : '本机图片', saved: true }))],
      settings: state.settings, draft: state.draft, checkout: null,
      accents: connected() && Array.isArray(state.remoteAccents) ? state.remoteAccents : bundled.accents,
      imageAI: connected() && Boolean(state.remoteImage ?? state.remoteAI),
      scriptAI: connected() && Boolean(state.remoteAI),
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
    const shop = state.store?.name || '这家店';
    const dish = product?.name || '这道主推菜';
    return { lines: [
      model?.id === 'signature-dish' ? '先来看' + dish + '，再去看看' + shop + '。' : '今天带你看看' + shop + '的' + dish + '。',
      state.store?.intro?.slice(0, 64) || '看看门店里的环境。',
      product?.detail || '近一点看看' + dish + '。',
    ] };
  }
  function remoteAddress() { return localStorage.getItem(endpointKey) || ''; }
  function connected() { return Boolean(remoteAddress() && localStorage.getItem(sessionKey)); }
  function saveCapabilities(reply) {
    state.remoteAI = Boolean(reply.scriptAI);
    state.remoteImage = Boolean(reply.imageAI ?? reply.scriptAI);
    state.remoteApimart = reply.apimartVideo === true;
    state.remoteAccents = reply.accents;
    walletAvailable = reply.alipayRecharge?.enabled === true;
    walletBilling = reply.walletBilling || null;
    store();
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
    const result = await fetch(remoteAddress() + '/api' + path, {
      ...options, redirect: 'error', headers: { ...options.headers, Authorization: 'Bearer ' + localStorage.getItem(sessionKey) },
    });
    const content = await result.json();
    if (!result.ok) throw Object.assign(new Error(content.message || '出片服务请求失败。'), { status: result.status });
    if (walletAvailable && (/^\/studio\/images(?:\/|$)/.test(path) || /^\/jobs(?:\/|$)/.test(path) || path === '/android/reels')) void syncWallet();
    return content;
  }
  async function render(input) {
    if (!connected()) throw new Error('此设备尚未开通出片服务，请联系服务方。');
    // Read the server's current provider before sending any of this job's album files.
    saveCapabilities(await remote('/android/capabilities', { signal: AbortSignal.timeout(8000) }));
    const bundled = await dataset;
    const product = state.products.find(item => item.id === input.productId);
    if (!product || !input.avatarId) throw new Error('请补齐素材及出镜形象。');
    const isPreset = bundled.avatars.some(item => item.id === input.avatarId);
    const apimart = state.remoteApimart;
    const videoFen = walletBilling?.videoFen;
    if (walletBilling && !Number.isSafeInteger(videoFen)) throw new Error('15 秒付费视频暂未开放，不会扣款。');
    if (videoFen && !window.confirm(`生成 15 秒视频：${yuan(videoFen)} / 条。成功后扣费，失败不扣费。继续生成？`)) throw new Error('已取消生成。');
    // Step 5 exclusions: images removed for THIS video stay out of the upload;
    // the originals remain in the local material library.
    const excluded = new Set(Array.isArray(state.draft?.excludedAssets) ? state.draft.excludedAssets : []);
    // The presenter is required by every video model: a 出镜 image removed in step 5
    // must not be silently re-attached from the draft — block and ask to re-select.
    if (excluded.has(input.avatarId)) throw new Error('出镜形象已在本条视频移除，请重新选择出镜形象。');
    const environment = state.environment.filter(id => !excluded.has(id));
    const products = product.photos.filter(id => !excluded.has(id));
    if (!environment.length || !products.length) throw new Error('请补齐素材及出镜形象。');
    if (apimart && (environment.length > 1 || products.length > 1)) {
      throw new Error('APIMart 出片每次只使用一张门店图和一张产品图，请先移除多余素材再提交。');
    }
    if (apimart) {
      if (!isPreset) throw new Error('APIMart 出片请先选择内置 AI 出镜形象。');
      if (!window.confirm('将把处理后的门店环境图、产品图和内置 AI 人物参考图提交给 APIMart。参考图会生成公开可访问的链接，通常保留 3 天。请确认素材有使用权，不含私人信息或无授权人像。继续出片？')) {
        throw new Error('已取消云端出片，照片未上传。');
      }
    }
    const form = new FormData();
    const manifest = JSON.stringify({
      shop: state.store?.name || '门店', dish: product.name || '主推菜', detail: product.detail || '',
      storyboard: input.storyboard, aspectRatio: input.aspectRatio, language: input.language, templateId: input.templateId, voice: input.voice, accent: input.accent,
      videoModel: input.videoModel,
      ...(videoFen ? { walletQuoteFen: videoFen } : {}),
      environmentCount: environment.length, productCount: products.length,
      generatedProduct: products.some(id => state.generated?.includes(id)),
      ...(apimart ? { cloudMediaConsent: true } : {}),
      ...(isPreset ? { preset: input.avatarId } : {}),
    });
    form.set('manifest', manifest);
    const ids = [...environment, ...products, ...(!isPreset ? [input.avatarId] : [])];
    for (const id of ids) {
      const image = await fileRecord(id);
      if (!image) throw new Error('素材已失效，请重新添加。');
      const decoded = await bitmap(image);
      const size = Math.min(1, 1400 / Math.max(decoded.naturalWidth, decoded.naturalHeight));
      const sheet = canvas(Math.max(1, Math.round(decoded.naturalWidth * size)), Math.max(1, Math.round(decoded.naturalHeight * size)));
      sheet.getContext('2d').drawImage(decoded, 0, 0, sheet.width, sheet.height);
      form.append('image', await asJpeg(sheet), 'material.jpg');
    }
    const signature = JSON.stringify([remoteAddress(), manifest, ids]);
    if (state.pendingRender?.signature !== signature) {
      state.pendingRender = { signature, key: uuid() };
      store();
    }
    const job = await remote('/android/reels', {
      method: 'POST', body: form, headers: { 'Idempotency-Key': state.pendingRender.key },
    });
    delete state.pendingRender;
    store();
    return job;
  }

  async function request(path, options = {}) {
    const route = new URL(path, local);
    const pathname = route.pathname;
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : {};
    const method = options.method || 'GET';
    if (pathname === '/studio') return savedCatalog();
    if (pathname === '/assets') return keepImage(options.body.get('image'), route.searchParams.get('kind'));
    if (pathname === '/studio/screenshots') return inspect(options.body.get('image'), route.searchParams.get('kind'));
    const shot = /^\/studio\/screenshots\/([^/]+)(\/import)?$/.exec(pathname);
    if (shot) {
      if (shot[2]) return crop(shot[1], body.box);
      if (shots.has(shot[1])) URL.revokeObjectURL(shots.get(shot[1]).imageUrl);
      shots.delete(shot[1]);
      return;
    }
    if (pathname === '/studio/store') { state.store = body; store(); return body; }
    if (pathname.startsWith('/studio/environment/')) {
      state.environment = state.environment.filter(id => id !== pathname.split('/').pop());
      store(); return;
    }
    if (pathname === '/studio/settings') { state.settings = body; store(); return; }
    if (pathname.startsWith('/studio/draft/')) { Object.assign(state.draft, body); store(); return; }
    if (pathname.startsWith('/studio/avatars/')) {
      const id = pathname.split('/').pop();
      state.favorites = [...new Set([...(state.favorites || []).filter(item => item !== id), ...(body.saved ? [id] : [])])];
      store(); return { saved: body.saved };
    }
    if (pathname === '/studio/products') {
      const product = { id: body.id || uuid(), name: body.name, detail: body.detail, photos: body.photos || [] };
      state.products = [product, ...state.products.filter(item => item.id !== product.id)];
      if (body.select) state.draft.productId = product.id;
      store();
      return { ...product, photos: await assets(product.photos) };
    }
    if (pathname === '/studio/images') {
      const { kind, prompt } = body;
      if (!['avatar', 'product'].includes(kind)) throw new Error('请选择素材类型。');
      saveCapabilities(await remote('/android/capabilities', { signal: AbortSignal.timeout(8000) }));
      const imageFen = walletBilling?.imageFen;
      if (imageFen && !window.confirm(`生成图片：${yuan(imageFen)} / 张。成功后扣费，失败不扣费。继续生成？`)) throw new Error('已取消生成。');
      const signature = JSON.stringify([remoteAddress(), kind, prompt, imageFen]);
      state.pendingImages ||= {};
      const entry = state.pendingImages[kind];
      if (imageFen && entry && entry.signature !== signature) throw new Error('上一笔生图未确认，请先按原描述重试确认。');
      const key = imageFen ? entry?.key || uuid() : null;
      if (key) { state.pendingImages[kind] = { signature, key }; store(); }
      let id;
      try {
        ({ id } = await remote(pathname, {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
          body: JSON.stringify({ kind, prompt, ...(key ? { walletQuoteFen: imageFen } : {}) }),
          signal: AbortSignal.timeout(15000),
        }));
      } catch (error) {
        if (key && error.status >= 400 && error.status < 500) { delete state.pendingImages[kind]; store(); }
        throw error;
      }
      if (key) delete state.pendingImages[kind];
      state.imageRequests = { ...state.imageRequests, [id]: { kind } };
      store();
      return { id };
    }
    if (pathname.startsWith('/studio/images/')) {
      const pending = state.imageRequests?.[pathname.split('/').pop()];
      if (!pending) throw new Error('找不到这项生图任务。');
      if (pending.asset) return { state: 'READY', image: await asset(pending.asset) };
      const result = await remote(pathname);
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
    if (pathname === '/android/product-prompt') return remote(pathname, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (pathname === '/draft') {
      const product = state.products.find(item => item.id === body.productId);
      const template = (await dataset).templates.find(item => item.id === body.templateId);
      if (connected()) return remote('/android/storyboard', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, studio: false, productId: '', shop: state.store?.name || '门店', dish: product?.name || '主推菜', detail: product?.detail || '' }),
      });
      const { lines } = localDraft(body, product, template);
      const shots = ['中景，人物在门店环境中开场。', '广角平移，交代门店空间。', '近景推进，呈现产品和摆盘细节。'];
      const names = ['开场', '门店', '产品'];
      const storyboard = ['拍摄意图：' + body.idea.trim(), ...(template?.order || [0, 1, 2]).map(i =>
        `${names[i]}｜${shots[i]} 口播「${lines[i]}」`), '声音：口播清楚，环境声压低。'].join('\n');
      return { storyboard };
    }
    if (pathname === '/jobs' && method === 'POST') return render(body);
    if (pathname === '/jobs' && !connected()) return [];
    if (pathname.startsWith('/jobs')) return remote(pathname);
    throw new Error('当前操作在 Android 版不可用。');
  }
  function getVideo(url, title, share) {
    if (!native) throw new Error('请在 Android App 中保存。');
    native.saveVideo(url, title, Boolean(share));
  }
  let rechargeAmount = 0, rechargeBusy = false, sdkActive = false, merchantOrder = null, canResume = false;
  let accountVisit = 0;
  let walletAvailable = false, walletBilling = null, walletSync = null;
  const termsVersion = 'stellar-recharge-v1';
  const yuan = fen => '¥' + (fen / 100).toFixed(2);
  const paymentStatus = text => { control('account-payment-note').textContent = text; };
  const orderIdValid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(value);
  function showWallet(wallet) {
    const { balanceFen, spentFen, heldFen } = wallet;
    if (!Number.isSafeInteger(balanceFen) || balanceFen < 0) throw new Error('Invalid wallet balance');
    const text = '可用余额：' + yuan(balanceFen);
    const label = control('account-wallet-balance');
    if (label.textContent !== text) label.textContent = text;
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
  function syncWallet() {
    if (!connected() || !walletAvailable || document.hidden) return Promise.resolve(null);
    if (walletSync) return walletSync;
    walletSync = remote('/android/alipay/wallet', { signal: AbortSignal.timeout(5000) })
      .then(wallet => { showWallet(wallet); return wallet; })
      .catch(() => {
        control('account-wallet-balance').textContent = '可用余额：暂不可查';
        control('account-wallet-usage').hidden = true;
        control('home-wallet-balance').hidden = true;
        const make = control('make-balance');
        if (make) make.textContent = '暂不可查';
        const held = control('make-held');
        if (held) held.textContent = '¥0.00';
        return null;
      }).finally(() => { walletSync = null; });
    return walletSync;
  }
  function updateRecharge() {
    const button = control('account-recharge');
    button.disabled = !rechargeAmount || rechargeBusy || sdkActive || Boolean(merchantOrder && !canResume) || !control('account-agree').checked;
    button.textContent = merchantOrder && canResume ? '继续支付' : '充值';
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
    } catch { paymentStatus('暂时无法核实支付结果，请稍后重新打开账户页查询。'); }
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
      let count = 0;
      for (const card of list.children) {
        const searchable = normalize(card.querySelector('.template-info').textContent);
        card.hidden = !keywords.every(keyword => searchable.includes(keyword));
        if (!card.hidden) count += 1;
      }
      clear.disabled = !input.value;
      const text = !keywords.length || !list.children.length ? '' : count ? `找到 ${count} 个模板` : '没有找到模板，试试「咖啡」或「招牌菜」。';
      if (status.textContent !== text) status.textContent = text;
    }
    function setOpen(open) {
      form.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (!open) { input.value = ''; filter(); }
      (open ? input : toggle).focus();
    }
    toggle.onclick = () => setOpen(form.hidden);
    input.addEventListener('input', filter);
    clear.onclick = () => { input.value = ''; filter(); input.focus(); };
    form.onsubmit = event => { event.preventDefault(); input.blur(); };
    form.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); setOpen(false); }
    });
    new MutationObserver(filter).observe(list, { childList: true });
  }
  function initializeUI() {
    document.body.classList.add('android-client');
    initializeTemplateSearch();
    const account = control('android-account');
    const accountButton = control('account-open');
    const amount = control('account-payment-amount');
    const agreement = control('account-agree');
    agreement.onchange = updateRecharge;
    let accountOpener;
    async function openAccount(opener, section) {
      accountOpener = opener;
      const visit = ++accountVisit;
      account.scrollTop = 0;
      rechargeAmount = 0;
      amount.hidden = true;

      agreement.checked = false;
      paymentStatus('支付宝充值暂未开通，不会扣款。');
      updateRecharge();
      account.showModal();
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
        if (quote?.enabled !== true || quote.termsVersion !== termsVersion || !Number.isSafeInteger(quote.amountFen) || quote.amountFen <= 0 || !account.open || visit !== accountVisit) return;
        const wallet = await syncWallet();
        if (!wallet || !account.open || visit !== accountVisit) return;
        rechargeAmount = quote.amountFen;
        amount.textContent = '本次充值：¥' + (rechargeAmount / 100).toFixed(2);
        amount.hidden = false;
        paymentStatus('将使用支付宝支付；勾选下方条款后继续。');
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

    control('account-close').onclick = () => account.close();
    account.addEventListener('close', () => accountOpener?.focus());
    control('account-recharge').onclick = async () => {
      if (control('account-recharge').disabled || !agreement.checked) return;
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
        if (!account.open || visit !== accountVisit || !agreement.checked || !native.payAlipay(merchantOrder, order.orderStr)) {
          paymentStatus('未打开支付宝，已有订单请先核实状态。');
          return;
        }
        sdkActive = true;
        paymentStatus('已请求打开支付宝。请以服务端确认结果为准。');
      } catch { paymentStatus('暂未取得可用订单，请稍后再试。'); }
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
    if (note) note.textContent = '用系统分享菜单发送给支持视频的应用。';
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
  window.StellarAndroid = { request, initializeUI, getVideo, connected, back, setKeyboardVisible, onAlipayReturn };
})();

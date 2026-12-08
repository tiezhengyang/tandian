const $ = id => document.getElementById(id);
const android = window.StellarAndroid;
function mediaPath(value) {
  const url = new URL(value, location.origin);
  return android ? url.href : url.pathname + url.search;
}
const phases = Array.from(document.querySelectorAll('[data-stage]'));
const tabs = Array.from($('steps').querySelectorAll('button'));
const labels = ['网红开场', '门店环境', '产品介绍'];
// Per-step video tutorial sources. Empty = tutorial not uploaded yet; the
// dialog then says so instead of substituting a sample clip.
const tutorials = { 1: '', 2: '', 3: '', 4: '' };
const statusText = {
  QUEUED: '等待生成', VOICE: '生成中', AVATAR: '生成中', RENDER: '生成中',
  REVIEW: '生成中', READY: '可下载', FAILED: '生成失败',
};
let catalog = { store: null, environment: [], products: [], avatars: [], imageAI: false };
let step = 0;
let loaded = false;
let activeJob;
let activePoll;
let playbackVersion = 0;
let timer;
let busy = false;
let avatarId;
let onlySaved = false;
let activeTemplate;
let showFixedEditor;
let useOwnFootage = false;
let screenshot;
let screenshotKind;
let savingScreenshot = false;
const mediaBlobs = [];
const makeProduct = () => ({ id: '', name: '', detail: '', photos: [] });
let product = makeProduct();

function message(text = '', error = true) {
  $('message').hidden = true;
  $('render-error').hidden = true;
  const box = error && !$('make').hidden ? $('render-error') : $('message');
  box.textContent = text;
  box.hidden = !text;
  box.classList.toggle('success', !error);
}

let loginRequest;
async function session() {
  const saved = localStorage.getItem('shop-reel-preview-token');
  if (saved) return saved;
  loginRequest ||= (async () => {
    const response = await fetch('/api/session', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    if (!response.ok) throw new Error('无法创建本地会话。');
    const { token } = await response.json();
    localStorage.setItem('shop-reel-preview-token', token);
    return token;
  })().finally(() => { loginRequest = null; });
  return loginRequest;
}

async function api(path, options = {}) {
  if (android) return android.request(path, options);
  const token = await session();
  const res = await fetch('/api' + path, { ...options, headers: { Authorization: 'Bearer ' + token, ...options.headers } });
  if (res.status === 401) localStorage.removeItem('shop-reel-preview-token');
  if (res.status === 204) return;
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.message), { status:res.status });
  return data;
}

const json = (path, data, method = 'POST', key) => api(path, {
  method, headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(data),
});
const fields = form => Object.fromEntries(new FormData(form));

const webBenefits = $('web-benefits');
if (webBenefits && android) webBenefits.hidden = true;
if (webBenefits && !android) {
  const form = $('benefit-contact'), status = $('benefit-status'), remove = $('remove-benefit-phone');
  let account, saving = false;
  function display(data) {
    account = data;
    status.textContent = '积分 ' + data.points + ' · ' + (data.memberActive ? data.memberLabel + '，有效至 ' +
      new Date(data.memberUntil).toLocaleDateString('zh-CN',{ timeZone:'Asia/Shanghai' }) : '普通用户') +
      ' · 联系电话 ' + (data.contactMasked || '未提供');
    remove.hidden = !data.contactMasked;
    form.hidden = false;
  }
  webBenefits.ontoggle = async () => {
    if (!webBenefits.open || saving) return;
    form.hidden = true;
    status.textContent='正在读取账户…';
    try { display(await api('/account/benefits')); }
    catch(error) { status.textContent=error.message; }
  };
  async function saveContact(removing) {
    if (!account || saving) return;
    const phone=form.elements.phone.value.trim();
    if (!removing && (!/^1[3-9]\d{9}$/.test(phone) || !form.elements.consent.checked)) {
      status.textContent='请填写 11 位手机号并确认同意提供。'; return;
    }
    saving=true;
    for (const node of form.elements) node.disabled=true;
    try {
      const changes=removing ? {remove:true} : {phone,consent:true};
      display(await json('/account/contact',{...changes,contactVersion:account.contactVersion}));
      form.reset();
    } catch(error) {
      if (error.status===409) {
        try { display(await api('/account/benefits')); }
        catch(refreshError) { form.hidden=true; status.textContent=refreshError.message; return; }
        status.textContent+=' · '+error.message;
      } else status.textContent=error.message;
    } finally { saving=false; for (const node of form.elements) node.disabled=false; }
  }
  form.onsubmit=event=>{event.preventDefault(); void saveContact(false);};
  remove.onclick=()=>saveContact(true);
}

function inputs(form, values) {
  for (const [name, value] of Object.entries(values)) {
    if (form.elements.namedItem(name)) form.elements.namedItem(name).value = value;
  }
}

function updateControls() {
  tabs.forEach(tab => { tab.disabled = busy || !loaded; });
  $('back').disabled = busy;
  $('camera').disabled = busy || catalog.environment.length >= 6;
  $('album').disabled = busy || catalog.environment.length >= 6;
  $('draft').disabled = busy || !$('idea').value.trim();
  $('use-original').disabled = busy || !$('idea').value.trim();
  $('upload-portrait').disabled = busy || (!android && !$('portrait-authorized').checked);
  $('accent').disabled = busy || $('language').value !== 'zh';
  $('dianping-store').disabled = busy || !catalog.dianpingImport || catalog.environment.length >= 6;
  $('dianping-dish').disabled = busy || !catalog.dianpingImport || product.photos.length >= 6;
  for (const button of document.querySelectorAll('[data-screenshot]')) {
    const kind = button.dataset.screenshot;
    button.disabled = busy || (kind === 'environment' && catalog.environment.length >= 6) ||
      (kind === 'product' && product.photos.length >= 6);
  }
  $('render').disabled = busy || (android && !android.connected());
  $('generate-product').disabled = busy || !catalog.imageAI || (android && !$('optimized-product').value.trim());
  if (android) {
    $('product-camera').disabled = $('product-album').disabled = busy || product.photos.length >= 6;
    $('optimize-product').disabled = busy || !$('product-prompt').value.trim();
    $('draft-primary').disabled = busy || !loaded;
    if ($('quick-env-album')) {
      $('quick-env-album').disabled = $('quick-env-camera').disabled = busy || catalog.environment.length >= 6;
      $('quick-prod-album').disabled = $('quick-prod-camera').disabled = busy || product.photos.length >= 6;
      $('quick-generate').disabled = busy || !loaded;
      if (!busy) $('quick-generate').textContent = (android.connected() || android.apimartActive) ? '生成 AI 视频'
        : android.previewMode && activeTemplate?.id ? '生成本地试剪'
        : android.previewMode && !android.connected() ? '查看示例视频' : '生成视频';
      $('quick-change-template').disabled = busy || !loaded;
      if ($('quick-rewrite-script')) {
        $('quick-rewrite-script').disabled = busy || !loaded;
        if (!busy) $('quick-rewrite-script').textContent = quickRewriteLabel(Boolean($('quick-copy-input')?.value.trim()));
      }
    }
  }
  $('generate-avatar').disabled = busy || !catalog.imageAI;
}

async function act(work, button) {
  if (busy) return;
  busy = true;
  message();
  const container = button?.closest('section');
  const controls = container ? Array.from(container.querySelectorAll('input,textarea,select,button')).filter(node => !node.disabled) : [];
  controls.forEach(node => { node.disabled = true; });
  const label = button?.textContent;
  if (button) button.textContent = '处理中…';
  updateControls();
  try { await work(); }
  catch (error) { message(error.message); }
  finally {
    controls.forEach(node => { node.disabled = false; });
    if (button) button.textContent = label;
    busy = false;
    updateControls();
  }
}

async function imageBlob(url) {
  const res = await fetch(mediaPath(url));
  if (!res.ok) throw new Error('文件获取失败，请重新打开作品。');
  return res.blob();
}

function setJobLocked(locked) {
  if (!android) return;
  document.documentElement.toggleAttribute('data-job-locking', locked);
  if ($('job-history')) $('job-history').hidden = locked;
  if ($('job-delete')) $('job-delete').hidden = locked;
}

function leaveJob() {
  clearTimeout(timer);
  activeJob = null;
  activePoll = null;
  setJobLocked(false);
  releaseJobMedia();
}

function releaseJobMedia() {
  playbackVersion++;
  const video = $('player');
  video.pause();
  video.onerror = null;
  if (video.hasAttribute('src')) {
    video.removeAttribute('src');
    video.load();
  }
  video.removeAttribute('poster');
  $('poster').removeAttribute('src');
  mediaBlobs.splice(0).forEach(url => URL.revokeObjectURL(url));
}

document.addEventListener('visibilitychange', () => {
  clearTimeout(timer);
  if (!document.hidden) activePoll?.();
});

const liquidControllers = new WeakMap();

function createLiquidPillController(container, {
  activeSelector = 'button[aria-pressed="true"], button[aria-selected="true"]',
  liquidEl = null,
  trailEl = null,
  pillClass = 'liquid-seg-indicator',
  stiffness = 380,
  damping = 25,
  maxStretch = 0.22,
  skewDivisor = 220,
  drag = false,
} = {}) {
  if (!container) return null;
  const existing = liquidControllers.get(container);
  if (existing) return existing;

  const pill = liquidEl || (() => {
    const found = container.querySelector(`:scope > .${pillClass}`);
    if (found) return found;
    const el = document.createElement('span');
    el.className = pillClass;
    el.setAttribute('aria-hidden', 'true');
    container.prepend(el);
    return el;
  })();

  const state = {
    hasPlaced: false,
    x: 0,
    vx: 0,
    w: 0,
    vw: 0,
    trailX: 0,
    trailVx: 0,
    tx: 0,
    tw: 0,
    rafId: 0,
    lastTime: 0,
    dragging: false,
    suppressClick: false,
  };

  const applyFrame = (x, w, trailX, vx) => {
    const speed = Math.abs(vx);
    const flow = Math.min(1, speed / 1200);
    const sx = 1 + flow * maxStretch;
    const sy = 1 - flow * (maxStretch * 0.45);
    const skew = Math.max(-5.5, Math.min(5.5, -vx / skewDivisor));
    const sheen = Math.max(-48, Math.min(48, vx / 18 - 14));
    pill.style.width = `${w.toFixed(2)}px`;
    pill.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scaleX(${sx.toFixed(4)}) scaleY(${sy.toFixed(4)}) skewX(${skew.toFixed(2)}deg)`;
    pill.style.setProperty('--liquid-sheen', `${sheen.toFixed(1)}%`);
    pill.style.setProperty('--liquid-glow', (0.14 + flow * 0.68).toFixed(3));
    if (trailEl) {
      const spanStart = Math.min(x, trailX);
      const bridgeW = w + Math.abs(x - trailX) * 0.72;
      trailEl.style.width = `${bridgeW.toFixed(2)}px`;
      trailEl.style.transform = `translate3d(${spanStart.toFixed(2)}px, 0, 0)`;
      container.style.setProperty('--trail-opacity', Math.min(0.92, speed / 420).toFixed(3));
    }
  };

  const sync = (targetButton = null, animate = true) => {
    if (!pill.isConnected) container.prepend(pill);
    const active = targetButton || container.querySelector(activeSelector);
    if (!active) {
      container.classList.remove('has-liquid');
      state.hasPlaced = false;
      if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = 0; }
      return;
    }
    const tw = active.offsetWidth;
    const tx = active.offsetLeft;
    if (!tw || !container.offsetWidth) {
      container.classList.remove('has-liquid');
      state.hasPlaced = false;
      return;
    }
    container.classList.add('has-liquid');
    state.tx = tx;
    state.tw = tw;

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (!animate || reduced || !state.hasPlaced || typeof requestAnimationFrame !== 'function') {
      if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = 0; }
      state.hasPlaced = true;
      state.x = tx;
      state.w = tw;
      state.trailX = tx;
      state.vx = 0;
      state.vw = 0;
      state.trailVx = 0;
      applyFrame(tx, tw, tx, 0);
      return;
    }

    if (state.rafId) return;
    state.lastTime = performance.now();

    const stepFrame = now => {
      const dt = Math.min(0.032, Math.max(0.004, (now - state.lastTime) / 1000));
      state.lastTime = now;
      const k = state.dragging ? Math.max(520, stiffness * 1.6) : stiffness;
      const c = state.dragging ? 34 : damping;
      state.vx += ((state.tx - state.x) * k - state.vx * c) * dt;
      state.x += state.vx * dt;
      state.vw += ((state.tw - state.w) * k - state.vw * c) * dt;
      state.w += state.vw * dt;

      if (trailEl) {
        state.trailVx += ((state.x - state.trailX) * 175 - state.trailVx * 20) * dt;
        state.trailX += state.trailVx * dt;
      } else {
        state.trailX = state.x;
      }

      applyFrame(state.x, state.w, state.trailX, state.vx);

      const settled = !state.dragging
        && Math.abs(state.tx - state.x) < 0.25
        && Math.abs(state.tw - state.w) < 0.25
        && Math.abs(state.vx) < 1.2
        && (!trailEl || (Math.abs(state.x - state.trailX) < 0.45 && Math.abs(state.trailVx) < 1.5));

      if (settled) {
        state.x = state.tx;
        state.w = state.tw;
        state.trailX = state.tx;
        state.vx = 0;
        state.vw = 0;
        state.trailVx = 0;
        applyFrame(state.tx, state.tw, state.tx, 0);
        state.rafId = 0;
        return;
      }
      state.rafId = requestAnimationFrame(stepFrame);
    };

    state.rafId = requestAnimationFrame(stepFrame);
  };

  if (drag) {
    const buttons = () => [...container.querySelectorAll('button')];
    const findNearestButton = clientX => {
      const list = buttons();
      if (!list.length) return null;
      let best = list[0];
      let bestDist = Infinity;
      list.forEach(btn => {
        const rect = btn.getBoundingClientRect();
        const dist = Math.abs(clientX - (rect.left + rect.width / 2));
        if (dist < bestDist) { bestDist = dist; best = btn; }
      });
      return best;
    };
    let activePointerId = null;
    let startX = 0;
    container.addEventListener('click', event => {
      if (state.suppressClick) { event.preventDefault(); event.stopPropagation(); }
    }, true);
    container.addEventListener('pointerdown', event => {
      if (event.button && event.button !== 0) return;
      if (!event.target.closest('button')) return;
      activePointerId = event.pointerId;
      startX = event.clientX;
      state.dragging = false;
    });
    container.addEventListener('pointermove', event => {
      if (activePointerId !== event.pointerId) return;
      const list = buttons();
      if (!list.length) return;
      if (!state.dragging && Math.abs(event.clientX - startX) < 7) return;
      if (!state.dragging) {
        state.dragging = true;
        container.setPointerCapture?.(event.pointerId);
      }
      const rect = container.getBoundingClientRect();
      const minLeft = list[0].offsetLeft;
      const last = list[list.length - 1];
      const maxLeft = last.offsetLeft;
      const width = state.w || last.offsetWidth;
      const rawLeft = event.clientX - rect.left - width / 2;
      const clampedLeft = Math.max(minLeft - 6, Math.min(maxLeft + 6, rawLeft));
      const hover = findNearestButton(event.clientX);
      if (!state.rafId) sync(hover, true);
      state.tx = clampedLeft;
      state.tw = width;
      list.forEach(btn => btn.classList.toggle('is-liquid-hover', btn === hover));
    });
    const endDrag = event => {
      if (activePointerId !== event.pointerId) return;
      activePointerId = null;
      const wasDragging = state.dragging;
      state.dragging = false;
      buttons().forEach(btn => btn.classList.remove('is-liquid-hover'));
      if (!wasDragging) return;
      const target = findNearestButton(event.clientX);
      if (target && !busy && loaded) {
        target.click();
        state.suppressClick = true;
        setTimeout(() => { state.suppressClick = false; }, 60);
      } else {
        sync(null, true);
      }
    };
    container.addEventListener('pointerup', endDrag);
    container.addEventListener('pointercancel', endDrag);
  }

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (container.offsetWidth > 0) sync(null, false);
    }).observe(container);
  }
  window.addEventListener('resize', () => sync(null, false));

  const apiObj = { sync, state };
  liquidControllers.set(container, apiObj);
  return apiObj;
}

function syncAppNavLiquid(targetButton = null, animate = true) {
  const nav = $('app-nav');
  const liquid = $('app-nav-liquid');
  if (!nav || !liquid) return;
  const ctrl = createLiquidPillController(nav, {
    activeSelector: 'button[aria-pressed="true"]',
    liquidEl: liquid,
    trailEl: $('app-nav-liquid-trail'),
    stiffness: 340,
    damping: 23,
    maxStretch: 0.24,
    skewDivisor: 190,
    drag: true,
  });
  ctrl?.sync(targetButton, animate);
}

function syncSegmentLiquid(container, animate = true) {
  const ctrl = createLiquidPillController(container);
  ctrl?.sync(null, animate);
}

function initAppNavLiquid() {
  syncAppNavLiquid(null, false);
}

function show(where) {
  leaveJob();
  $('back').hidden = where !== 'create' || step === 0;
  $('history').hidden = where !== 'history';
  $('job').hidden = where !== 'job';
  $('checkout').hidden = where !== 'checkout';
  $('templates').hidden = where !== 'templates';
  const accountSection = $('android-account');
  if (accountSection) accountSection.hidden = where !== 'account';
  phases.forEach(node => { node.hidden = where !== 'create' || Number(node.dataset.stage) !== step; });
  $('nav-create').setAttribute('aria-pressed', String(where === 'create'));
  $('nav-templates').setAttribute('aria-pressed', String(where === 'templates'));
  $('nav-history').setAttribute('aria-pressed', String(where === 'history'));
  const accountButton = $('account-open');
  if (accountButton) accountButton.setAttribute('aria-pressed', String(where === 'account'));
  const activeNavBtn = where === 'create'
    ? $('nav-create')
    : where === 'templates'
      ? $('nav-templates')
      : where === 'history'
        ? $('nav-history')
        : where === 'account'
          ? accountButton
          : null;
  if (android) {
    const ctrl = liquidControllers.get($('app-nav'));
    syncAppNavLiquid(activeNavBtn, Boolean(ctrl?.state.hasPlaced));
    const indicator = $('studio-stage');
    indicator.hidden = where !== 'create' || step === 0;
    if (!indicator.hidden) indicator.textContent = '第 ' + step + ' 步 / 共 ' + tabs.length + ' 步';
    if (where === 'templates') updateSummary();
    window.scrollTo(0, 0);
  }
  message();
  updateControls();
}
if (android) window.StellarShowTab = show;

function fixedEditing() {
  return activeTemplate?.fixedRemix && (!android || useOwnFootage);
}

function go(target) {
  if (fixedEditing()) target = 0;
  step = target;
  if (!target) updateSummary();
  document.querySelectorAll('[data-advance]').forEach(button => { button.hidden = !android && !activeTemplate; });
  $('use-original').hidden = Boolean(android) || !activeTemplate;
  if (target === 5) {
    renderMaterials();
    $('render-summary').textContent = [activeTemplate?.name, catalog.store?.name, product.name, $('voice').selectedOptions[0]?.textContent].filter(Boolean).join(' · ');
    const rawLines = android
      ? ($('studio-storyboard').value || '').split(/\r?\n/)
      : (activeTemplate?.order || [0, 1, 2]).map(index => copyLines()[index]);
    $('review-lines').replaceChildren(...rawLines.filter(line => line.trim()).map(line => {
      const p = document.createElement('p');
      const splitIndex = line.indexOf('｜');
      if (splitIndex > 0 && splitIndex < 10) {
        const tag = document.createElement('strong');
        tag.textContent = line.slice(0, splitIndex + 1);
        const body = document.createElement('span');
        body.textContent = line.slice(splitIndex + 1);
        p.append(tag, body);
      } else {
        p.textContent = line;
      }
      return p;
    }));
  }
  show('create');
  window.scrollTo(0, 0);
}

function updateSummary() {
  if (showFixedEditor) {
    const fixed = fixedEditing() ? activeTemplate : null;
    $('overview-title').parentElement.hidden = Boolean(fixed);
    if ($('quick-studio')) $('quick-studio').hidden = Boolean(fixed);
    $('steps').hidden = Boolean(fixed);
    $('fixed-back-to-studio').hidden = !(android && fixed);
    showFixedEditor(fixed).catch(error => message(error.message));
  }
  $('active-template').hidden = !activeTemplate || Boolean(fixedEditing());
  $('active-template').textContent = activeTemplate ? '正在复刻 · ' + activeTemplate.name : '';
  const selected = catalog.avatars.find(avatar => avatar.id === avatarId);
  const summary = [
    [catalog.store?.name, catalog.environment.length ? catalog.environment.length + ' 张图' : ''].filter(Boolean).join(' · ') || '待填写',
    product.id ? (product.name || '未命名产品') + ' · ' + product.photos.length + ' 张图' : '待填写',
    selected?.name || '待选择',
    copyLines().some(line => line.trim()) ? '已有口播稿' : $('idea').value.trim() ? '已保存想法' : '待填写',
  ];
  summary.forEach((value, index) => { tabs[index].querySelector('.step-status').textContent = value; });
  if (!android) return;

  const hasCopy = copyLines().some(line => line.trim());
  const complete = [
    catalog.environment.some(asset => !excludedAssets.has(asset.id)),
    Boolean(product.id) && product.photos.some(asset => !excludedAssets.has(asset.id)),
    Boolean(selected) && !excludedAssets.has(avatarId),
    hasCopy,
  ];
  const firstMissing = complete.indexOf(false);
  const nextStep = firstMissing === -1 ? tabs.length : firstMissing + 1;
  const prepared = complete.filter(Boolean).length;
  const actions = ['添加门店照片', '补充产品素材', '选择出镜形象', '编辑分镜与口播', '核对并生成'];
  tabs.forEach((tab, index) => {
    tab.classList.toggle('step-complete', Boolean(complete[index]));
    if (index + 1 === nextStep) tab.setAttribute('aria-current', 'step');
    else tab.removeAttribute('aria-current');
  });
  tabs.at(-1).querySelector('.step-status').textContent = prepared === complete.length ? '可核对' : '待核对';
  $('draft-title').textContent = product.name ? product.name + '的探店视频' : '探店视频';
  $('draft-format').textContent = $('output-ratio').value === '16:9' ? '16:9 横屏' : '9:16 竖屏';
  $('draft-progress-text').textContent = '已准备 ' + prepared + ' / ' + complete.length + ' 项';
  $('draft-progress').value = prepared;
  $('draft-primary').textContent = actions[nextStep - 1];
  $('draft-primary').dataset.step = nextStep;
  const slotsRoot = $('draft-shot-slots');
  if (slotsRoot) {
    const envShot = catalog.environment.find(asset => !excludedAssets.has(asset.id));
    const prodShot = product.photos.find(asset => !excludedAssets.has(asset.id));
    const hostShot = selected && !excludedAssets.has(avatarId) ? selected : null;
    const slotDefs = {
      0: { title: '出镜', value: hostShot ? hostShot.name : '待选形象', url: hostShot?.url, step: 3 },
      1: { title: '门店', value: envShot ? (catalog.store?.name || '已添门店照') : '待添门店照', url: envShot?.url, step: 1 },
      2: { title: '菜品', value: prodShot ? (product.name || '已添菜品照') : '待添菜品照', url: prodShot?.url, step: 2 },
    };
    const order = Array.isArray(activeTemplate?.order) && activeTemplate.order.length === 3 ? activeTemplate.order : [0, 1, 2];
    slotsRoot.replaceChildren(...order.map((kindIndex, seq) => {
      const def = slotDefs[kindIndex];
      const slot = document.createElement('button');
      slot.type = 'button';
      slot.className = 'shot-slot' + (def.url ? ' is-filled' : '');
      slot.onclick = () => { if (!busy) go(def.step); };
      const thumb = document.createElement('span');
      thumb.className = 'shot-slot-thumb';
      if (def.url) {
        const img = document.createElement('img');
        img.src = mediaPath(def.url);
        img.alt = '';
        thumb.append(img);
      } else {
        const plus = document.createElement('span');
        plus.textContent = '+';
        thumb.append(plus);
      }
      const badge = document.createElement('span');
      badge.className = 'shot-slot-seq';
      badge.textContent = String(seq + 1);
      thumb.append(badge);
      const meta = document.createElement('span');
      meta.className = 'shot-slot-meta';
      const title = document.createElement('strong');
      title.textContent = def.title;
      const val = document.createElement('small');
      val.textContent = def.value;
      meta.append(title, val);
      slot.append(thumb, meta);
      return slot;
    }));
  }
  syncQuickStudio();
}

function saveSettings(template = activeTemplate, voice = $('voice').value) {
  return json('/studio/settings', { templateId: template?.id || '', voice, accent: $('accent').value }, 'PUT');
}

function chooseTemplate(template) {
  return act(async () => {
    const voice = template?.voice || 'natural';
    await saveSettings(template || null, voice);
    activeTemplate = template;
    useOwnFootage = false;
    $('voice').value = voice;
    invalidateApproval();
    go(android || template?.fixedRemix ? 0 : (template ? 1 : 0));
  });
}

function createHeartIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 20.5l-1.35-1.22C5.8 14.9 2.5 11.95 2.5 8.35 2.5 5.45 4.78 3.2 7.65 3.2c1.63 0 3.2.76 4.35 1.98C13.15 3.96 14.72 3.2 16.35 3.2c2.87 0 5.15 2.25 5.15 5.15 0 3.6-3.3 6.55-8.15 10.93L12 20.5z');
  svg.append(path);
  return svg;
}

const LAUNCH_TOP_IDS = ['viral-food-15s', 'alley-wok-18s', 'cheese-pull-20s', 'night-market-25s'];

function renderTemplates() {
  const templates = [...catalog.templates].sort((a, b) => {
    const ra = LAUNCH_TOP_IDS.indexOf(a.id);
    const rb = LAUNCH_TOP_IDS.indexOf(b.id);
    return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb) ||
      Number(Boolean(b.fixedRemix?.exampleMedia)) - Number(Boolean(a.fixedRemix?.exampleMedia));
  });
  const dialog = $('template-dialog');
  const video = $('template-preview');
  const status = $('template-preview-status');
  const stage = $('template-stage');
  const playToggle = $('template-play-toggle');
  const miniPlayBtn = $('template-mini-play');
  const fullscreenBtn = $('template-fullscreen-btn');
  const landscapeFsBtn = $('template-landscape-fs-btn');
  const rotateBtn = $('template-rotate-btn');
  const rotateLabel = $('template-rotate-label');
  const muteBtn = $('template-mute-btn');
  const muteLabel = $('template-mute-label');
  const seekBar = $('template-seek');
  const timeReadout = $('template-time');
  const badgesWrap = $('template-preview-badges');
  let seeking = false;

  function formatPlayerTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
    const whole = Math.floor(seconds);
    return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
  }

  function syncPlayerChrome() {
    if (stage) stage.classList.toggle('is-paused', Boolean(video.paused));
    if (miniPlayBtn) {
      miniPlayBtn.classList.toggle('is-paused', Boolean(video.paused));
      miniPlayBtn.setAttribute('aria-label', video.paused ? '继续播放样片' : '暂停样片');
    }
    if (muteBtn) {
      muteBtn.setAttribute('aria-pressed', String(Boolean(video.muted)));
      muteBtn.setAttribute('aria-label', video.muted ? '开启声音' : '关闭声音');
    }
    if (muteLabel) muteLabel.textContent = video.muted ? '静音' : '有声';
    const isFullscreen = dialog.classList.contains('is-fullscreen');
    const isRotated = dialog.classList.contains('is-rotated');
    if (fullscreenBtn) {
      fullscreenBtn.setAttribute('aria-pressed', String(isFullscreen));
      fullscreenBtn.setAttribute('aria-label', isFullscreen ? '退出全屏' : '全屏播放');
    }
    if (rotateBtn) {
      rotateBtn.setAttribute('aria-pressed', String(isRotated));
      rotateBtn.setAttribute('aria-label', isRotated ? '切回竖屏全屏' : '切换横屏全屏');
    }
    if (rotateLabel) rotateLabel.textContent = isRotated ? '竖屏' : '横屏';
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const current = Number.isFinite(video.currentTime) ? Math.min(video.currentTime, duration || video.currentTime) : 0;
    if (timeReadout) timeReadout.textContent = `${formatPlayerTime(current)} / ${formatPlayerTime(duration)}`;
    if (seekBar && !seeking) {
      const ratio = duration > 0 ? Math.max(0, Math.min(1, current / duration)) : 0;
      seekBar.value = String(Math.round(ratio * 1000));
      seekBar.style.setProperty('--seek-pct', `${(ratio * 100).toFixed(2)}%`);
    }
  }

  if (stage && !stage.dataset.boundPlayer) {
    stage.dataset.boundPlayer = '1';
    const togglePlay = () => {
      if (!dialog.open) return;
      if (video.paused) {
        video.play().catch(() => {});
      } else {
        video.pause();
      }
      syncPlayerChrome();
    };
    stage.addEventListener('click', () => togglePlay());
    if (playToggle) {
      playToggle.onclick = event => {
        event.stopPropagation();
        togglePlay();
      };
    }
    if (miniPlayBtn) {
      miniPlayBtn.onclick = event => {
        event.stopPropagation();
        togglePlay();
      };
    }
    if (muteBtn) {
      muteBtn.onclick = event => {
        event.stopPropagation();
        video.muted = !video.muted;
        if (!video.muted && video.paused) video.play().catch(() => {});
        syncPlayerChrome();
      };
    }
    const enterOrToggleFullscreen = forceEnter => {
      const next = typeof forceEnter === 'boolean' ? forceEnter : !dialog.classList.contains('is-fullscreen');
      dialog.classList.toggle('is-fullscreen', next);
      if (next) {
        const isLandscapeClip = dialog.classList.contains('has-landscape-video');
        const isPortraitScreen = window.innerHeight >= window.innerWidth;
        dialog.classList.toggle('is-rotated', isLandscapeClip && isPortraitScreen);
      } else {
        dialog.classList.remove('is-rotated');
      }
      syncPlayerChrome();
    };
    if (fullscreenBtn) {
      fullscreenBtn.onclick = event => {
        event.stopPropagation();
        enterOrToggleFullscreen();
      };
    }
    if (landscapeFsBtn) {
      landscapeFsBtn.onclick = event => {
        event.stopPropagation();
        enterOrToggleFullscreen(true);
      };
    }
    if (rotateBtn) {
      rotateBtn.onclick = event => {
        event.stopPropagation();
        if (!dialog.classList.contains('is-fullscreen')) {
          dialog.classList.add('is-fullscreen');
        }
        dialog.classList.toggle('is-rotated');
        syncPlayerChrome();
      };
    }
    if (seekBar) {
      seekBar.addEventListener('pointerdown', () => { seeking = true; });
      seekBar.addEventListener('input', event => {
        seeking = true;
        const ratio = Math.max(0, Math.min(1, Number(event.target.value) / 1000));
        seekBar.style.setProperty('--seek-pct', `${(ratio * 100).toFixed(2)}%`);
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        if (duration > 0 && timeReadout) {
          timeReadout.textContent = `${formatPlayerTime(ratio * duration)} / ${formatPlayerTime(duration)}`;
        }
      });
      const finishSeek = event => {
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        if (duration > 0) {
          const ratio = Math.max(0, Math.min(1, Number(event.target.value) / 1000));
          video.currentTime = ratio * duration;
        }
        seeking = false;
        syncPlayerChrome();
      };
      seekBar.addEventListener('change', finishSeek);
      seekBar.addEventListener('pointerup', () => { seeking = false; });
      seekBar.addEventListener('pointercancel', () => { seeking = false; });
    }
    video.addEventListener('loadedmetadata', () => {
      const isLandscape = Boolean(video.videoWidth && video.videoHeight && video.videoWidth > video.videoHeight);
      if (stage) {
        stage.classList.toggle('is-landscape', isLandscape);
      }
      dialog.classList.toggle('has-landscape-video', isLandscape);
      if (badgesWrap) {
        let ratioBadge = badgesWrap.querySelector('.tpl-ratio-badge');
        if (isLandscape) {
          if (!ratioBadge) {
            ratioBadge = document.createElement('span');
            ratioBadge.className = 'tpl-badge tpl-ratio-badge';
            ratioBadge.textContent = '16:9 横屏';
            badgesWrap.append(ratioBadge);
          }
        } else if (ratioBadge) {
          ratioBadge.remove();
        }
      }
      syncPlayerChrome();
    });
    video.addEventListener('timeupdate', syncPlayerChrome);
    video.addEventListener('play', syncPlayerChrome);
    video.addEventListener('pause', syncPlayerChrome);
    video.addEventListener('volumechange', syncPlayerChrome);
  }
  function previewStatus(text) {
    status.textContent = text;
    status.hidden = !text;
  }
  let previewBlob;
  let previewRequest = 0;
  const catRoot = $('template-categories');
  const favFilterBtn = $('template-fav-filter');
  function applyTemplateFilter() {
    const activeCat = catRoot?.dataset.active || '';
    const favOnly = favFilterBtn?.getAttribute('aria-pressed') === 'true';
    const list = $('template-list');
    list.classList.toggle('is-filtered', Boolean(activeCat || favOnly));
    if (android) {
      document.dispatchEvent(new CustomEvent('stellar:filter-templates'));
    } else {
      for (const card of list.children) {
        const catMatch = !activeCat || card.dataset.category === activeCat;
        const favMatch = !favOnly || card.dataset.saved === 'true';
        card.hidden = !(catMatch && favMatch);
      }
    }
  }
  function updateFavFilterLabel() {
    if (!favFilterBtn) return;
    const savedCount = catalog.templates.filter(item => item.saved).length;
    const labelSpan = favFilterBtn.querySelector('span');
    if (labelSpan) labelSpan.textContent = savedCount ? `收藏 ${savedCount}` : '收藏';
    if (refreshAssetSheets) refreshAssetSheets();
  }
  if (favFilterBtn) {
    favFilterBtn.onclick = () => {
      const next = favFilterBtn.getAttribute('aria-pressed') !== 'true';
      favFilterBtn.setAttribute('aria-pressed', String(next));
      applyTemplateFilter();
    };
  }
  if (catRoot) {
    const categories = [...new Set(templates.map(item => item.category).filter(Boolean))];
    const tabsList = [{ label: '全部', value: '' }, ...categories.map(value => ({ label: value, value }))];
    catRoot.dataset.active = catRoot.dataset.active || '';
    catRoot.replaceChildren(...tabsList.map(({ label, value }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'template-cat-tab';
      btn.setAttribute('role', 'tab');
      btn.dataset.category = value;
      btn.setAttribute('aria-selected', String((catRoot.dataset.active || '') === value));
      btn.textContent = label;
      btn.onclick = () => {
        catRoot.dataset.active = value;
        catRoot.querySelectorAll('.template-cat-tab').forEach(child => {
          child.setAttribute('aria-selected', String(child.dataset.category === value));
        });
        applyTemplateFilter();
      };
      return btn;
    }));
  }
  async function toggleTemplateFavorite(template, card, favBtn) {
    if (busy) return;
    const result = await json('/studio/templates/' + template.id, { saved: !template.saved }, 'PUT');
    template.saved = result.saved;
    card.dataset.saved = String(Boolean(template.saved));
    favBtn.setAttribute('aria-pressed', String(Boolean(template.saved)));
    favBtn.setAttribute('aria-label', template.saved ? `取消收藏 ${template.name}` : `收藏 ${template.name}`);
    updateFavFilterLabel();
    applyTemplateFilter();
  }
  updateFavFilterLabel();
  $('template-list').replaceChildren(...templates.map(template => {
    const card = document.createElement('article');
    card.className = 'template-card';
    card.dataset.category = template.category || '';
    card.dataset.saved = String(Boolean(template.saved));
    const cover = document.createElement('img');
    cover.className = 'template-cover';
    cover.src = mediaPath(template.cover);
    cover.alt = '';
    cover.loading = 'lazy';
    const info = document.createElement('div');
    info.className = 'template-info';
    const title = document.createElement('h2');
    title.textContent = template.name;
    const detail = document.createElement('p');
    const plan = android && (template.presenterRemix || template.aiRemix);
    const rhythm = plan ? plan.duration + ' 秒 · ' + plan.aspectRatio : template.rhythm;
    detail.textContent = template.category + ' · ' + rhythm;
    const flow = document.createElement('div');
    flow.className = 'template-beats';
    const beats = String(template.flow || '').split(/\s*→\s*/).filter(Boolean);
    if (beats.length > 1) {
      beats.forEach((label, index) => {
        if (index > 0) {
          const arrow = document.createElement('span');
          arrow.className = 'template-beat-arrow';
          arrow.setAttribute('aria-hidden', 'true');
          arrow.textContent = '›';
          flow.append(arrow);
        }
        const beat = document.createElement('span');
        beat.className = 'template-beat';
        const num = document.createElement('i');
        num.textContent = String(index + 1);
        beat.append(num, label);
        flow.append(beat);
      });
    } else {
      flow.textContent = template.flow;
    }
    const actions = document.createElement('div');
    actions.className = 'action-row';
    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = 'template-fav-btn';
    favBtn.setAttribute('aria-pressed', String(Boolean(template.saved)));
    favBtn.setAttribute('aria-label', template.saved ? `取消收藏 ${template.name}` : `收藏 ${template.name}`);
    favBtn.append(createHeartIcon());
    favBtn.onclick = event => {
      event.stopPropagation();
      toggleTemplateFavorite(template, card, favBtn).catch(error => message(error.message));
    };
    const play = document.createElement('button');
    play.type = 'button';
    play.className = android ? 'template-play' : 'secondary';
    if (android) {
      const caption = document.createElement('span');
      caption.className = 'template-play-label';
      caption.textContent = '看样片';
      play.append(cover, caption);
    }
    else play.textContent = '看样片';
    play.setAttribute('aria-label', '播放 · ' + template.name);
    play.onclick = async () => {
      if (dialog.open) return;
      $('template-preview-title').textContent = template.name;
      if (badgesWrap) {
        const pills = [template.category, rhythm].filter(Boolean);
        badgesWrap.replaceChildren(...pills.map(text => {
          const span = document.createElement('span');
          span.className = 'tpl-badge';
          span.textContent = text;
          return span;
        }));
      }
      if ($('template-preview-meta')) {
        $('template-preview-meta').textContent = badgesWrap
          ? (template.flow || [template.category, rhythm].filter(Boolean).join(' · '))
          : [template.category, rhythm, template.flow].filter(Boolean).join(' · ');
        if (window.renderRemixCredit && template.attribution) {
          const credit = document.createElement('span');
          credit.className = 'remix-credit';
          window.renderRemixCredit(credit, template.attribution);
          $('template-preview-meta').append(credit);
        }
      }
      const source = (video.canPlayType('video/mp4; codecs="avc1.42E01E"') ? template.preview : template.previewWebm) || template.preview;
      video.poster = cover.src;
      video.muted = template.fixedRemix?.audioSource !== 'process';
      dialog.classList.remove('is-fullscreen', 'is-rotated', 'has-landscape-video');
      if (stage) stage.classList.remove('is-landscape', 'is-paused');
      syncPlayerChrome();
      previewStatus('正在加载样片…');
      video.onplaying = () => previewStatus('');
      video.onerror = () => previewStatus('暂时无法播放视频。');
      $('use-preview').onclick = () => { dialog.close(); chooseTemplate(template); };
      dialog.showModal();
      const request = ++previewRequest;
      try {
        if (android) {
          const blob = await imageBlob(source);
          if (request !== previewRequest || !dialog.open) return;
          previewBlob = URL.createObjectURL(blob);
        }
        video.src = android ? previewBlob : mediaPath(source);
        await video.play();
      } catch (error) {
        if (request !== previewRequest || !dialog.open) return;
        previewStatus(error.name === 'NotAllowedError' ? '点播放器中的播放图标继续。' : '暂时无法播放视频。');
      }
    };
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'primary';
    use.textContent = android ? '使用模板' : '复刻';
    use.setAttribute('aria-label', use.textContent + ' · ' + template.name);
    use.onclick = () => chooseTemplate(template);
    if (android) {
      info.append(title, detail, flow, use);
      card.append(play, favBtn, info);
    } else {
      actions.append(play, use);
      info.append(title, detail, flow, actions);
      card.append(cover, favBtn, info);
    }
    return card;
  }));
  $('close-template').onclick = () => {
    if (dialog.classList.contains('is-fullscreen')) {
      dialog.classList.remove('is-fullscreen', 'is-rotated');
      syncPlayerChrome();
      return;
    }
    dialog.close();
  };
  dialog.onclose = () => {
    previewRequest += 1;
    video.onplaying = video.onerror = null;
    video.pause();
    video.muted = true;
    video.removeAttribute('src');
    video.load();
    dialog.classList.remove('is-fullscreen', 'is-rotated', 'has-landscape-video');
    if (stage) stage.classList.remove('is-landscape', 'is-paused');
    if (seekBar) {
      seekBar.value = '0';
      seekBar.style.setProperty('--seek-pct', '0%');
    }
    if (timeReadout) timeReadout.textContent = '00:00 / 00:00';
    syncPlayerChrome();
    previewStatus('');
    if (previewBlob) {
      URL.revokeObjectURL(previewBlob);
      previewBlob = null;
    }
  };
}

const STEP_GUIDE_CARDS = {
  1: {
    title: '门店环境拍摄指引',
    tips: ['门头全景 1 张：尽量正面居中拍全招牌与入口灯箱，保留地面引导视角。', '店内氛围 1–2 张：拍出堂食灯光、明档烟火气或临窗自然光，避免杂乱反光与路人正脸遮挡。'],
  },
  2: {
    title: '主推菜品 / 产品拍摄指引',
    tips: ['特写 1–2 张：贴近菜品 45° 斜拍，突出色泽、拉丝、气泡或蒸汽细节。', '若暂时缺少合适实拍图，可点「AI 生成产品图」输入菜品描述一键生成高清示意图。'],
  },
  3: {
    title: '出镜形象与配音指引',
    tips: ['推荐选用内置 AI 达人，或在「我的网红库」用描述词生成专属品牌形象。', '可在下方直接试听不同音色与方言口音效果；若上传真人照片，请确保已获本人肖像授权。'],
  },
  4: {
    title: '口播文案编写指引',
    tips: ['前 3 秒钩子：点明地理位置或反差卖点（如「藏在巷子里的现炒黄牛肉」）。', '15–25 秒成片建议控制在 40–75 字口播，留给画面切换和音效足够的节奏空间。'],
  },
};

function initTutorials() {
  const dialog = $('tutorial-dialog');
  const video = $('tutorial-video');
  const guideCard = $('tutorial-guide-card');
  const status = $('tutorial-status');
  const stepTabs = Array.from(document.querySelectorAll('#tutorial-step-tabs [data-tutorial-tab]'));
  let tutorialRequest = 0;
  let tutorialBlobUrl = '';
  const releaseTutorialUrl = () => {
    if (tutorialBlobUrl) { URL.revokeObjectURL(tutorialBlobUrl); tutorialBlobUrl = ''; }
  };
  const showStep = stepNum => {
    const key = String(stepNum || '1');
    for (const tab of stepTabs) {
      tab.setAttribute('aria-selected', String(tab.dataset.tutorialTab === key));
    }
    const source = tutorials[key] || '';
    const guide = STEP_GUIDE_CARDS[key] || STEP_GUIDE_CARDS[1];
    $('tutorial-title').textContent = source ? `视频教程 · 第 ${key} 步` : guide.title;
    status.textContent = '';
    status.hidden = true;
    video.onplaying = video.onerror = null;
    if (!source) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.hidden = true;
      releaseTutorialUrl();
      if (guideCard) {
        guideCard.replaceChildren(...guide.tips.map(text => {
          const p = document.createElement('p');
          p.textContent = text;
          return p;
        }));
        guideCard.hidden = false;
      } else {
        status.textContent = guide.tips.join('\n');
        status.hidden = false;
      }
      if (!dialog.open) dialog.showModal();
      return;
    }
    video.hidden = false;
    if (guideCard) guideCard.hidden = true;
    const request = ++tutorialRequest;
    if (!dialog.open) dialog.showModal();
    (async () => {
      try {
        let src = source;
        if (android) {
          releaseTutorialUrl();
          src = URL.createObjectURL(await imageBlob(source));
          tutorialBlobUrl = src;
        }
        if (request !== tutorialRequest || !dialog.open) {
          releaseTutorialUrl();
          return;
        }
        video.src = src;
        await video.play();
      } catch {
        releaseTutorialUrl();
        if (request !== tutorialRequest || !dialog.open) return;
        status.textContent = '暂时无法播放视频。';
        status.hidden = false;
      }
    })();
  };
  for (const tab of stepTabs) {
    tab.onclick = () => showStep(tab.dataset.tutorialTab);
  }
  for (const button of document.querySelectorAll('.tutorial-button')) {
    button.onclick = () => showStep(button.dataset.tutorial);
  }
  $('close-tutorial').onclick = () => dialog.close();
  dialog.onclose = () => {
    tutorialRequest += 1;
    video.onplaying = video.onerror = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    releaseTutorialUrl();
    video.hidden = false;
    if (guideCard) guideCard.hidden = true;
    status.hidden = true;
  };
}
initTutorials();

// Step 5 素材: images removed with × are excluded from THIS video only; the
// originals stay in the account material library. The exclusion list is part
// of the draft so it survives leaving and re-entering the step.
let excludedAssets = new Set();
let pendingDraftAssets = Promise.resolve();
function currentExcludedAssets() {
  return materialList().filter(item => excludedAssets.has(item.id)).map(item => item.id);
}
function draftAssets() {
  const ids = android ? [...excludedAssets] : currentExcludedAssets();
  pendingDraftAssets = pendingDraftAssets.then(() => json('/studio/draft/assets', { excludedAssets: ids }, 'PUT'))
    .catch(error => message(error.message));
  return pendingDraftAssets;
}
function materialList() {
  const items = [];
  for (const photo of catalog.environment) items.push({ id: photo.id, url: photo.url, label: '门店', generated: photo.generated });
  for (const photo of product.photos) items.push({ id: photo.id, url: photo.url, label: '产品', generated: photo.generated });
  const avatar = catalog.avatars.find(person => person.id === avatarId);
  if (avatar) items.push({ id: avatar.id, url: avatar.url, label: '出镜', generated: avatar.generated });
  return items;
}
function renderMaterials() {
  const grid = $('material-grid');
  const items = materialList();
  grid.replaceChildren();
  $('material-empty').hidden = items.length > 0;
  const environmentLeft = items.filter(item => item.label === '门店' && !excludedAssets.has(item.id)).length;
  const productLeft = items.filter(item => item.label === '产品' && !excludedAssets.has(item.id)).length;
  for (const item of items) {
    const removed = excludedAssets.has(item.id);
    const shot = document.createElement('div');
    shot.className = 'material' + (removed ? ' material-removed' : '');
    const image = document.createElement('img');
    image.src = mediaPath(item.url);
    image.alt = item.label + '素材' + (item.generated ? '（AI 生成）' : '');
    image.loading = 'lazy';
    const tag = document.createElement('span');
    tag.className = 'material-tag';
    tag.textContent = item.label + (item.generated ? ' · AI' : '');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.textContent = '×';
    remove.setAttribute('aria-label', (removed ? '恢复' : '从本条视频移除') + item.label + '素材');
    remove.onclick = () => {
      if (busy) return;
      if (!removed && item.label === '门店' && environmentLeft <= 1) return message('本条视频至少保留一张门店图。');
      if (!removed && item.label === '产品' && productLeft <= 1) return message('本条视频至少保留一张产品图。');
      if (removed) excludedAssets.delete(item.id);
      else excludedAssets.add(item.id);
      invalidateApproval();
      renderMaterials();
      void draftAssets();
    };
    shot.append(image, tag, remove);
    grid.append(shot);
  }
}

function updateAccents(selected = $('accent').value) {
  const mandarin = $('language').value === 'zh';
  $('accent').replaceChildren(...catalog.accents.map(accent => {
    const option = new Option(accent.name + (accent.available ? '' : ' · 未接通'), accent.id);
    option.disabled = !accent.available;
    return option;
  }));
  $('accent').value = mandarin && catalog.accents.some(item => item.id === selected && item.available) ? selected : 'standard';
  $('accent').disabled = !mandarin;
  $('accent-note').hidden = !mandarin || catalog.accents.some(item => item.id !== 'standard' && item.available);
  if ($('quick-accent')) {
    $('quick-accent').replaceChildren(...Array.from($('accent').options).map(opt => {
      const copy = new Option(opt.textContent, opt.value);
      copy.disabled = opt.disabled;
      return copy;
    }));
    $('quick-accent').value = $('accent').value;
    $('quick-accent').disabled = $('accent').disabled;
  }
}

let activePreviewAudio = null;
let activePreviewUrl = '';
function stopVoicePreview() {
  if (activePreviewAudio) { activePreviewAudio.pause(); activePreviewAudio = null; }
  if (activePreviewUrl) { URL.revokeObjectURL(activePreviewUrl); activePreviewUrl = ''; }
}
async function playVoicePreview(button) {
  const original = button?.textContent || '试听';
  const language = $('language')?.value || 'zh';
  const voice = $('voice')?.value || 'natural';
  const accent = $('accent')?.value || 'standard';
  stopVoicePreview();
  if (button) { button.disabled = true; button.textContent = '合成中…'; }
  try {
    let result;
    if (android?.voicePreview) {
      result = await android.voicePreview({ language, voice, accent });
    } else {
      const previewToken = await session();
      const response = await fetch('/api/studio/voice-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(previewToken ? { Authorization: 'Bearer ' + previewToken } : {}) },
        body: JSON.stringify({ language, voice, accent }),
      });
      if (response.ok && response.headers.get('content-type')?.includes('audio/')) {
        result = { blob: await response.blob() };
      } else {
        const data = await response.json().catch(() => ({}));
        result = { sampleText: data.sampleText || '欢迎来到本店，今天主推这道招牌美食！' };
      }
    }
    if (result?.blob) {
      const url = URL.createObjectURL(result.blob);
      const audio = new Audio(url);
      activePreviewAudio = audio;
      activePreviewUrl = url;
      audio.onended = audio.onerror = () => {
        if (activePreviewUrl === url) { URL.revokeObjectURL(url); activePreviewUrl = ''; }
        if (activePreviewAudio === audio) activePreviewAudio = null;
      };
      await audio.play();
    } else if (window.speechSynthesis && result?.sampleText) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(result.sampleText);
      utter.lang = language === 'en' ? 'en-US' : language === 'es' ? 'es-ES' : 'zh-CN';
      utter.rate = voice === 'crisp' ? 1.15 : voice === 'soft' ? 0.92 : 1;
      window.speechSynthesis.speak(utter);
      message('当前使用系统语音试听示例音色。', false);
    } else {
      message('当前环境不支持音色试听，成片生成时会自动配音。');
    }
  } catch (error) {
    message(error?.message || '音色试听失败。');
  } finally {
    if (button) { button.disabled = false; button.textContent = original; }
  }
}

function createShotThumb(kind, photos, photo, index) {
  const shot = document.createElement('div');
  shot.className = 'shot';
  const image = document.createElement('img');
  image.src = mediaPath(photo.url);
  image.alt = (kind === 'environment' ? '门店图 ' : '产品图 ') + (index + 1);
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'remove';
  remove.textContent = '×';
  remove.setAttribute('aria-label', '移除' + image.alt);
  remove.onclick = () => act(async () => {
    if (kind === 'environment') await api('/studio/environment/' + photo.id, { method: 'DELETE' });
    photos.splice(index, 1);
    invalidateApproval();
    photoStrip(kind, photos);
    updateSummary();
  }, remove);
  shot.append(image, remove);
  if (photo.generated) {
    const tag = document.createElement('span');
    tag.textContent = 'AI 示意';
    shot.append(tag);
  }
  return shot;
}

function photoStrip(kind, photos) {
  const list = $(kind + '-film');
  list.replaceChildren(...photos.map((photo, index) => createShotThumb(kind, photos, photo, index)));
  if (kind === 'environment') $('environment-count').textContent = photos.length + ' / 6';
  if (!android && kind === 'product' && photos.length < 6) {
    const add = document.createElement('button');
    add.className = 'add';
    add.type = 'button';
    add.textContent = '＋ 从相册添加产品图';
    add.onclick = () => { if (!busy) $(kind + '-files').click(); };
    list.append(add);
  }
  if (android) {
    const quickStrip = $(kind === 'environment' ? 'quick-env-strip' : 'quick-prod-strip');
    if (quickStrip) quickStrip.replaceChildren(...photos.map((photo, index) => createShotThumb(kind, photos, photo, index)));
    syncQuickStudio();
    if (kind === 'environment' && refreshAssetSheets) refreshAssetSheets();
  }
}

function renderProducts() {
  const list = $('product-list');
  list.replaceChildren();
  if (!catalog.products.length) list.textContent = '还没有保存的产品。';
  for (const row of catalog.products) {
    const button = document.createElement('button');
    button.className = 'work-row';
    const label = document.createElement('span');
    label.textContent = row.name || '未命名产品';
    const count = document.createElement('span');
    count.textContent = row.id === product.id ? '当前产品' : row.photos.length + ' 张图 ›';
    if (row.id === product.id) count.className = 'ready';
    button.append(label, count);
    button.onclick = () => { if (!busy) selectProduct(row); };
    list.append(button);
  }
  if (refreshAssetSheets) refreshAssetSheets();
}

function selectProduct(row) {
  product = row ? { ...row, photos: row.photos.slice() } : makeProduct();
  inputs($('product-form'), product);
  $('product-prompt').value = '';
  if (android) resetProductPrompt();
  photoStrip('product', product.photos);
  renderProducts();
  invalidateApproval();
  updateControls();
}

function renderAvatars() {
  const list = $('host-list');
  list.replaceChildren();
  const filters = Array.from($('host-filters').querySelectorAll('select'));
  const visible = catalog.avatars.filter(avatar => onlySaved ? avatar.saved :
    filters.every(filter => !filter.value || avatar[filter.dataset.filter] === filter.value));
  $('host-library-title').textContent = onlySaved ? '我的网红库' : '全部出镜形象';
  $('host-library').textContent = onlySaved ? '看全部' : '我的网红库';
  $('host-filters').hidden = onlySaved;
  if (!visible.length) list.textContent = '这里暂无形象。';
  const selected = catalog.avatars.find(avatar => avatar.id === avatarId);
  $('save-avatar').disabled = !selected || !selected.id.startsWith('host-');
  $('save-avatar').textContent = selected?.saved ? '取消收藏所选形象' : '加入我的网红库';
  for (const avatar of visible) {
    const button = document.createElement('button');
    button.className = 'host';
    button.type = 'button';
    button.setAttribute('aria-pressed', String(avatar.id === avatarId));
    const image = document.createElement('img');
    image.src = mediaPath(avatar.url);
    image.alt = '';
    const name = document.createElement('strong');
    name.textContent = avatar.name + (avatar.saved ? ' ★' : '');
    const detail = document.createElement('small');
    detail.textContent = [avatar.description, avatar.style].filter(Boolean).join(' / ');
    const info = document.createElement('span');
    info.className = 'host-info';
    info.append(name, detail);
    button.append(image, info);
    button.onclick = () => {
      if (busy) return;
      avatarId = avatar.id === avatarId ? '' : avatar.id;
      // Re-selecting a presenter removed in step 5 restores it for this video.
      if (avatarId && excludedAssets.has(avatar.id)) { excludedAssets.delete(avatar.id); void draftAssets(); }
      invalidateApproval();
      renderAvatars();
      updateControls();
    };
    list.append(button);
  }
  if (android) syncQuickStudio();
  if (refreshAssetSheets) refreshAssetSheets();
}

function invalidateApproval() {
  $('approved').checked = false;
  $('checkout-ready').hidden = true;
}

$('store-form').onsubmit = event => {
  event.preventDefault();
  const value = fields(event.target);
  const target = event.submitter?.hasAttribute('data-advance') ? 2 : 0;
  act(async () => {
    catalog.store = await json('/studio/store', value, 'PUT');
    go(target);
  }, event.submitter);
};

for (const [source, kind] of [['environment', 'environment'], ['camera', 'environment'], ['product', 'product'], ...(android ? [['product-camera', 'product']] : [])]) {
  $(source + '-files').onchange = event => {
    const photos = kind === 'environment' ? catalog.environment : product.photos;
    const chosen = Array.from(event.target.files).slice(0, 6 - photos.length);
    event.target.value = '';
    if (!chosen.length) return;
    act(async () => {
      invalidateApproval();
      for (const file of chosen) {
        const data = new FormData();
        data.append('image', file);
        photos.push(await api('/assets?kind=' + kind, { method: 'POST', body: data }));
        photoStrip(kind, photos);
      }
    }, kind === 'product' ? (android ? $(source === 'product-camera' ? 'product-camera' : 'product-album') : $('product-film').querySelector('.add')) : $(source === 'camera' ? 'camera' : 'album'));
  };
}

$('camera').onclick = () => $('camera-files').click();
$('album').onclick = () => $('environment-files').click();
if (android) {
  $('product-camera').onclick = () => $('product-camera-files').click();
  $('product-album').onclick = () => $('product-files').click();
}
for (const [buttonId, kind] of [['dianping-store', 'environment'], ['dianping-dish', 'product']]) {
  const button = $(buttonId);
  button.onclick = () => {
    const photos = kind === 'environment' ? catalog.environment : product.photos;
    const dish = $('product-form').elements.namedItem('name').value.trim();
    if (kind === 'product' && !dish) return message('请先填写点评菜单上的菜名。');
    if (!window.confirm('确认你有权将这张点评图片用于探店视频？')) return;
    act(async () => {
      const photo = await json('/studio/dianping/photo', { kind, dish, authorized: true });
      photos.push(photo);
      photoStrip(kind, photos);
      invalidateApproval();
    }, button);
  };
}
$('store-form').oninput = invalidateApproval;
$('product-form').oninput = invalidateApproval;
$('new-product').onclick = () => { if (!busy) selectProduct(); };
$('product-form').onsubmit = event => {
  event.preventDefault();
  const value = fields(event.target);
  const target = event.submitter?.hasAttribute('data-advance') ? 3 : 0;
  act(async () => {
    if (!product.id && !value.name.trim() && !value.detail.trim() && !product.photos.length) {
      await json('/studio/draft/product', { productId: '' }, 'PUT');
    } else {
      const row = await json('/studio/products', {
        ...(product.id ? { id: product.id } : {}), ...value, photos: product.photos.map(photo => photo.id), select: true,
      });
      catalog.products = [row, ...catalog.products.filter(item => item.id !== row.id)];
      selectProduct(row);
    }
    go(target);
  }, event.submitter);
};

async function waitImageTask(id) {
  for (let attempt = 0; attempt < 75; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    const result = await api('/studio/images/' + id);
    if (result.state === 'FAILED') throw new Error(result.error);
    if (result.state === 'READY') return result.image;
  }
  throw new Error('生图等待超时，请稍后重试。');
}

async function generateAndWaitImage(kind, prompt, referenceId) {
  const { id } = await json('/studio/images', { kind, prompt, ...(referenceId ? { referenceId } : {}) });
  return waitImageTask(id);
}

async function generate(kind) {
  const isProduct = kind === 'product';
  const input = isProduct && android ? $('optimized-product') : $(kind + '-prompt');
  const prompt = input.value.trim();
  if (!prompt) return message('请先填写图片描述。');
  return act(async () => {
    if (isProduct && product.photos.length >= 6) throw new Error('请先移除一张产品图。');
    const reference = isProduct && catalog.imageEditAI && product.photos.find(photo => !photo.generated);
    const image = await generateAndWaitImage(kind, prompt, reference?.id);
    invalidateApproval();
    if (isProduct) {
      product.photos.push(image);
      photoStrip('product', product.photos);
    } else {
      catalog = await api('/studio');
      avatarId = image.id;
      onlySaved = true;
      renderAvatars();
    }
    if (!isProduct || !android) input.value = '';
  }, $('generate-' + kind));
}

$('generate-product').onclick = () => generate('product');
function resetProductPrompt() {
  $('optimized-product').value = '';
  $('product-prompt-result').hidden = true;
  $('product-prompt-status').hidden = true;
}
if (android) {
  const status = $('product-prompt-status');
  const announce = text => { status.textContent = text; status.hidden = false; };
  $('product-prompt').oninput = () => { resetProductPrompt(); updateControls(); };
  $('optimized-product').oninput = updateControls;
  $('optimize-product').onclick = () => act(async () => {
    announce('正在优化提示词…');
    try {
      const { prompt } = await json('/android/product-prompt', { description: $('product-prompt').value.trim() });
      $('optimized-product').value = prompt;
      $('product-prompt-result').hidden = false;
      announce('已生成提示词，可编辑或复制。');
    } catch (error) { announce(error.message); }
  }, $('optimize-product'));
  $('copy-product-prompt').onclick = async () => {
    const field = $('optimized-product');
    try { await navigator.clipboard.writeText(field.value); announce('已复制提示词。'); }
    catch { field.focus(); field.select(); announce('请长按已选中的提示词复制。'); }
  };
}
$('generate-avatar').onclick = () => generate('avatar');
$('host-library').onclick = () => {
  onlySaved = !onlySaved;
  renderAvatars();
};
$('host-filters').onchange = renderAvatars;
$('save-avatar').onclick = () => act(async () => {
  const selected = catalog.avatars.find(avatar => avatar.id === avatarId);
  const result = await json('/studio/avatars/' + avatarId, { saved: !selected.saved }, 'PUT');
  selected.saved = result.saved;
  renderAvatars();
  message(result.saved ? '已加入我的网红库。' : '已取消收藏。', false);
});
$('language').onchange = () => { updateAccents(); invalidateApproval(); };
$('voice').onchange = () => {
  invalidateApproval();
  if ($('quick-voice')) $('quick-voice').value = $('voice').value;
};
$('accent').onchange = () => {
  invalidateApproval();
  if ($('quick-accent')) $('quick-accent').value = $('accent').value;
};
if ($('preview-voice')) $('preview-voice').onclick = () => { void playVoicePreview($('preview-voice')); };
$('portrait-authorized').onchange = updateControls;
$('upload-portrait').onclick = () => $('portrait-file').click();
$('portrait-file').onchange = event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file || (!android && !$('portrait-authorized').checked)) return;
  act(async () => {
    const data = new FormData();
    data.append('image', file);
    const photo = await api('/assets?kind=avatar&authorized=1', { method: 'POST', body: data });
    catalog.avatars = (await api('/studio')).avatars;
    avatarId = photo.id;
    onlySaved = true;
    $('portrait-authorized').checked = false;
    invalidateApproval();
    renderAvatars();
  }, $('upload-portrait'));
};

const shotEditor = $('screenshot-editor');
const cropSliders = Array.from(shotEditor.querySelectorAll('[data-crop]'));
for (const button of document.querySelectorAll('[data-screenshot]')) {
  button.onclick = () => {
    screenshotKind = button.dataset.screenshot;
    $('screenshot-file').click();
  };
}

function screenshotMessage(value = '', failure = false) {
  const line = $('screenshot-status');
  line.hidden = !value;
  line.textContent = value;
  line.classList.toggle('failure', failure);
}

function drawBox() {
  const { left, top, right, bottom } = screenshot.box;
  Object.assign($('screenshot-box').style, {
    left: left + '%', top: top + '%', width: (right - left) + '%', height: (bottom - top) + '%',
  });
  for (const slider of cropSliders) slider.value = screenshot.box[slider.dataset.crop];
  for (const button of $('screenshot-options').children) {
    const selected = Number(button.dataset.index) === screenshot.index;
    button.className = selected ? 'primary' : 'secondary';
    button.setAttribute('aria-pressed', String(selected));
  }
}

function showScreenshot(result, kind) {
  screenshot = { ...result, kind, index: 0, box: { ...result.regions[0] } };
  const picture = $('screenshot-picture');
  picture.style.aspectRatio = result.width + ' / ' + result.height;
  picture.style.maxWidth = Math.min(240, 390 * result.width / result.height) + 'px';
  $('screenshot-image').src = mediaPath(result.imageUrl);
  $('screenshot-hint').textContent = result.detected
    ? '识别到 ' + result.regions.length + ' 个区域。检查选框后导入。'
    : '没有识别到独立图片。可以微调选框后导入。';
  $('screenshot-adjust').open = !result.detected;
  $('screenshot-auth-row').hidden = Boolean(android) || kind !== 'avatar';
  $('screenshot-authorized').checked = kind === 'avatar' && $('portrait-authorized').checked;
  $('screenshot-options').replaceChildren(...result.regions.map((_region, index) => {
    const button = document.createElement('button');
    button.dataset.index = index;
    button.textContent = '区域 ' + (index + 1);
    button.onclick = () => {
      screenshot.index = index;
      screenshot.box = { ...screenshot.regions[index] };
      drawBox();
      screenshotMessage();
    };
    return button;
  }));
  drawBox();
  screenshotMessage();
  shotEditor.showModal();
}

$('screenshot-file').onchange = event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  const kind = screenshotKind;
  const button = document.querySelector('[data-screenshot="' + kind + '"]');
  act(async () => {
    const data = new FormData();
    data.append('image', file);
    const result = await api('/studio/screenshots?kind=' + kind, { method: 'POST', body: data });
    showScreenshot(result, kind);
  }, button);
};

for (const slider of cropSliders) {
  slider.oninput = () => {
    const edge = slider.dataset.crop;
    const { left, top, right, bottom } = screenshot.box;
    const intervals = { left: [0, right - 8], top: [0, bottom - 8], right: [left + 8, 100], bottom: [top + 8, 100] };
    const [min, max] = intervals[edge];
    screenshot.box[edge] = Math.min(max, Math.max(min, Number(slider.value)));
    drawBox();
  };
}
$('screenshot-close').onclick = () => shotEditor.close();
shotEditor.oncancel = event => { if (savingScreenshot) event.preventDefault(); };
shotEditor.onclose = () => {
  if (!screenshot) return;
  const id = screenshot.id;
  screenshot = null;
  $('screenshot-image').removeAttribute('src');
  api('/studio/screenshots/' + id, { method: 'DELETE' }).catch(() => {});
};

$('screenshot-import').onclick = async () => {
  if (!screenshot || savingScreenshot) return;
  const { kind, id, box } = screenshot;
  const photos = kind === 'environment' ? catalog.environment : product.photos;
  const authorized = $('screenshot-authorized').checked;
  if (!android && kind === 'avatar' && !authorized) return screenshotMessage('请先确认本人肖像授权。', true);
  if (kind !== 'avatar' && photos.length >= 6) return screenshotMessage('已达到 6 张图片上限。', true);
  savingScreenshot = true;
  const controls = Array.from(shotEditor.querySelectorAll('button,input'));
  controls.forEach(control => { control.disabled = true; });
  screenshotMessage('正在提取图片…');
  try {
    const photo = await json('/studio/screenshots/' + id + '/import', { box, authorized });
    invalidateApproval();
    if (kind === 'avatar') {
      catalog.avatars = (await api('/studio')).avatars;
      avatarId = photo.id;
      onlySaved = true;
      renderAvatars();
      shotEditor.close();
    } else {
      if (photos.some(item => item.id === photo.id)) return screenshotMessage('这个区域已导入，可选择其他区域。');
      photos.push(photo);
      photoStrip(kind, photos);
      if (screenshot.regions.length === 1 || photos.length === 6) shotEditor.close();
      else screenshotMessage('已加入素材，可继续选其他区域。');
    }
  } catch (error) {
    screenshotMessage(error.message, true);
  } finally {
    savingScreenshot = false;
    controls.forEach(control => { control.disabled = false; });
    updateControls();
  }
};
$('idea').oninput = () => { invalidateApproval(); updateControls(); };
function saveHost(target, button) { return act(async () => {
  await json('/studio/draft/avatar', { avatarId: avatarId || '', language: $('language').value }, 'PUT');
  await saveSettings();
  go(target);
}, button); }
function saveCopy(target, button) { return act(async () => {
  await json('/studio/draft/copy', {
    idea: $('idea').value, ...(android ? { storyboard: $('studio-storyboard').value } : { lines: copyLines() }),
  }, 'PUT');
  go(target);
}, button); }
$('save-host').onclick = () => saveHost(0, $('save-host'));
$('continue-host').onclick = () => saveHost(4, $('continue-host'));
$('save-copy').onclick = () => saveCopy(0, $('save-copy'));
$('continue-copy').onclick = () => saveCopy(5, $('continue-copy'));
$('save-make').onclick = () => go(0);

function copyLines() {
  return Array.from($('lines').querySelectorAll('textarea'), input => input.value);
}

function setLines(lines = []) {
  if (android) {
    $('studio-storyboard').value = typeof lines === 'string' ? lines : (activeTemplate?.order || [0, 1, 2])
      .filter(index => lines?.[index]?.trim()).map(index => `${['开场','门店','产品'][index]}｜口播「${lines[index]}」`).join('\n');
    $('studio-storyboard').oninput = invalidateApproval;
    syncQuickStudio();
    return;
  }
  const container = $('lines');
  container.replaceChildren();
  labels.forEach((name, index) => {
    const label = document.createElement('label');
    label.textContent = name;
    const input = document.createElement('textarea');
    input.maxLength = 64;
    input.value = lines[index] || '';
    input.oninput = invalidateApproval;
    label.append(input);
    container.append(label);
  });
}

function writeCopy(direct, button) { return act(async () => {
  const { lines, storyboard } = await json('/draft', {
    studio: true, productId: product.id, idea: $('idea').value.trim(), language: $('language').value,
    templateId: activeTemplate?.id || '', direct,
  });
  setLines(android ? storyboard ?? lines : lines);
  if (android) await json('/studio/draft/copy', { idea: $('idea').value, storyboard: $('studio-storyboard').value }, 'PUT');
  invalidateApproval();
}, button); }
$('draft').onclick = () => writeCopy(false, $('draft'));
$('use-original').onclick = () => writeCopy(true, $('use-original'));

$('approved').onchange = () => { $('checkout-ready').hidden = true; };
$('video-model').onchange = () => { $('checkout-ready').hidden = true; };
$('add-topic').onchange = () => {
  $('checkout-ready').hidden = true;
  updatePrice();
};
function updatePrice() {
  const price = $('add-topic').checked ? catalog.checkout.promotion : catalog.checkout.standard;
  $('checkout-price').value = '¥' + (price / 100);
}
$('render-form').onsubmit = event => {
  event.preventDefault();
  const approved = $('approved').checked;
  const lines = copyLines();
  act(async () => {
    const missing = [];
    if (!catalog.environment.some(asset => !excludedAssets.has(asset.id))) missing.push('门店环境照');
    if (!product.photos.some(asset => !excludedAssets.has(asset.id))) missing.push('产品图');
    if (missing.length) throw new Error('请先补充' + missing.join('和') + '。');
    if (!avatarId) throw new Error('请先选择一位 AI 网红。');
    if (excludedAssets.has(avatarId)) throw new Error('出镜形象已在本条视频移除，请重新选择出镜形象。');
    if (android ? !$('studio-storyboard').value.trim() : (lines.length !== 3 || !lines.some(line => line.trim()) || (!activeTemplate && lines.some(line => !line.trim())))) {
      throw new Error(android || activeTemplate ? '请先填写或生成口播文案。' : '请先完成 3 段口播文案。');
    }
    if (android) {
      const job = await json('/jobs', {
        productId: product.id, avatarId, language: $('language').value,
        storyboard: $('studio-storyboard').value.trim(), aspectRatio: $('output-ratio').value,
        templateId: activeTemplate?.id || '', voice: $('voice').value, accent: $('accent').value,
        videoModel: $('video-model').value,
      });
      openJob(job.id);
      return;
    }
    if (!approved) throw new Error('请确认素材可用、内容真实。');
    const order = await json('/studio/checkout', {
      productId: product.id, avatarId, confirmed: true, language: $('language').value, lines,
      excludedAssets: currentExcludedAssets(),
      videoModel: $('video-model').value, topic: $('add-topic').checked ? catalog.checkout.topic : '',
      templateId: activeTemplate?.id || '', voice: $('voice').value, accent: $('accent').value,
    });
    $('checkout-link').href = order.path;
    $('checkout-ready').hidden = false;
    $('checkout-link').focus();
  }, event.submitter);
};

const yuan = amount => '¥' + (amount / 100).toFixed(2);
function clearCheckoutUrl() {
  window.history.replaceState(null, '', '/');
}
async function openCheckout(id) {
  show('checkout');
  const confirm = $('confirm-checkout');
  confirm.disabled = true;
  const order = await api('/studio/checkout/' + id);
  if (order.jobId) {
    clearCheckoutUrl();
    openJob(order.jobId);
    return;
  }
  $('order-amount').textContent = '订单金额 ' + yuan(order.amount);
  $('order-topic').hidden = !order.topic;
  $('order-topic').textContent = order.topic || '';
  $('add-topic').checked = Boolean(order.topic);
  updatePrice();
  confirm.onclick = () => act(async () => {
    const job = await json('/studio/checkout/' + id, {});
    clearCheckoutUrl();
    $('add-topic').checked = false;
    updatePrice();
    openJob(job.id);
  }, confirm);
  confirm.disabled = false;
}
$('cancel-checkout').onclick = () => { clearCheckoutUrl(); go(5); };
async function download(id, edit = false) {
  const job = await api('/jobs/' + id);
  if (job.deliveryHeld) {
    if (activeJob === id) openJob(id);
    throw new Error('此视频已暂停交付，请稍后查看。');
  }
  if (!job.videoUrl) throw new Error('成片暂不可下载，请稍后查看。');
  if (android) return android.getVideo(job.videoUrl, job.title, edit);
  const blob = await imageBlob(job.videoUrl);
  const object = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = object;
  link.download = job.title.replace(/[<>:"/\\|?*]/g, '-') + '.mp4';
  link.click();
  setTimeout(() => URL.revokeObjectURL(object), 60000);
  if (edit) message('已下载视频。打开剪映，选择「开始创作」，导入刚保存的 MP4。', false);
}

function bindResult(job) {
  const id = job.id;
  const version = playbackVersion;
  const player = $('player');
  const poster = $('poster');
  player.hidden = false;
  poster.hidden = true;
  player.removeAttribute('poster');
  $('playback-note').hidden = true;
  $('copy-topic').hidden = !job.topic;
  $('copy-topic').onclick = () => act(async () => {
    await navigator.clipboard.writeText(job.topic);
    message('已复制 ' + job.topic, false);
  }, $('copy-topic'));
  function media(url, use) {
    return imageBlob(url).then(blob => {
      if (activeJob !== id || version !== playbackVersion) return;
      const object = URL.createObjectURL(blob);
      mediaBlobs.push(object);
      use(object);
    });
  }
  const failure = () => {
    if (activeJob !== id || version !== playbackVersion) return;
    $('playback-note').hidden = false;
    player.hidden = Boolean(poster.getAttribute('src'));
    poster.hidden = !player.hidden;
  };
  poster.removeAttribute('src');
  player.closest('.media-frame')?.classList.toggle('is-landscape', job.aspectRatio === '16:9');
  player.onerror = failure;
  if (job.posterUrl) media(job.posterUrl, object => {
    player.poster = object;
    poster.src = object;
    if (!$('playback-note').hidden) failure();
  }).catch(() => {});
  if (android) player.src = mediaPath(job.videoUrl);
  else media(job.previewUrl || job.videoUrl, object => { player.src = object; }).catch(failure);
  $('download').onclick = () => act(() => download(id), $('download'));
  $('edit').onclick = () => act(() => download(id, true), $('edit'));
  $('publish').onclick = () => message('请在抖音真机打开同一作品，使用一键发布并在发布器确认。也可保存后从抖音相册发布。', false);
}

function jobGenerationLabel(job) {
  if (['presenter-preview', 'template-preview'].includes(job.generationKind)) return '本地试剪';
  if (['presenter-magi2', 'template-magi2'].includes(job.generationKind)) return 'AI 生成';
  return '';
}

function openJob(id) {
  show('job');
  activeJob = id;
  updateControls();
  $('job-title').textContent = '探店视频';
  $('status').textContent = '正在读取进度…';
  $('result').hidden = true;
  $('waiting').hidden = false;
  if ($('job-retry-reuse')) $('job-retry-reuse').hidden = true;
  setJobLocked(true);
  const delBtn = $('job-delete');
  if (delBtn) {
    delBtn.onclick = async () => {
      const label = $('job-title').textContent || '该作品';
      if (!window.confirm(`确定删除作品「${label}」吗？删除后无法恢复。`)) return;
      let deleted = false;
      await act(async () => {
        await api('/jobs/' + id, { method: 'DELETE' });
        leaveJob();
        deleted = true;
      }, delBtn);
      if (deleted) {
        if (android) $('nav-history').click();
        else show('history');
      }
    };
  }
  let pollFailures = 0;
  let bound = false;
  let reading = false;
  async function poll() {
    if (reading || activePoll !== poll) return;
    reading = true;
    clearTimeout(timer);
    try {
      const job = await api('/jobs/' + id);
      pollFailures = 0;
      if (activePoll !== poll) return;
      $('job-title').textContent = job.title;
      $('status').textContent = [jobGenerationLabel(job), job.deliveryHeld ? '暂停交付' : statusText[job.state]].filter(Boolean).join(' · ');
      $('status').classList.toggle('ready', job.state === 'READY' && !job.deliveryHeld);
      const pctMap = { QUEUED: 25, VOICE: 48, AVATAR: 74, RENDER: 92, REVIEW: 96, READY: 100 };
      const pct = pctMap[job.state] ?? 20;
      const fill = $('job-progress-fill');
      const pctEl = $('job-progress-pct');
      if (fill) fill.style.width = `${pct}%`;
      if (pctEl) pctEl.textContent = `${pct}%`;
      const pipeline = $('job-pipeline');
      if (pipeline) {
        const order = ['QUEUED', 'VOICE', 'AVATAR', 'RENDER'];
        const mapped = job.state === 'REVIEW' ? 'RENDER' : job.state;
        const activeIdx = order.indexOf(mapped);
        for (const li of pipeline.children) {
          const idx = order.indexOf(li.dataset.jobStage);
          li.classList.toggle('is-done', activeIdx > idx || job.state === 'READY');
          li.classList.toggle('is-active', activeIdx === idx && job.state !== 'READY');
        }
      }
      message();
      if (job.deliveryHeld) {
        if (bound) releaseJobMedia();
        bound = false;
        $('waiting').hidden = true;
        $('result').hidden = true;
        setJobLocked(false);
        message('此视频已暂停预览和下载，恢复交付后可继续保存。', false);
        if (!document.hidden) timer = setTimeout(poll, 15000);
        return;
      }
      if (job.state === 'READY') {
        $('waiting').hidden = true;
        $('result').hidden = false;
        setJobLocked(false);
        if (!bound) bindResult(job);
        bound = true;
        bindRetryReuse(job);
        if (!document.hidden) timer = setTimeout(poll, 15000);
        return;
      }
      if (job.state === 'FAILED') {
        $('waiting').hidden = true;
        setJobLocked(false);
        bindRetryReuse(job);
        message(job.error);
        return;
      }
    } catch (error) {
      if (activePoll !== poll) return;
      if ([401, 403, 404].includes(error.status)) {
        releaseJobMedia();
        bound = false;
        $('result').hidden = true;
        setJobLocked(false);
        message(error.message);
        return;
      }
      pollFailures += 1;
      if (error.status === 404 || pollFailures >= 3) {
        setJobLocked(false);
        message(error.message);
        if (error.status === 404) return;
      } else {
        message(error.message);
      }
    } finally { reading = false; }
    const pollMs = (android?.previewMode && !android.connected()) ? 900 : 2000;
    if (activePoll === poll && !document.hidden) timer = setTimeout(poll, pollMs);
  }
  activePoll = poll;
  poll();
}

tabs.forEach(tab => {
  tab.onclick = () => {
    if (!busy) go(Number(tab.dataset.step));
  };
});
$('back').onclick = () => {
  if (!busy) [$('save-store'), $('save-product'), $('save-host'), $('save-copy'), $('save-make')][step - 1]?.click();
};
$('nav-create').onclick = () => {
  if (busy) return;
  useOwnFootage = false;
  if (!$('checkout').hidden) clearCheckoutUrl();
  if ($('back').hidden) go(0);
  else $('back').click();
};
$('nav-templates').onclick = () => { if (!busy && loaded) show('templates'); };
$('blank-project').onclick = () => { if (loaded) chooseTemplate(); };
if (android) {
  $('history-create').onclick = () => { if (loaded && !busy) { useOwnFootage = false; go(0); } };
  $('draft-primary').onclick = event => { if (loaded && !busy) go(Number(event.currentTarget.dataset.step)); };
  $('job-history').onclick = () => $('nav-history').click();
}
function bindRetryReuse(job) {
  const btn = $('job-retry-reuse');
  if (!btn) return;
  const draft = job?.retryDraft;
  btn.hidden = !draft;
  if (!draft) return;
  btn.onclick = () => act(async () => {
    const matched = draft.templateId ? catalog.templates.find(item => item.id === draft.templateId) : null;
    if (matched) activeTemplate = matched;
    if (draft.shop) $('store-form').elements.namedItem('name').value = draft.shop;
    if (draft.dish) $('product-form').elements.namedItem('name').value = draft.dish;
    if (draft.detail !== undefined) $('idea').value = draft.detail;
    if (draft.language && catalog.languages.some(item => item.id === draft.language)) {
      $('language').value = draft.language;
      updateAccents(draft.accent || 'standard');
    }
    if (draft.voice) $('voice').value = draft.voice;
    if (draft.accent) $('accent').value = draft.accent;
    if ($('output-ratio') && (draft.aspectRatio === '9:16' || draft.aspectRatio === '16:9')) {
      $('output-ratio').value = draft.aspectRatio;
    }
    if (draft.templateCopy) {
      templateCopyDraft = { context: quickCopyContext(), text: draft.templateCopy, storyboard: draft.storyboard || '' };
    } else if (draft.storyboard) {
      $('studio-storyboard').value = draft.storyboard;
    }
    await saveSettings(activeTemplate, $('voice').value);
    leaveJob();
    go(0);
  }, btn);
}

function renderWorkCard(job) {
  const workState = job.state === 'READY' ? 'ready' : job.state === 'FAILED' ? 'failed' : 'processing';
  const card = document.createElement('button');
  card.className = 'work-card';
  card.dataset.workState = job.deliveryHeld ? 'held' : workState;
  const frame = document.createElement('span');
  frame.className = 'work-frame';
  const placeholder = document.createElement('span');
  placeholder.textContent = job.deliveryHeld ? '预览暂停' : workState === 'ready' ? '暂无缩略图' : workState === 'failed' ? '未生成成片' : '生成处理中';
  frame.append(placeholder);
  if (!job.deliveryHeld && job.posterUrl) {
    const poster = document.createElement('img');
    poster.alt = '';
    poster.loading = 'lazy';
    poster.src = mediaPath(job.posterUrl);
    poster.onload = () => { placeholder.hidden = true; };
    poster.onerror = () => { poster.remove(); placeholder.hidden = false; };
    frame.append(poster);
  }
  if (workState === 'ready' && !job.deliveryHeld) {
    const playIcon = document.createElement('span');
    playIcon.className = 'work-play';
    playIcon.setAttribute('aria-hidden', 'true');
    frame.append(playIcon);
  }
  const statusBadge = document.createElement('span');
  statusBadge.className = 'work-status-badge';
  const stateLabel = job.deliveryHeld ? '暂停交付' : workState === 'ready' ? '已完成' : workState === 'failed' ? '失败' : '制作中';
  statusBadge.textContent = [jobGenerationLabel(job), stateLabel].filter(Boolean).join(' · ');
  const info = document.createElement('span');
  info.className = 'work-info';
  const title = document.createElement('strong');
  title.textContent = job.title;
  info.append(title);
  if (workState === 'failed' && job.error) {
    const errLine = document.createElement('small');
    errLine.className = 'work-card-meta is-error';
    errLine.textContent = job.error;
    info.append(errLine);
  } else if (job.created) {
    const dtLine = document.createElement('small');
    dtLine.className = 'work-card-meta';
    dtLine.textContent = new Date(job.created).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    info.append(dtLine);
  }
  card.append(frame, statusBadge, info);
  card.onclick = () => openJob(job.id);
  return card;
}

$('nav-history').onclick = () => act(async () => {
  show('history');
  const list = $('history-list');
  const loadMoreBtn = $('history-load-more');
  list.hidden = false;
  if (loadMoreBtn) loadMoreBtn.hidden = true;
  if (android) {
    $('work-filters').hidden = true;
    $('history-empty').hidden = true;
    $('history-filter-empty').hidden = true;
  }
  list.textContent = '正在加载作品…';
  let jobs;
  try { jobs = await api('/jobs?limit=31'); }
  catch (error) {
    list.textContent = '';
    throw error;
  }
  list.replaceChildren();
  const hasMore = jobs.length > 30;
  const firstPage = hasMore ? jobs.slice(0, 30) : jobs;
  if (!firstPage.length) {
    if (android) {
      $('history-empty').hidden = false;
      list.hidden = true;
    } else list.textContent = '还没有作品。';
    return;
  }
  for (const job of firstPage) list.append(renderWorkCard(job));
  if (loadMoreBtn) {
    let cursor = firstPage[firstPage.length - 1]?.created;
    loadMoreBtn.hidden = !hasMore;
    loadMoreBtn.onclick = () => act(async () => {
      if (!cursor) { loadMoreBtn.hidden = true; return; }
      const nextBatch = await api('/jobs?limit=31&before=' + encodeURIComponent(cursor));
      const more = nextBatch.length > 30;
      const page = more ? nextBatch.slice(0, 30) : nextBatch;
      for (const item of page) list.append(renderWorkCard(item));
      cursor = page[page.length - 1]?.created;
      loadMoreBtn.hidden = !more || !page.length;
      if (android) {
        const active = $('work-filters')?.querySelector('[aria-pressed="true"]')?.dataset.workFilter || 'all';
        filtersApply(active);
      }
    }, loadMoreBtn);
  }
  function filtersApply(value, animate = true) {
    const filters = [...$('work-filters').querySelectorAll('[data-work-filter]')];
    filters.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.workFilter === value)));
    syncSegmentLiquid($('work-filters'), animate);
    for (const card of list.children) {
      const state = card.dataset.workState === 'held' ? 'ready' : card.dataset.workState;
      card.hidden = value !== 'all' && state !== value;
    }
    $('history-filter-empty').hidden = Array.from(list.children).some(card => !card.hidden);
  }
  if (android) {
    const filters = [...$('work-filters').querySelectorAll('[data-work-filter]')];
    $('work-filters').hidden = false;
    filters.forEach(button => { button.onclick = () => filtersApply(button.dataset.workFilter, true); });
    filtersApply('all', false);
  }
});
$('next').onclick = () => {
  $('add-topic').checked = false;
  if (!android) updatePrice();
  selectProduct();
  go(2);
};

let templateCopyDraft = null;
let quickPhotoIds = {};
let quickHostScope = 'all';
let quickScriptVariant = 0;

function quickPlan() {
  return activeTemplate?.presenterRemix || activeTemplate?.aiRemix;
}

function quickPhoto(kind) {
  const photos = (kind === 'environment' ? catalog.environment : product.photos).filter(photo => !excludedAssets.has(photo.id));
  return photos.length === 1 ? photos[0] : photos.find(photo => photo.id === quickPhotoIds[kind]);
}

function syncQuickPhotoChoice(prefix, kind, photos) {
  const container = $('quick-' + prefix + '-choice');
  const select = $('quick-' + prefix + '-photo');
  const available = photos.filter(photo => !excludedAssets.has(photo.id));
  container.hidden = !activeTemplate?.id || available.length < 2;
  if (container.hidden) return;
  const selected = quickPhoto(kind)?.id || '';
  const label = kind === 'environment' ? '环境照' : '产品照';
  select.replaceChildren(new Option('请选择本条使用的一张照片', ''), ...available.map(photo =>
    new Option(label + ' ' + (photos.indexOf(photo) + 1), photo.id)));
  select.value = selected;
  $(`quick-${prefix}-strip`).querySelectorAll('.shot').forEach((thumb, index) => {
    thumb.classList.toggle('is-template-photo', photos[index]?.id === selected);
  });
}

function quickCopyContext() {
  return JSON.stringify([activeTemplate.id, $('quick-shop-name').value.trim(),
    $('quick-dish-name').value.trim(), $('quick-idea').value.trim(), avatarId || '',
    quickPhoto('environment')?.id || '', quickPhoto('product')?.id || '']);
}

function currentTemplateCopy() {
  return templateCopyDraft?.context === quickCopyContext() ? templateCopyDraft : null;
}

function saveTemplateCopy() {
  return json('/studio/draft/copy', { templateCopyDraft, idea: $('quick-idea').value.trim() }, 'PUT');
}

function quickRewriteLabel(hasCopy) {
  const local = android?.previewMode && !(android.connected() || android.apimartActive) && (activeTemplate?.id || !android.connected());
  return local ? (hasCopy ? '预览换一版' : '生成预览口播') : (hasCopy ? 'AI 换一版' : 'AI 一键生成');
}

const quickSpeechLine = /^([ \t]*(?:(?:\d+[.、][ \t]*)?(?:开场|门店|产品)[｜|][ \t]*)?口播)[ \t]*(?:(?:[:：][ \t]*)?「([^\r\n]*)」|（本镜头无台词，以画面为主）|[:：][ \t]*([^｜|\r\n]*?))[ \t]*$/u;

function extractQuickCopyText(storyboardText) {
  const raw = String(storyboardText || '').trim();
  if (!raw) return '';
  const speech = raw.split(/\r?\n/).flatMap(line => {
    const whole = line.match(quickSpeechLine);
    if (whole) return [whole[2] ?? whole[3] ?? ''];
    const inline = line.matchAll(/口播\s*[:：]?\s*「([^」]*)」|(?:^|[｜|])\s*口播[:：]\s*([^｜|]+)/gu);
    return Array.from(inline, match => (match[1] ?? match[2]).trim());
  });
  if (speech.length) return speech.join('').replace(/\u2028/g, '\n');
  return raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    .filter(line => !/^(?:拍摄意图|声音|主题|衔接|导演画面提示|执行画面|开场画面|门店画面|产品画面|\d+[.、]\s*(?:开场|门店|产品)镜头)/.test(line))
    .map(line => {
      const colon = /口播[:：]\s*(.+)$/.exec(line)?.[1];
      if (colon !== undefined) return colon.trim();
      const pipe = line.indexOf('｜');
      return (pipe >= 0 ? line.slice(pipe + 1) : line).replace(/^口播/, '').trim();
    }).filter(Boolean).join('');
}

function composeStoryboardFromCopy(text, storyboard = '') {
  const order = Array.isArray(activeTemplate?.order) && activeTemplate.order.length === 3 ? activeTemplate.order : [0, 1, 2];
  const baseNames = ['开场', '门店', '产品'];
  // A storyboard record occupies one physical line. Keep user-entered line
  // breaks inside its narration as Unicode line separators.
  const copy = text.replace(/\r\n?|\n/g, '\u2028');
  const remaining = Array.from(copy);
  if (remaining.length > 192) throw new Error('口播最多 192 字，请缩短后再生成。');
  const rows = storyboard.split(/\r?\n/);
  const speech = rows.map(line => line.match(quickSpeechLine)).filter(Boolean);
  let buckets = [];
  if (speech.length === 3) {
    const previous = speech.map(match => match[2] ?? match[3] ?? '');
    // Preserve the other shots when an edit fits inside just one of them.
    for (let i = 0; i < previous.length; i++) {
      const before = previous.slice(0, i).join('');
      const after = previous.slice(i + 1).join('');
      if (before.length + after.length > copy.length || !copy.startsWith(before) || !copy.endsWith(after)) continue;
      const updated = copy.slice(before.length, copy.length - after.length);
      const candidate = previous.slice();
      candidate[i] = updated;
      if (candidate.every(part => Array.from(part).length <= 64)) {
        buckets = candidate;
        break;
      }
    }
  }
  if (!buckets.length) {
    for (let slots = 3; slots && remaining.length; slots--) {
      const minimum = Math.max(1, remaining.length - (slots - 1) * 64);
      const maximum = Math.min(64, remaining.length);
      const ideal = remaining.length / slots;
      let end = maximum;
      let best = Infinity;
      for (let i = minimum; i <= maximum && slots > 1; i++) {
        const last = remaining[i - 1];
        const sentenceEnd = /[。！？!?…；;.\u2028]/u.test(last);
        if (!sentenceEnd && (maximum === remaining.length || !/[，、,\s]/u.test(last))) continue;
        const score = Math.abs(i - ideal) + (sentenceEnd ? 0 : 64);
        if (score < best) {
          best = score;
          end = i;
        }
      }
      buckets.push(remaining.splice(0, end).join(''));
    }
  }
  if (speech.length === 3) {
    let slot = 0;
    return rows.map(line => {
      const match = line.match(quickSpeechLine);
      if (!match) return line;
      const words = buckets[slot++] || '';
      if (words === (match[2] ?? match[3] ?? '')) return line;
      return match[1] + (words ? `「${words}」` : '（本镜头无台词，以画面为主）');
    }).join('\n');
  }
  return buckets.map((words, i) => `${baseNames[order[i]]}｜口播「${words}」`).join('\n');
}

function syncQuickCopyBudget(text) {
  const budgetEl = $('quick-copy-budget');
  if (!budgetEl) return;
  const len = Array.from(String(text || '').trim()).length;
  const budget = activeTemplate?.wordBudget || { min: 36, max: 64 };
  const sec = activeTemplate?.duration ?? quickPlan()?.duration ?? 8;
  budgetEl.classList?.remove?.('is-optimal', 'is-warn');
  if (!len) {
    budgetEl.textContent = '生成前可以修改口播';
  } else if (len < budget.min) {
    budgetEl.textContent = `偏短（约 ${sec} 秒建议 ${budget.min}–${budget.max} 字）`;
    budgetEl.classList?.add?.('is-warn');
  } else if (len > budget.max) {
    budgetEl.textContent = `字数偏多（建议精简至 ${budget.max} 字内）`;
    budgetEl.classList?.add?.('is-warn');
  } else {
    budgetEl.textContent = `语速适中 · 约 ${sec} 秒`;
    budgetEl.classList?.add?.('is-optimal');
  }
}

function renderQuickCopyEditor() {
  const input = $('quick-copy-input');
  const counter = $('quick-copy-count');
  const rewriteBtn = $('quick-rewrite-script');
  if (!input) return;
  const storyboardText = $('studio-storyboard')?.value.trim() || '';
  const activeCopy = activeTemplate?.id ? currentTemplateCopy() : null;
  if (activeTemplate?.id) {
    const text = activeCopy?.text || '';
    if (input.value !== text) input.value = text;
  } else if (document.activeElement !== input) {
    input.value = storyboardText ? extractQuickCopyText(storyboardText) : '';
  }
  const hasCopy = Boolean(input.value.trim());
  if (counter) counter.textContent = `${input.value.length} / 192`;
  syncQuickCopyBudget(input.value);
  if (rewriteBtn && !busy) rewriteBtn.textContent = quickRewriteLabel(hasCopy);
}

function selectQuickAvatar(nextId) {
  avatarId = nextId || '';
  invalidateApproval();
  renderAvatars();
  updateControls();
  json('/studio/draft/avatar', {
    avatarId, avatarMode: avatarId ? 'custom' : 'none', language: $('language').value || 'zh',
  }, 'PUT').catch(error => message(error.message));
}

function createNoneAvatarCard(selected) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'quick-avatar-item is-none';
  card.dataset.avatarChoice = 'none';
  card.setAttribute('role', 'radio');
  card.setAttribute('aria-pressed', String(selected));
  const box = document.createElement('span');
  box.className = 'quick-none-thumb';
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '3.5');
  rect.setAttribute('y', '5.5');
  rect.setAttribute('width', '17');
  rect.setAttribute('height', '13');
  rect.setAttribute('rx', '3');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'm4.5 16 4.8-4.5 3.6 3.3 2.6-2.4 4 3.6');
  svg.append(rect, path);
  box.append(svg);
  const label = document.createElement('span');
  label.className = 'quick-avatar-name';
  label.textContent = '无人物';
  card.append(box, label);
  card.onclick = () => { if (!busy) selectQuickAvatar(''); };
  return card;
}

function renderQuickAvatars() {
  const list = $('quick-avatar-list');
  if (!list) return;
  const pool = catalog.avatars.filter(avatar => !excludedAssets.has(avatar.id));
  const savedCount = pool.filter(avatar => avatar.saved || !avatar.id.startsWith('host-')).length;
  document.querySelectorAll('[data-host-scope]').forEach(btn => {
    const isSavedTab = btn.dataset.hostScope === 'saved';
    btn.setAttribute('aria-selected', String(btn.dataset.hostScope === quickHostScope));
    if (isSavedTab) btn.textContent = savedCount ? `收藏 (${savedCount})` : '收藏';
  });
  const hostTabs = document.querySelector('.quick-host-tabs');
  if (hostTabs) {
    const hostCtrl = liquidControllers.get(hostTabs);
    syncSegmentLiquid(hostTabs, Boolean(hostCtrl?.state.hasPlaced));
  }

  const visible = (quickHostScope === 'saved'
    ? pool.filter(avatar => avatar.saved || !avatar.id.startsWith('host-'))
    : pool.slice().sort((a, b) => Number(Boolean(b.saved || !b.id.startsWith('host-'))) - Number(Boolean(a.saved || !a.id.startsWith('host-')))));

  if (quickHostScope === 'saved' && !visible.length) {
    const empty = document.createElement('p');
    empty.className = 'hint quick-host-empty';
    empty.textContent = '还没有收藏人物，切回「全部」点头像右上角 ♡ 即可收藏。';
    list.replaceChildren(empty);
    return;
  }

  const cards = visible.map(avatar => {
    const wrap = document.createElement('div');
    wrap.className = 'quick-avatar-wrap';
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'quick-avatar-item';
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-pressed', String(avatar.id === avatarId));
    const img = document.createElement('img');
    img.src = mediaPath(avatar.url);
    img.alt = '';
    const name = document.createElement('span');
    name.className = 'quick-avatar-name';
    name.textContent = avatar.name;
    card.append(img, name);
    card.onclick = () => { if (!busy) selectQuickAvatar(avatar.id); };
    wrap.append(card);
    if (avatar.id.startsWith('host-')) {
      const fav = document.createElement('button');
      fav.type = 'button';
      fav.className = 'quick-host-fav';
      fav.setAttribute('aria-pressed', String(Boolean(avatar.saved)));
      fav.setAttribute('aria-label', avatar.saved ? `取消收藏 ${avatar.name}` : `收藏 ${avatar.name}`);
      fav.append(createHeartIcon());
      fav.onclick = async event => {
        event.stopPropagation();
        if (busy) return;
        try {
          const result = await json('/studio/avatars/' + avatar.id, { saved: !avatar.saved }, 'PUT');
          avatar.saved = result.saved;
          renderAvatars();
        } catch (error) { message(error.message); }
      };
      wrap.append(fav);
    }
    return wrap;
  });

  if (quickHostScope === 'all' && !activeTemplate?.presenterRemix) {
    const activeAvatar = avatarId && pool.some(item => item.id === avatarId);
    list.replaceChildren(createNoneAvatarCard(!activeAvatar), ...cards);
  } else {
    list.replaceChildren(...cards);
  }
}

let quickCollapseInitialized = false;

function setQuickCardCollapsed(cardId, collapsed) {
  const card = $(cardId);
  if (!card) return;
  const body = card.querySelector('.studio-card-body');
  const btn = card.querySelector(`.studio-collapse-btn[data-collapse-card="${cardId}"]`);
  const next = Boolean(collapsed);
  card.classList.toggle('is-collapsed', next);
  if (body) {
    body.inert = next;
    body.setAttribute('aria-hidden', String(next));
  }
  if (btn) btn.setAttribute('aria-expanded', String(!next));
}

function updateQuickSummaries() {
  const storeName = ($('store-form').elements.namedItem('name')?.value ?? catalog.store?.name ?? '').trim();
  const dishName = ($('product-form').elements.namedItem('name')?.value ?? product.name ?? '').trim();
  const infoSummary = $('quick-info-summary');
  if (infoSummary) {
    infoSummary.textContent = storeName && dishName
      ? `${storeName} · ${dishName}`
      : storeName
        ? `${storeName} · 待填主推菜品 / 产品`
        : dishName
          ? `待填门店名称 · ${dishName}`
          : '选预设或填名称，AI 自动写脚本';
  }
  const aiSummary = $('quick-ai-summary');
  if (aiSummary) {
    const selectedAvatar = avatarId
      ? catalog.avatars.find(item => item.id === avatarId && !excludedAssets.has(item.id))
      : null;
    const hostLabel = selectedAvatar ? selectedAvatar.name : activeTemplate?.presenterRemix ? '请选择讲解人物' : '纯实拍无人物';
    const ratioLabel = (quickPlan()?.aspectRatio || $('output-ratio')?.value) === '16:9' ? '横屏 16:9' : '竖屏 9:16';
    const copyLen = ($('quick-copy-input')?.value || '').trim().length;
    const copyLabel = copyLen ? `文案 ${copyLen} 字` : '按资料自动写稿';
    aiSummary.textContent = `${hostLabel} · ${ratioLabel} · ${copyLabel}`;
  }
}

function syncQuickStudio() {
  if (!android || !$('quick-studio')) return;
  const cover = $('quick-template-cover');
  const plan = quickPlan();
  $('quick-use-footage').hidden = !activeTemplate?.fixedRemix;
  $('quick-template-meta').classList.toggle('has-shot-plan', Boolean(plan));
  if (activeTemplate) {
    if (cover) { cover.src = mediaPath(activeTemplate.cover); cover.hidden = false; }
    $('quick-template-name').textContent = activeTemplate.name;
    const shotLabels = { presenter:'人物讲解', environment:'门店环境', interior:'堂食空间', process:'制作过程', product:'产品展示' };
    $('quick-template-meta').textContent = plan
      ? [plan.duration + ' 秒 · ' + plan.aspectRatio, ...plan.shots.map(shot => `${shot.start}–${shot.end} 秒${shotLabels[shot.role] || shot.role}`)].join(' · ')
      : [activeTemplate.category, activeTemplate.flow].filter(Boolean).join(' · ') || 'AI 自动编排分镜与节奏';
  } else {
    if (cover) { cover.removeAttribute('src'); cover.hidden = true; }
    $('quick-template-name').textContent = '从照片自由创作';
    $('quick-template-meta').textContent = 'AI 自动编排镜头顺序与口播';
  }
  const envCount = catalog.environment.filter(asset => !excludedAssets.has(asset.id)).length;
  const prodCount = product.photos.filter(asset => !excludedAssets.has(asset.id)).length;
  syncQuickPhotoChoice('env', 'environment', catalog.environment);
  syncQuickPhotoChoice('prod', 'product', product.photos);
  $('quick-env-group')?.classList.toggle('has-photos', envCount > 0);
  $('quick-prod-group')?.classList.toggle('has-photos', prodCount > 0);
  const envBadge = $('quick-env-badge');
  if (envBadge) { envBadge.textContent = envCount ? `已传 ${envCount} 张` : '待上传'; envBadge.classList.toggle('is-ready', envCount > 0); }
  const prodBadge = $('quick-prod-badge');
  if (prodBadge) { prodBadge.textContent = prodCount ? `已传 ${prodCount} 张` : '待上传'; prodBadge.classList.toggle('is-ready', prodCount > 0); }
  const photoStatus = $('quick-photo-status');
  if (photoStatus) {
    photoStatus.textContent = envCount && prodCount
      ? `实拍就绪 · 环境 ${envCount} 张 · 产品 ${prodCount} 张`
      : !envCount && !prodCount
        ? '门店与菜品照各传 1 张即可'
        : envCount
          ? `已传环境 ${envCount} 张 · 还差菜品 / 产品照`
          : `还差门店环境照 · 已传产品 ${prodCount} 张`;
  }
  const shopInput = $('quick-shop-name');
  const storeName = $('store-form').elements.namedItem('name')?.value ?? catalog.store?.name ?? '';
  if (shopInput && document.activeElement !== shopInput) shopInput.value = storeName;
  const dishInput = $('quick-dish-name');
  const dishName = $('product-form').elements.namedItem('name')?.value ?? product.name ?? '';
  if (dishInput && document.activeElement !== dishInput) dishInput.value = dishName;
  const ideaInput = $('quick-idea');
  const rawIdea = ($('idea').value || '').trim();
  const isLegacyPrompt = /^按.+风格展示.+口播自然真实$|^纯门店与菜品实拍空镜展示/.test(rawIdea);
  if (isLegacyPrompt) $('idea').value = '';
  const ideaText = isLegacyPrompt ? '' : rawIdea;
  if (ideaInput && document.activeElement !== ideaInput) ideaInput.value = ideaText;

  const step1Done = Boolean(storeName.trim() && dishName.trim());
  const step2Done = activeTemplate?.id ? Boolean(quickPhoto('environment') && quickPhoto('product')) : envCount > 0 && prodCount > 0;
  if (activeTemplate?.id && envCount && prodCount && !step2Done) photoStatus.textContent = '请为本条视频选定环境照和产品照';
  const avatar = catalog.avatars.find(item => item.id === avatarId && !excludedAssets.has(item.id));
  const consent = $('quick-portrait-consent');
  if (consent.dataset.avatar !== (avatar?.id || '')) consent.checked = false;
  consent.dataset.avatar = avatar?.id || '';
  $('quick-consent-field').hidden = !(activeTemplate?.id && avatar?.requiresPortraitConsent);
  renderQuickCopyEditor();
  const hasQuickCopy = Boolean($('quick-copy-input')?.value.trim());
  const step3Done = Boolean(step1Done && step2Done && (activeTemplate?.presenterRemix ? avatar : !avatarId || avatar) && hasQuickCopy);
  const activeStep = !step1Done ? 1 : !step2Done ? 2 : 3;
  [1, 2, 3].forEach(num => {
    const pill = $('quick-step-' + num);
    if (!pill) return;
    const done = num === 1 ? step1Done : num === 2 ? step2Done : step3Done;
    pill.classList.toggle('is-done', done);
    pill.classList.toggle('is-current', !done && num === activeStep);
  });

  renderQuickAvatars();
  document.querySelectorAll('[data-quick-ratio]').forEach(btn => {
    btn.hidden = Boolean(plan && btn.dataset.quickRatio !== plan.aspectRatio);
    btn.setAttribute('aria-pressed', String(btn.dataset.quickRatio === (plan?.aspectRatio || $('output-ratio')?.value || '9:16')));
  });
  const ratioSwitch = document.querySelector('.quick-ratio-switch');
  if (ratioSwitch) {
    const ratioCtrl = liquidControllers.get(ratioSwitch);
    syncSegmentLiquid(ratioSwitch, Boolean(ratioCtrl?.state.hasPlaced));
  }
  updateQuickSummaries();
  if (!quickCollapseInitialized && loaded) {
    quickCollapseInitialized = true;
    setQuickCardCollapsed('quick-info-card', step1Done);
    setQuickCardCollapsed('quick-photos-card', step2Done);
    setQuickCardCollapsed('quick-ai-card', false);
  }
}

async function persistQuickBasics(shopName, dishName, userIdea) {
  const storeForm = $('store-form');
  storeForm.elements.namedItem('name').value = shopName;
  if (activeTemplate?.id) {
    const photos = product.photos.map(photo => photo.id);
    const existing = catalog.products.find(item => item.id === product.id);
    if (photos.length && (!existing || JSON.stringify(photos) !== JSON.stringify(existing.photos.map(photo => photo.id)))) {
      const saved = await json('/studio/products', { ...(existing ? { id: existing.id } : {}), name: existing?.name || dishName,
        detail: existing?.detail || '', photos, select: true });
      product = { ...saved, photos: saved.photos.slice() };
      catalog.products = [saved, ...catalog.products.filter(item => item.id !== saved.id)];
    }
    await json('/studio/draft/copy', { quickFacts: { productId: product.id, shop: shopName, dish: dishName, detail: userIdea },
      idea: userIdea }, 'PUT');
    return;
  }
  catalog.store = await json('/studio/store', fields(storeForm), 'PUT');

  const productForm = $('product-form');
  productForm.elements.namedItem('name').value = dishName;
  const detailField = productForm.elements.namedItem('detail');
  detailField.value = userIdea ? userIdea.slice(0, 36) : '';
  const savedProduct = await json('/studio/products', {
    ...(product.id ? { id: product.id } : {}), ...fields(productForm),
    photos: product.photos.map(photo => photo.id), select: true,
  });
  catalog.products = [savedProduct, ...catalog.products.filter(item => item.id !== savedProduct.id)];
  selectProduct(savedProduct);
}

function quickStoreDetails(shopName) {
  const cleanName = String(shopName || '').trim();
  const saved = catalog.store?.name?.trim() === cleanName
    ? catalog.store
    : (catalog.storePresets || []).find(item => item.name?.trim() === cleanName);
  return { address: saved?.address || '', intro: saved?.intro || '' };
}

async function generateQuickScript(shopName, dishName, userIdea, avatarMode, forceRewrite = false) {
  const context = activeTemplate?.id ? quickCopyContext() : '';
  const current = context ? currentTemplateCopy()?.storyboard || '' : $('studio-storyboard').value;
  if (!forceRewrite && current.trim()) {
    if (context) return;
    await json('/studio/draft/copy', { idea: userIdea, storyboard: current }, 'PUT');
    return;
  }
  if (forceRewrite) quickScriptVariant += 1;
  const effectiveIdea = userIdea || `${shopName} ${dishName}`;
  const aspectRatio = quickPlan()?.aspectRatio || $('output-ratio')?.value || '9:16';
  const { lines, storyboard, visualCue, shotDirections } = await json('/draft', {
    studio: true, productId: product.id, shopName, dishName, highlight: userIdea, aspectRatio,
    ...(activeTemplate?.id ? quickStoreDetails(shopName) : {}),
    idea: effectiveIdea, language: $('language').value || 'zh',
    templateId: activeTemplate?.id || '', avatarMode, avatarId, variant: quickScriptVariant, direct: false,
  });
  if (context) {
    if (context !== quickCopyContext()) throw new Error('制作资料已更新，请按当前资料重新写稿。');
    const script = storyboard ?? composeStoryboardFromCopy((activeTemplate.order || [0,1,2]).map(i => lines?.[i] || '').join(''));
    templateCopyDraft = {
      context, storyboard: script, text: extractQuickCopyText(script),
      ...(visualCue ? { visualCue } : {}),
      ...(Array.isArray(shotDirections) && shotDirections.length ? { shotDirections } : {}),
    };
    renderQuickCopyEditor();
    await saveTemplateCopy();
    return;
  }
  setLines(storyboard ?? lines);
  await json('/studio/draft/copy', { idea: userIdea, storyboard: $('studio-storyboard').value }, 'PUT');
}

function validateQuickBasics(requirePhotos = true) {
  const shopName = ($('quick-shop-name')?.value || '').trim();
  const dishName = ($('quick-dish-name')?.value || '').trim();
  const userIdea = ($('quick-idea')?.value || '').trim();
  if (requirePhotos) {
    if (!catalog.environment.some(asset => !excludedAssets.has(asset.id))) {
      setQuickCardCollapsed('quick-photos-card', false);
      message('请先上传至少 1 张门店环境照。');
      $('quick-env-album')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return null;
    }
    if (!product.photos.some(asset => !excludedAssets.has(asset.id))) {
      setQuickCardCollapsed('quick-photos-card', false);
      message('请先上传至少 1 张主推菜品或产品照。');
      $('quick-prod-album')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return null;
    }
    if (activeTemplate?.id && (!quickPhoto('environment') || !quickPhoto('product'))) {
      setQuickCardCollapsed('quick-photos-card', false);
      message('请选定本条视频使用的一张环境照和一张产品照。');
      $(!quickPhoto('environment') ? 'quick-env-photo' : 'quick-prod-photo').focus();
      return null;
    }
  }
  if (!shopName) {
    setQuickCardCollapsed('quick-info-card', false);
    message('请填写门店名称。');
    $('quick-shop-name')?.focus();
    return null;
  }
  if (!dishName) {
    setQuickCardCollapsed('quick-info-card', false);
    message('请填写主推菜品或产品名称。');
    $('quick-dish-name')?.focus();
    return null;
  }
  const avatar = catalog.avatars.find(item => item.id === avatarId && !excludedAssets.has(item.id));
  if (activeTemplate?.presenterRemix && !avatar) {
    setQuickCardCollapsed('quick-ai-card', false);
    message('请为这条讲解视频选择出镜人物。');
    $('quick-avatar-list').querySelector('button')?.focus();
    return null;
  }
  if (requirePhotos && activeTemplate?.id && avatar?.requiresPortraitConsent && !$('quick-portrait-consent').checked) {
    setQuickCardCollapsed('quick-ai-card', false);
    message('使用这张人物照片前，请确认已取得肖像授权。');
    $('quick-portrait-consent').focus();
    return null;
  }
  return { shopName, dishName, userIdea };
}

function quickPreviewOrRewrite(button, forceRewrite) {
  const info = validateQuickBasics(false);
  if (!info) return;
  const selectedAvatar = avatarId
    ? catalog.avatars.find(item => item.id === avatarId && !excludedAssets.has(item.id))
    : null;
  const avatarMode = selectedAvatar ? 'custom' : 'none';
  return act(async () => {
    await persistQuickBasics(info.shopName, info.dishName, info.userIdea);
    await generateQuickScript(info.shopName, info.dishName, info.userIdea, avatarMode, forceRewrite);
    updateSummary();
    $('quick-script-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, button);
}

function quickGenerate(button) {
  const info = validateQuickBasics(true);
  if (!info) return;
  const selectedAvatar = avatarId
    ? catalog.avatars.find(item => item.id === avatarId && !excludedAssets.has(item.id))
    : null;
  const avatarMode = selectedAvatar ? 'custom' : 'none';
  return act(async () => {
    await persistQuickBasics(info.shopName, info.dishName, info.userIdea);
    avatarId = selectedAvatar ? selectedAvatar.id : '';
    const voice = activeTemplate?.voice || $('voice').value || 'natural';
    $('voice').value = voice;
    $('language').value = $('language').value || 'zh';
    await json('/studio/draft/avatar', { avatarId, avatarMode, language: $('language').value }, 'PUT');
    await saveSettings(activeTemplate, voice);
    renderAvatars();

    const plan = quickPlan();
    const canSubmit = android.connected() || android.previewMode || android.apimartActive;
    if (!activeTemplate?.id || !canSubmit || (android?.previewMode && !android?.apimartActive && !currentTemplateCopy()?.text.trim())) {
      await generateQuickScript(info.shopName, info.dishName, info.userIdea, avatarMode, false);
    }
    $('approved').checked = true;
    updateSummary();
    if (canSubmit) {
      const scopedCopy = activeTemplate?.id ? currentTemplateCopy() : null;
      const job = await json('/jobs', {
        productId: product.id, avatarId, avatarMode, language: $('language').value,
        ...(activeTemplate?.id ? {
          shop: info.shopName, dish: info.dishName, detail: info.userIdea, ...quickStoreDetails(info.shopName),
          environmentId: quickPhoto('environment').id, productPhotoId: quickPhoto('product').id,
          presenterCopy: scopedCopy?.text || '', portraitConsent: selectedAvatar?.requiresPortraitConsent === true && $('quick-portrait-consent').checked,
          ...(scopedCopy?.visualCue ? { visualCue: scopedCopy.visualCue } : {}),
          ...(scopedCopy?.shotDirections?.length ? { shotDirections: scopedCopy.shotDirections } : {}),
        } : {}),
        ...(plan ? { duration: plan.duration, ...(scopedCopy?.storyboard ? { storyboard: scopedCopy.storyboard } : {}) }
          : { storyboard: activeTemplate?.id ? scopedCopy?.storyboard || '' : $('studio-storyboard').value.trim() }),
        aspectRatio: plan?.aspectRatio || $('output-ratio').value,
        templateId: activeTemplate?.id || '', voice: $('voice').value, accent: $('accent').value,
        videoModel: $('video-model').value,
      });
      openJob(job.id);
    } else {
      const quickNote = $('quick-ai-note');
      if (quickNote) {
        quickNote.textContent = selectedAvatar
          ? `已按「${selectedAvatar.name}」生成口播台词，登录后即可合成视频`
          : '已生成无人物纯实拍台词，登录后即可合成视频';
        quickNote.classList.add('success');
        quickNote.hidden = false;
      }
      $('quick-script-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, button);
}

function initQuickStudio() {
  if (!android || !$('quick-studio')) return;
  document.querySelectorAll('#quick-studio .studio-card-head').forEach(head => {
    head.onclick = event => {
      const btn = event.target.closest('button');
      if (btn && !btn.classList.contains('studio-collapse-btn')) return;
      const card = head.closest('.studio-card');
      if (!card) return;
      setQuickCardCollapsed(card.id, !card.classList.contains('is-collapsed'));
    };
  });
  $('quick-change-template').onclick = () => { if (!busy && loaded) show('templates'); };
  $('quick-use-footage').onclick = () => { if (!busy) { useOwnFootage = true; go(0); } };
  $('fixed-back-to-studio').onclick = () => { if (!busy) { useOwnFootage = false; go(0); } };
  for (const [prefix,kind] of [['env','environment'],['prod','product']]) {
    $('quick-' + prefix + '-photo').onchange = event => {
      quickPhotoIds[kind] = event.target.value;
      syncQuickStudio();
      json('/studio/draft/assets', { quickPhotoIds }, 'PUT').catch(error => message(error.message));
    };
  }
  const pickPresetBtn = $('quick-pick-preset');
  const presetDialog = $('quick-preset-dialog');
  if (pickPresetBtn && presetDialog) {
    $('quick-preset-close').onclick = () => presetDialog.close();
    $('quick-preset-manage').onclick = () => {
      presetDialog.close();
      if (window.StellarAccountAssets) window.StellarAccountAssets.openStore();
    };
    pickPresetBtn.onclick = async () => {
      if (busy) return;
      try {
        const latest = await api('/studio');
        catalog.store = latest.store;
        catalog.activeStoreId = latest.activeStoreId;
        catalog.storePresets = latest.storePresets || [];
        catalog.products = latest.products || [];
        catalog.environment = latest.environment || [];
      } catch { /* use cached catalog */ }
      renderQuickPresetDialog();
      if (!presetDialog.open) presetDialog.showModal();
    };
  }
  $('quick-env-album').onclick = () => { if (!busy) $('environment-files').click(); };
  $('quick-env-camera').onclick = () => { if (!busy) $('camera-files').click(); };
  $('quick-prod-album').onclick = () => { if (!busy) $('product-files').click(); };
  $('quick-prod-camera').onclick = () => { if (!busy) $('product-camera-files').click(); };
  if ($('quick-prod-ai')) {
    $('quick-prod-ai').onclick = () => {
      if (busy) return;
      if (window.StellarAccountAssets?.openCurrentProductAi) window.StellarAccountAssets.openCurrentProductAi();
    };
  }
  if ($('quick-voice')) {
    $('quick-voice').onchange = () => {
      $('voice').value = $('quick-voice').value;
      invalidateApproval();
      void saveSettings(activeTemplate, $('voice').value);
    };
  }
  if ($('quick-accent')) {
    $('quick-accent').onchange = () => {
      $('accent').value = $('quick-accent').value;
      invalidateApproval();
      void saveSettings(activeTemplate, $('voice').value);
    };
  }
  if ($('quick-voice-preview')) {
    $('quick-voice-preview').onclick = () => { void playVoicePreview($('quick-voice-preview')); };
  }
  document.querySelectorAll('[data-host-scope]').forEach(btn => {
    btn.onclick = () => {
      if (busy) return;
      quickHostScope = btn.dataset.hostScope;
      renderQuickAvatars();
    };
  });
  $('quick-rewrite-script').onclick = () => quickPreviewOrRewrite($('quick-rewrite-script'), true);
  $('quick-copy-input').oninput = event => {
    const text = event.target.value;
    const storyboard = $('studio-storyboard');
    if (activeTemplate?.id) {
      const prev = currentTemplateCopy();
      let composed = prev?.storyboard || '';
      if (!text.trim()) {
        composed = '';
      } else {
        try { composed = composeStoryboardFromCopy(text, composed); } catch {}
      }
      templateCopyDraft = {
        ...(prev?.visualCue ? { visualCue: prev.visualCue } : {}),
        ...(prev?.shotDirections ? { shotDirections: prev.shotDirections } : {}),
        context: quickCopyContext(), text, storyboard: composed,
      };
    } else if (!text.trim()) {
      storyboard.value = '';
    } else {
      try { storyboard.value = composeStoryboardFromCopy(text, storyboard.value); } catch {}
    }
    const counter = $('quick-copy-count');
    if (counter) counter.textContent = `${text.length} / 192`;
    syncQuickCopyBudget(text);
    const rewriteBtn = $('quick-rewrite-script');
    if (rewriteBtn && !busy) rewriteBtn.textContent = quickRewriteLabel(Boolean(text.trim()));
    updateQuickSummaries();
    invalidateApproval();
  };
  $('quick-copy-input').onchange = () => {
    (activeTemplate?.id ? saveTemplateCopy() : json('/studio/draft/copy', { idea: $('idea').value, storyboard: $('studio-storyboard').value }, 'PUT'))
      .catch(error => message(error.message));
  };
  $('quick-generate').onclick = () => quickGenerate($('quick-generate'));
  $('quick-upload-portrait').onclick = () => {
    if (busy) return;
    if (window.StellarAccountAssets?.openHosts) {
      window.StellarAccountAssets.openHosts();
    }
  };
  let quickBasicsSaveTimer = null;
  const scheduleQuickBasicsSave = () => {
    clearTimeout(quickBasicsSaveTimer);
    quickBasicsSaveTimer = setTimeout(() => {
      const shopName = $('quick-shop-name').value.trim();
      const dishName = $('quick-dish-name').value.trim();
      const userIdea = $('quick-idea').value.trim();
      void persistQuickBasics(shopName, dishName, userIdea).catch(() => {});
    }, 400);
  };
  $('quick-shop-name').oninput = event => {
    $('store-form').elements.namedItem('name').value = event.target.value;
    invalidateApproval();
    syncQuickStudio();
    scheduleQuickBasicsSave();
  };
  $('quick-dish-name').oninput = event => {
    $('product-form').elements.namedItem('name').value = event.target.value;
    invalidateApproval();
    syncQuickStudio();
    scheduleQuickBasicsSave();
  };
  $('quick-idea').oninput = event => {
    $('idea').value = event.target.value;
    invalidateApproval();
    if (activeTemplate?.id) syncQuickStudio();
    scheduleQuickBasicsSave();
  };
  document.querySelectorAll('[data-quick-ratio]').forEach(btn => {
    btn.onclick = () => {
      if (busy || quickPlan()) return;
      $('output-ratio').value = btn.dataset.quickRatio;
      syncQuickStudio();
      json('/studio/draft/output', { aspectRatio: $('output-ratio').value }, 'PUT').catch(error => message(error.message));
    };
  });
}

let refreshAssetSheets = null;

function createSvgIcon(markup) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.innerHTML = markup;
  return svg;
}

function renderQuickPresetDialog() {
  const body = $('quick-preset-body');
  if (!body) return;
  body.replaceChildren();

  const storePresets = (catalog.storePresets && catalog.storePresets.length)
    ? catalog.storePresets
    : (catalog.store?.name ? [{ id: '__active__', ...catalog.store, environment: catalog.environment || [] }] : []);
  const products = catalog.products || [];

  const combos = [];
  const coveredProducts = new Set();
  for (const preset of storePresets) {
    const bound = products.filter(item => item.storeId === preset.id || (storePresets.length === 1 && !item.storeId));
    if (bound.length) {
      for (const prod of bound) {
        coveredProducts.add(prod.id);
        combos.push({ preset, prod });
      }
    } else {
      combos.push({ preset, prod: null });
    }
  }
  for (const prod of products) {
    if (!coveredProducts.has(prod.id)) combos.push({ preset: null, prod });
  }

  if (!combos.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = '还没有保存过门店预设，点下方按钮先去「门店资料」保存一份，下次制作直接一次带入。';
    body.append(empty);
    return;
  }

  const list = document.createElement('div');
  list.className = 'preset-pick-list';

  for (const { preset, prod } of combos) {
    const sameStore = !preset || preset.id === '__active__' || (preset.id === catalog.activeStoreId && catalog.store?.name === preset.name);
    const sameProd = !prod || prod.id === product.id;
    const isCurrent = Boolean((preset || prod) && sameStore && sameProd);

    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'preset-pick-card' + (isCurrent ? ' is-current' : '');

    const thumb = document.createElement('div');
    thumb.className = 'preset-pick-thumb';
    const previewUrl = prod?.photos?.[0]?.url || preset?.environment?.[0]?.url;
    if (previewUrl) {
      const img = document.createElement('img');
      img.src = mediaPath(previewUrl);
      img.alt = '';
      thumb.append(img);
    } else {
      thumb.append(createSvgIcon('<path d="M4 9.5 5.5 5h13L20 9.5a2.5 2.5 0 0 1-4 .8 2.5 2.5 0 0 1-4 0 2.5 2.5 0 0 1-4 0 2.5 2.5 0 0 1-4-.8Z"/><path d="M5.5 10.5V19h13v-8.5"/>'));
    }

    const copy = document.createElement('div');
    copy.className = 'preset-pick-copy';
    const title = document.createElement('strong');
    title.textContent = preset && prod
      ? `${preset.name || '门店'} · ${prod.name || '菜品'}`
      : (preset ? (preset.name || '未命名门店') : (prod.name || '未命名菜品'));

    const sub = document.createElement('small');
    const envCount = (preset?.environment || []).length;
    const prodPhotoCount = (prod?.photos || []).length;
    sub.textContent = [
      preset ? (envCount ? `${envCount} 张门店图` : '暂无门店图') : '',
      prod ? (prodPhotoCount ? `${prodPhotoCount} 张产品图` : '暂无产品图') : '',
      preset?.address,
      prod?.detail || preset?.intro,
    ].filter(Boolean).join(' · ');
    copy.append(title, sub);

    const badge = document.createElement('span');
    badge.className = 'preset-pick-badge';
    badge.textContent = isCurrent ? '当前已选' : '一键带入';

    card.append(thumb, copy, badge);
    card.onclick = async () => {
      try {
        if (preset) {
          if (preset.id !== '__active__' && window.StellarAccountAssets?.selectStorePreset) {
            await window.StellarAccountAssets.selectStorePreset(preset.id);
          } else {
            $('store-form').elements.namedItem('name').value = preset.name || '';
            $('store-form').elements.namedItem('address').value = preset.address || '';
            $('store-form').elements.namedItem('intro').value = preset.intro || '';
          }
        }
        if (prod) {
          selectProduct(prod);
          await json('/studio/draft/product', { productId: prod.id }, 'PUT');
        } else {
          selectProduct(null);
          await json('/studio/draft/product', { productId: '' }, 'PUT');
        }
        const tip = prod?.detail || preset?.intro || '';
        $('idea').value = tip;
        invalidateApproval();
        syncQuickStudio();
        const hasEnv = catalog.environment.some(asset => !excludedAssets.has(asset.id));
        const hasProd = product.photos.some(asset => !excludedAssets.has(asset.id));
        const hasStore = Boolean(($('store-form').elements.namedItem('name')?.value || '').trim());
        const hasDish = Boolean(($('product-form').elements.namedItem('name')?.value || '').trim());
        if (hasStore && hasDish) setQuickCardCollapsed('quick-info-card', true);
        if (hasEnv && hasProd) setQuickCardCollapsed('quick-photos-card', true);
        $('quick-preset-dialog')?.close();
      } catch (error) { message(error.message); }
    };
    list.append(card);
  }

  body.append(list);
}

let openPhotoLightbox = null;

function initAccountAssetLibraries() {
  const storeSheet = $('android-store-sheet');
  const hostsSheet = $('android-hosts-sheet');
  const hostEditDialog = $('android-host-edit-dialog');
  if (!android || !storeSheet || !hostsSheet) return;

  const storeBrowse = $('products-browse-view');
  const storeEditor = $('store-editor-view');
  const storeEditorTitle = $('store-editor-title');
  const storesSummary = $('stores-sheet-summary');
  const storesListEl = $('account-stores-list');
  const storeForm = $('sheet-store-form');
  const storeNameInput = $('sheet-store-name');
  const storeAddressInput = $('sheet-store-address');
  const storeIntroInput = $('sheet-store-intro');
  const storeStatus = $('sheet-store-status');
  const envCountEl = $('sheet-env-count');
  const envFilm = $('sheet-env-film');
  const envFiles = $('sheet-env-files');
  const envCamera = $('sheet-env-camera');

  const prodList = $('account-products-list');
  const prodSummary = $('products-sheet-summary');
  const prodBrowse = $('products-browse-view');
  const prodEditor = $('products-editor-view');
  const prodStoreBadge = $('sheet-product-store-badge');
  const prodFilm = $('sheet-product-film');
  const prodStatus = $('sheet-product-status');
  const prodNameInput = $('sheet-product-name');
  const prodDetailInput = $('sheet-product-detail');
  const prodPhotoCount = $('sheet-product-photo-count');
  const prodFiles = $('sheet-product-files');
  const prodCamera = $('sheet-product-camera');

  const hostsBadge = $('hosts-sheet-badge');
  const hostsGrid = $('account-hosts-grid');
  const hostAuthCheck = $('sheet-host-authorized');
  const hostFileInput = $('sheet-host-file');
  const hostPromptInput = $('sheet-host-prompt');
  const hostStatus = $('sheet-host-status');
  const hostAiHint = $('sheet-host-ai-hint');
  const hostDock = $('hosts-action-dock');
  const hostDockThumb = $('hosts-dock-thumb');
  const hostDockName = $('hosts-dock-name');

  let editStore = { id: '', name: '', address: '', intro: '', photos: [], draftProducts: [] };
  let editProduct = { id: '', draftIndex: -1, name: '', detail: '', photos: [], storeId: '' };
  let creatorTab = 'upload';
  let sheetHostSelectedId = '';
  let editingHostId = '';
  const pendingHosts = [];

  const ownAvatars = () => catalog.avatars.filter(avatar => !avatar.id.startsWith('host-'));

  function setBoxStatus(node, text = '', isError = false) {
    if (!node) return;
    node.textContent = text;
    node.hidden = !text;
    node.classList.toggle('is-error', isError);
  }

  function storeBoundProducts(storeId) {
    if (!storeId) return editStore.draftProducts || [];
    const stores = catalog.storePresets || [];
    return (catalog.products || []).filter(item => item.storeId === storeId || (stores.length <= 1 && !item.storeId));
  }

  function storePresetCountSummary() {
    const stores = catalog.storePresets || [];
    const envTotal = stores.reduce((sum, item) => sum + ((item.environment || []).length), 0) || catalog.environment.length;
    return { storesCount: stores.length, envTotal };
  }

  function syncAccountAssetCounts() {
    const envTileCount = $('asset-env-count');
    const { storesCount } = storePresetCountSummary();
    if (envTileCount) envTileCount.textContent = `${storesCount} 家门店 · ${catalog.products.length} 个产品`;
    const hostCountEl = $('asset-host-count');
    if (hostCountEl) hostCountEl.textContent = `${ownAvatars().length} 个我的形象`;
    const tplCountEl = $('asset-tpl-count');
    if (tplCountEl) tplCountEl.textContent = `${(catalog.templates || []).filter(item => item.saved).length} 个收藏模板`;
  }

  function renderStoreEditorFilm() {
    if (!envFilm) return;
    envFilm.replaceChildren();
    const envActions = $('sheet-env-actions');
    const hasEnv = editStore.photos.length > 0;
    if (envActions) envActions.classList.toggle('has-photos', hasEnv);
    if (envCountEl) {
      envCountEl.textContent = hasEnv ? `${editStore.photos.length} / 6 张` : '0 张';
      envCountEl.classList.toggle('is-ready', hasEnv);
    }
    if (!hasEnv) {
      const emptyHint = document.createElement('p');
      emptyHint.className = 'store-empty-inline';
      emptyHint.textContent = '暂无门店参考图，可从下方相册添加或拍照';
      envFilm.append(emptyHint);
      return;
    }
    for (const photo of editStore.photos) {
      const card = document.createElement('div');
      card.className = 'shot';
      const img = document.createElement('img');
      img.src = mediaPath(photo.url);
      img.alt = '';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'remove';
      del.setAttribute('aria-label', '移出门店参考图');
      del.textContent = '×';
      del.onclick = () => {
        editStore.photos = editStore.photos.filter(item => item.id !== photo.id);
        renderStoreEditorFilm();
      };
      card.append(img, del);
      envFilm.append(card);
    }
  }

  function openStoreEditor(preset = null) {
    editStore = preset
      ? {
          id: preset.id || '',
          name: preset.name || '',
          address: preset.address || '',
          intro: preset.intro || '',
          photos: (preset.environment || []).slice(),
          draftProducts: [],
        }
      : { id: '', name: '', address: '', intro: '', photos: [], draftProducts: [] };
    if (storeEditorTitle) storeEditorTitle.textContent = preset ? '编辑门店' : '添加门店';
    if ($('sheet-store-delete')) $('sheet-store-delete').hidden = !preset?.id;
    if (storeNameInput) storeNameInput.value = editStore.name;
    if (storeAddressInput) storeAddressInput.value = editStore.address;
    if (storeIntroInput) storeIntroInput.value = editStore.intro;
    setBoxStatus(storeStatus);
    renderStoreEditorFilm();
    renderSheetProducts();
    if (prodEditor) prodEditor.hidden = true;
    if (storeBrowse) storeBrowse.hidden = true;
    if (storeEditor) storeEditor.hidden = false;
  }

  function closeStoreEditor() {
    if (storeEditor) storeEditor.hidden = true;
    if (storeBrowse) storeBrowse.hidden = false;
    setBoxStatus(storeStatus);
  }

  async function deleteStorePreset(preset) {
    if (!preset?.id) return false;
    const boundCount = storeBoundProducts(preset.id).length;
    const msg = boundCount
      ? `确定删除门店「${preset.name || '未命名门店'}」及其绑定的 ${boundCount} 个产品吗？`
      : `确定删除门店「${preset.name || '未命名门店'}」吗？`;
    if (!window.confirm(msg)) return false;
    await api('/studio/store-presets/' + preset.id, { method: 'DELETE' });
    catalog = await api('/studio');
    const draftProductId = catalog.draft?.productId || '';
    selectProduct(catalog.products.find(row => row.id === draftProductId) || catalog.products[0] || null);
    inputs($('store-form'), catalog.store || { name: '', address: '', intro: '' });
    photoStrip('environment', catalog.environment || []);
    invalidateApproval();
    syncQuickStudio();
    renderSheetStores();
    syncAccountAssetCounts();
    return true;
  }

  function renderSheetStores() {
    if (!storesListEl) return;
    const rows = catalog.storePresets || [];
    if (storesSummary) storesSummary.textContent = `${rows.length} 家`;
    storesListEl.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'store-empty-inline';
      empty.textContent = '暂无门店资料，点击右上角「＋ 添加门店」填写信息、图片和产品';
      storesListEl.append(empty);
      return;
    }
    for (const preset of rows) {
      const photos = preset.environment || [];
      const boundProducts = storeBoundProducts(preset.id);
      const coverUrl = photos[0]?.url || boundProducts.find(item => item.photos?.[0]?.url)?.photos?.[0]?.url || '';

      const card = document.createElement('article');
      card.className = 'asset-product-card';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.onclick = () => openStoreEditor(preset);
      card.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openStoreEditor(preset);
        }
      };

      const thumb = document.createElement('div');
      thumb.className = 'asset-product-thumb';
      if (coverUrl) {
        const img = document.createElement('img');
        img.src = mediaPath(coverUrl);
        img.alt = '';
        thumb.append(img);
      } else {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.innerHTML = '<path d="M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9.5Z"/><path d="M9 21v-6h6v6"/>';
        thumb.append(svg);
      }

      const copy = document.createElement('div');
      copy.className = 'asset-product-copy';

      const titleRow = document.createElement('div');
      titleRow.className = 'asset-product-title-row';
      const title = document.createElement('strong');
      title.textContent = preset.name || '未命名门店';
      titleRow.append(title);

      const detail = document.createElement('p');
      detail.className = 'asset-product-detail';
      detail.textContent = [preset.address, preset.intro].filter(Boolean).join(' · ') || '暂未填写商圈或门店特色';
      copy.append(titleRow, detail);

      const metaRow = document.createElement('div');
      metaRow.className = 'store-bound-chips';
      for (const bp of boundProducts.slice(0, 2)) {
        const chip = document.createElement('span');
        chip.className = 'store-bound-chip';
        chip.textContent = bp.name || '未命名产品';
        metaRow.append(chip);
      }
      if (boundProducts.length > 2) {
        const more = document.createElement('span');
        more.className = 'store-bound-chip';
        more.textContent = `+${boundProducts.length - 2}`;
        metaRow.append(more);
      }
      const metaText = document.createElement('span');
      metaText.className = 'store-meta-text';
      metaText.textContent = photos.length
        ? `${photos.length}张门店图`
        : (!boundProducts.length ? '暂未加产品' : '');
      if (metaText.textContent) metaRow.append(metaText);
      if (metaRow.childNodes.length) copy.append(metaRow);

      const chevron = document.createElement('span');
      chevron.className = 'asset-card-chevron';
      chevron.setAttribute('aria-hidden', 'true');
      chevron.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';

      card.append(thumb, copy, chevron);
      storesListEl.append(card);
    }
  }

  function buildEmptyCard(iconPath, title, desc, ctaLabel, onClick) {
    const card = document.createElement('div');
    card.className = 'asset-empty-card';
    const iconWrap = document.createElement('span');
    iconWrap.className = 'asset-empty-icon';
    iconWrap.setAttribute('aria-hidden', 'true');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.innerHTML = iconPath;
    iconWrap.append(svg);
    const strong = document.createElement('strong');
    strong.textContent = title;
    const p = document.createElement('p');
    p.textContent = desc;
    card.append(iconWrap, strong, p);
    if (ctaLabel && onClick) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'primary';
      btn.textContent = ctaLabel;
      btn.onclick = onClick;
      card.append(btn);
    }
    return card;
  }

  function renderProductEditorFilm() {
    prodFilm.replaceChildren();
    prodPhotoCount.textContent = editProduct.photos.length ? `${editProduct.photos.length} / 6 张实拍` : '建议 1-3 张';
    if (!editProduct.photos.length) {
      const emptyHint = document.createElement('p');
      emptyHint.className = 'hint';
      emptyHint.textContent = '还没有添加实拍图，可从下方相册选图或拍照。';
      prodFilm.append(emptyHint);
      return;
    }
    for (const photo of editProduct.photos) {
      const card = document.createElement('div');
      card.className = 'shot';
      const img = document.createElement('img');
      img.src = mediaPath(photo.url);
      img.alt = '';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'remove';
      del.setAttribute('aria-label', '移出照片');
      del.textContent = '×';
      del.onclick = () => {
        editProduct.photos = editProduct.photos.filter(item => item.id !== photo.id);
        renderProductEditorFilm();
      };
      card.append(img, del);
      prodFilm.append(card);
    }
  }

  function openProductEditor(row = null) {
    editProduct = row
      ? {
          id: row.id || '',
          draftIndex: row._draftIndex ?? -1,
          name: row.name || '',
          detail: row.detail || '',
          photos: (row.photos || []).slice(),
          storeId: editStore.id || row.storeId || '',
        }
      : { id: '', draftIndex: -1, name: '', detail: '', photos: [], storeId: editStore.id || '' };
    $('products-editor-title').textContent = row ? '编辑产品' : '添加产品';
    if ($('sheet-product-delete')) $('sheet-product-delete').hidden = !row?.id && !(row?._draftIndex >= 0);
    if (prodStoreBadge) {
      const storeLabel = (storeNameInput?.value.trim() || editStore.name || '当前新门店');
      prodStoreBadge.textContent = storeLabel;
      prodStoreBadge.hidden = !storeLabel;
    }
    prodNameInput.value = editProduct.name;
    prodDetailInput.value = editProduct.detail;
    if ($('sheet-product-ai-prompt')) $('sheet-product-ai-prompt').value = editProduct.name ? `${editProduct.name}${editProduct.detail ? '，' + editProduct.detail : ''}` : '';
    setBoxStatus($('sheet-product-ai-status'));
    setBoxStatus(prodStatus);
    renderProductEditorFilm();
    if (storeEditor) storeEditor.hidden = true;
    prodBrowse.hidden = true;
    prodEditor.hidden = false;
  }

  function closeProductEditor(returnToBrowse = false) {
    prodEditor.hidden = true;
    if (returnToBrowse) {
      if (storeEditor) storeEditor.hidden = true;
      prodBrowse.hidden = false;
    } else if (storeEditor) {
      storeEditor.hidden = false;
    }
    setBoxStatus(prodStatus);
  }

  async function deleteProductRow(row) {
    if (!editStore.id && row?._draftIndex >= 0) {
      if (!window.confirm(`确定删除产品「${row.name || '未命名产品'}」吗？`)) return false;
      editStore.draftProducts.splice(row._draftIndex, 1);
      renderSheetProducts();
      return true;
    }
    if (!row?.id) return false;
    if (!window.confirm(`确定删除产品「${row.name || '未命名产品'}」吗？`)) return false;
    await api('/studio/products/' + row.id, { method: 'DELETE' });
    catalog.products = (catalog.products || []).filter(item => item.id !== row.id);
    if (product.id === row.id) selectProduct(catalog.products[0] || null);
    else renderProducts();
    syncQuickStudio();
    syncAccountAssetCounts();
    renderSheetProducts();
    renderSheetStores();
    return true;
  }

  function renderSheetProducts() {
    const rawRows = editStore.id ? storeBoundProducts(editStore.id) : (editStore.draftProducts || []);
    const rows = rawRows.map((item, idx) => (editStore.id ? item : { ...item, _draftIndex: idx }));
    prodSummary.textContent = `${rows.length} 个`;
    prodList.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'store-empty-inline';
      empty.textContent = '这家门店还没有产品，点右上角「＋ 添加产品」立即绑定';
      prodList.append(empty);
      return;
    }
    for (const row of rows) {
      const card = document.createElement('article');
      card.className = 'asset-product-card';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.onclick = () => openProductEditor(row);
      card.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openProductEditor(row);
        }
      };

      const thumb = document.createElement('div');
      thumb.className = 'asset-product-thumb';
      if (row.photos?.[0]?.url) {
        const img = document.createElement('img');
        img.src = mediaPath(row.photos[0].url);
        img.alt = '';
        thumb.append(img);
      } else {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.innerHTML = '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="M12 12 20 7.5M12 12v9M12 12 4 7.5"/>';
        thumb.append(svg);
      }

      const copy = document.createElement('div');
      copy.className = 'asset-product-copy';

      const titleRow = document.createElement('div');
      titleRow.className = 'asset-product-title-row';
      const title = document.createElement('strong');
      title.textContent = row.name || '未命名产品';
      titleRow.append(title);

      const detail = document.createElement('p');
      detail.className = 'asset-product-detail';
      detail.textContent = row.detail || '未填写卖点，点编辑完善后生成口播更精准';

      const metaText = document.createElement('span');
      metaText.className = 'store-meta-text';
      metaText.textContent = row.photos?.length ? `${row.photos.length}张实拍图` : '暂无实拍图';
      copy.append(titleRow, detail, metaText);

      const chevron = document.createElement('span');
      chevron.className = 'asset-card-chevron';
      chevron.setAttribute('aria-hidden', 'true');
      chevron.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';

      card.append(thumb, copy, chevron);
      prodList.append(card);
    }
  }

  async function uploadSheetEnvPhotos(fileList, trigger) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (editStore.photos.length + files.length > 6) {
      return setBoxStatus(storeStatus, '门店环境图最多保存 6 张。', true);
    }
    trigger.disabled = true;
    setBoxStatus(storeStatus, '正在上传环境照…');
    try {
      for (const file of files) {
        const data = new FormData();
        data.append('image', file);
        const photo = await api('/assets?kind=environment&stage=1', { method: 'POST', body: data });
        editStore.photos.push(photo);
      }
      renderStoreEditorFilm();
      setBoxStatus(storeStatus);
    } catch (error) {
      setBoxStatus(storeStatus, error.message, true);
    } finally {
      trigger.disabled = false;
    }
  }

  async function uploadSheetProductPhotos(fileList, trigger) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (editProduct.photos.length + files.length > 6) {
      return setBoxStatus(prodStatus, '每份菜品最多上传 6 张实拍照片。', true);
    }
    trigger.disabled = true;
    setBoxStatus(prodStatus, '正在保存产品照片…');
    try {
      for (const file of files) {
        const data = new FormData();
        data.append('image', file);
        const photo = await api('/assets?kind=product', { method: 'POST', body: data });
        editProduct.photos.push(photo);
      }
      renderProductEditorFilm();
      setBoxStatus(prodStatus);
    } catch (error) {
      setBoxStatus(prodStatus, error.message, true);
    } finally {
      trigger.disabled = false;
    }
  }

  $('store-sheet-close').onclick = () => {
    closeProductEditor(true);
    closeStoreEditor();
    storeSheet.close();
    syncAccountAssetCounts();
  };
  if ($('stores-sheet-add')) $('stores-sheet-add').onclick = () => openStoreEditor(null);
  if ($('store-editor-cancel')) $('store-editor-cancel').onclick = closeStoreEditor;
  if ($('sheet-store-delete')) {
    $('sheet-store-delete').onclick = async () => {
      try {
        if (await deleteStorePreset(editStore)) closeStoreEditor();
      } catch (error) { setBoxStatus(storeStatus, error.message, true); }
    };
  }
  if ($('sheet-product-delete')) {
    $('sheet-product-delete').onclick = async () => {
      try {
        if (await deleteProductRow(editProduct)) closeProductEditor(false);
      } catch (error) { setBoxStatus(prodStatus, error.message, true); }
    };
  }
  if (storeForm) {
    storeForm.onsubmit = async event => {
      event.preventDefault();
      const saveBtn = $('sheet-store-save');
      saveBtn.disabled = true;
      setBoxStatus(storeStatus, '正在保存门店信息…');
      try {
        const nextStore = {
          name: storeNameInput.value.trim(),
          address: storeAddressInput.value.trim(),
          intro: storeIntroInput.value.trim(),
        };
        if (!nextStore.name) throw new Error('请先填写门店名称。');
        const shouldSelect = !catalog.activeStoreId || editStore.id === catalog.activeStoreId;
        const savedStore = await json('/studio/store-presets', {
          ...(editStore.id ? { id: editStore.id } : {}),
          ...nextStore,
          environmentIds: editStore.photos.map(photo => photo.id),
          select: shouldSelect,
        });
        const savedStoreId = savedStore?.preset?.id || editStore.id;
        if (!editStore.id && editStore.draftProducts.length && savedStoreId) {
          for (let i = 0; i < editStore.draftProducts.length; i += 1) {
            const dp = editStore.draftProducts[i];
            await json('/studio/products', {
              name: dp.name,
              detail: dp.detail,
              photos: (dp.photos || []).map(photo => photo.id),
              storeId: savedStoreId,
              select: shouldSelect && i === 0,
            });
          }
        }
        catalog = await api('/studio');
        const draftProductId = catalog.draft?.productId || '';
        selectProduct(catalog.products.find(row => row.id === draftProductId) || catalog.products[0] || null);
        inputs($('store-form'), catalog.store || { name: '', address: '', intro: '' });
        photoStrip('environment', catalog.environment || []);
        invalidateApproval();
        renderSheetStores();
        syncQuickStudio();
        syncAccountAssetCounts();
        closeStoreEditor();
      } catch (error) {
        setBoxStatus(storeStatus, error.message, true);
      } finally {
        saveBtn.disabled = false;
      }
    };
  }
  $('sheet-env-album').onclick = () => envFiles.click();
  $('sheet-env-cam-btn').onclick = () => envCamera.click();
  envFiles.onchange = e => { const list = e.target.files; uploadSheetEnvPhotos(list, $('sheet-env-album')); e.target.value = ''; };
  envCamera.onchange = e => { const list = e.target.files; uploadSheetEnvPhotos(list, $('sheet-env-cam-btn')); e.target.value = ''; };

  $('products-sheet-add').onclick = () => openProductEditor(null);
  $('products-editor-cancel').onclick = () => closeProductEditor(false);
  $('sheet-product-album').onclick = () => prodFiles.click();
  $('sheet-product-cam-btn').onclick = () => prodCamera.click();
  prodFiles.onchange = e => { const list = e.target.files; uploadSheetProductPhotos(list, $('sheet-product-album')); e.target.value = ''; };
  prodCamera.onchange = e => { const list = e.target.files; uploadSheetProductPhotos(list, $('sheet-product-cam-btn')); e.target.value = ''; };
  if ($('sheet-product-optimize')) {
    $('sheet-product-optimize').onclick = async () => {
      const promptInput = $('sheet-product-ai-prompt');
      const aiStatus = $('sheet-product-ai-status');
      const desc = promptInput?.value.trim() || [prodNameInput.value.trim(), prodDetailInput.value.trim()].filter(Boolean).join('，');
      if (!desc) return setBoxStatus(aiStatus, '请先输入菜品或产品描述。', true);
      const btn = $('sheet-product-optimize');
      btn.disabled = true;
      setBoxStatus(aiStatus, '正在润色商品绘图描述…');
      try {
        const result = await json('/android/product-prompt', { description: desc });
        if (result?.prompt) promptInput.value = result.prompt;
        setBoxStatus(aiStatus, '描述已优化，点击「生成产品图」即可生成。');
      } catch (error) {
        setBoxStatus(aiStatus, error.message, true);
      } finally {
        btn.disabled = false;
      }
    };
  }
  if ($('sheet-product-generate')) {
    $('sheet-product-generate').onclick = async () => {
      const promptInput = $('sheet-product-ai-prompt');
      const aiStatus = $('sheet-product-ai-status');
      const prompt = promptInput?.value.trim() || [prodNameInput.value.trim(), prodDetailInput.value.trim()].filter(Boolean).join('，');
      if (!prompt) return setBoxStatus(aiStatus, '请先输入菜品描述或点润色。', true);
      if (!catalog.imageAI) return setBoxStatus(aiStatus, '请先在「我的」登录/开通出片服务后使用 AI 生图。', true);
      if (editProduct.photos.length >= 6) return setBoxStatus(aiStatus, '每份产品最多保存 6 张图，请先移除一张。', true);
      const btn = $('sheet-product-generate');
      btn.disabled = true;
      setBoxStatus(aiStatus, 'AI 正在生成菜品示意图，请稍候…');
      try {
        const ref = catalog.imageEditAI ? editProduct.photos.find(photo => !photo.generated) : null;
        const image = await generateAndWaitImage('product', prompt, ref?.id);
        editProduct.photos.push(image);
        renderProductEditorFilm();
        setBoxStatus(aiStatus, '已生成并加入下方产品图片，点「保存产品」即可生效。');
      } catch (error) {
        setBoxStatus(aiStatus, error.message, true);
      } finally {
        btn.disabled = false;
      }
    };
  }

  prodEditor.onsubmit = async event => {
    event.preventDefault();
    const name = prodNameInput.value.trim();
    const detail = prodDetailInput.value.trim();
    if (!name) return setBoxStatus(prodStatus, '请先填写产品或菜品名称。', true);
    if (!editStore.id) {
      const nextDraft = { name, detail, photos: editProduct.photos.slice() };
      if (editProduct.draftIndex >= 0) editStore.draftProducts[editProduct.draftIndex] = nextDraft;
      else editStore.draftProducts.push(nextDraft);
      renderSheetProducts();
      closeProductEditor(false);
      return;
    }
    const submitBtn = $('sheet-product-save');
    submitBtn.disabled = true;
    setBoxStatus(prodStatus, '正在保存…');
    try {
      const shouldSelect = (!editProduct.id && !product.id) || editProduct.id === product.id;
      const saved = await json('/studio/products', {
        ...(editProduct.id ? { id: editProduct.id } : {}),
        name,
        detail,
        photos: editProduct.photos.map(photo => photo.id),
        storeId: editStore.id,
        select: shouldSelect,
      });
      catalog.products = [saved, ...catalog.products.filter(item => item.id !== saved.id)];
      if (shouldSelect) selectProduct(saved);
      else renderProducts();
      syncQuickStudio();
      syncAccountAssetCounts();
      renderSheetProducts();
      renderSheetStores();
      closeProductEditor(false);
    } catch (error) {
      setBoxStatus(prodStatus, error.message, true);
    } finally {
      submitBtn.disabled = false;
    }
  };

  function switchCreatorTab(tab) {
    creatorTab = tab === 'ai' ? 'ai' : 'upload';
    hostsSheet.querySelectorAll('[data-host-creator-tab]').forEach(btn => {
      btn.setAttribute('aria-selected', String(btn.dataset.hostCreatorTab === creatorTab));
    });
    $('hosts-creator-upload').hidden = creatorTab !== 'upload';
    $('hosts-creator-ai').hidden = creatorTab !== 'ai';
    if (hostAiHint) hostAiHint.hidden = creatorTab !== 'ai' || Boolean(catalog.imageAI);
    setBoxStatus(hostStatus);
  }

  function syncSheetHostSelection(mine) {
    hostsGrid.querySelectorAll('.account-host-card[data-host-id]').forEach(cardEl => {
      const selected = cardEl.dataset.hostId === sheetHostSelectedId;
      cardEl.classList.toggle('is-selected', selected);
      const btn = cardEl.querySelector('.account-host-select');
      if (btn) btn.setAttribute('aria-pressed', String(selected));
      const tagEl = cardEl.querySelector('.account-host-tag');
      if (tagEl) {
        tagEl.classList.toggle('is-selected', selected);
        tagEl.hidden = !selected;
        tagEl.textContent = '✓ 已选用';
      }
    });
    const active = mine.find(item => item.id === sheetHostSelectedId);
    if (active) {
      hostDockThumb.src = mediaPath(active.url);
      hostDockName.textContent = active.name || '我的出镜形象';
      hostDock.hidden = false;
    } else {
      hostDock.hidden = true;
    }
  }

  function renderSheetHosts() {
    const mine = ownAvatars();
    if (hostsBadge) hostsBadge.textContent = `${mine.length + pendingHosts.length} 个`;
    if (sheetHostSelectedId && !mine.some(item => item.id === sheetHostSelectedId)) {
      sheetHostSelectedId = '';
    }
    if (!sheetHostSelectedId && avatarId && mine.some(item => item.id === avatarId)) {
      sheetHostSelectedId = avatarId;
    }
    if (!sheetHostSelectedId && mine.length) {
      sheetHostSelectedId = mine[0].id;
    }

    hostsGrid.replaceChildren();
    if (!mine.length && !pendingHosts.length) {
      hostDock.hidden = true;
      hostsGrid.append(buildEmptyCard(
        '<circle cx="12" cy="8" r="3.5"/><path d="M5.5 19.5c.8-3.2 3.3-4.8 6.5-4.8s5.7 1.6 6.5 4.8"/>',
        '还没有你的专属形象',
        '可在上方直接上传本人照片，或输入外貌描写由 AI 定制专属出镜网红。',
        '马上上传照片',
        () => { switchCreatorTab('upload'); $('sheet-host-album-btn').focus(); }
      ));
      return;
    }

    for (const task of pendingHosts) {
      const failed = task.state === 'FAILED';
      const card = document.createElement('article');
      card.className = 'account-host-card ' + (failed ? 'is-failed' : 'is-pending');
      card.setAttribute('aria-live', 'polite');

      const frame = document.createElement('div');
      frame.className = 'account-host-portrait is-pending-frame';

      const statusIndicator = document.createElement('div');
      statusIndicator.className = 'account-host-pending-center';
      if (failed) {
        statusIndicator.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3h.01"/></svg><span>生成失败</span>';
      } else {
        statusIndicator.innerHTML = '<span class="host-pending-spinner" aria-hidden="true"></span><span>正在生成…</span>';
      }
      frame.append(statusIndicator);

      const tag = document.createElement('span');
      tag.className = 'account-host-tag ' + (failed ? 'is-failed' : 'is-pending');
      tag.textContent = failed ? '失败' : '生成中';
      frame.append(tag);

      const meta = document.createElement('div');
      meta.className = 'account-host-meta';
      const copy = document.createElement('div');
      copy.className = 'account-host-copy';
      const nameEl = document.createElement('strong');
      nameEl.textContent = failed ? '未能完成定制' : 'AI 形象生成中';
      const descEl = document.createElement('span');
      descEl.textContent = failed ? (task.error || '请稍后重试') : (task.prompt || '正在绘制专属形象');
      copy.append(nameEl, descEl);
      meta.append(copy);
      card.append(frame, meta);

      if (failed) {
        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'account-host-edit-btn';
        dismissBtn.textContent = '移除';
        dismissBtn.onclick = () => {
          const idx = pendingHosts.indexOf(task);
          if (idx >= 0) pendingHosts.splice(idx, 1);
          renderSheetHosts();
        };
        card.append(dismissBtn);
      }

      hostsGrid.append(card);
    }

    for (const person of mine) {
      const isSelected = person.id === sheetHostSelectedId;
      const card = document.createElement('article');
      card.className = 'account-host-card' + (isSelected ? ' is-selected' : '');
      card.dataset.hostId = person.id;
      card.dataset.generated = person.generated ? '1' : '0';

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'account-host-select';
      selectBtn.setAttribute('aria-pressed', String(isSelected));
      selectBtn.setAttribute('aria-label', '选择 ' + (person.name || '我的出镜形象'));

      const frame = document.createElement('div');
      frame.className = 'account-host-portrait';
      const img = document.createElement('img');
      img.src = mediaPath(person.url);
      img.alt = '';
      frame.append(img);

      const tag = document.createElement('span');
      tag.className = 'account-host-tag' + (isSelected ? ' is-selected' : '');
      tag.hidden = !isSelected;
      tag.textContent = '✓ 已选用';
      frame.append(tag);

      const mediaWrap = document.createElement('div');
      mediaWrap.className = 'account-host-media';
      selectBtn.append(frame);

      const choosePerson = () => {
        if (sheetHostSelectedId === person.id) return;
        sheetHostSelectedId = person.id;
        syncSheetHostSelection(mine);
      };
      selectBtn.onclick = choosePerson;

      const metaRow = document.createElement('div');
      metaRow.className = 'account-host-meta-row';

      const metaBtn = document.createElement('button');
      metaBtn.type = 'button';
      metaBtn.className = 'account-host-meta';
      metaBtn.setAttribute('aria-label', '选择 ' + (person.name || '我的出镜形象'));
      const copy = document.createElement('div');
      copy.className = 'account-host-copy';
      const nameEl = document.createElement('strong');
      nameEl.textContent = person.name || '我的出镜形象';
      const descEl = document.createElement('span');
      descEl.textContent = person.description || (person.generated ? 'AI 定制形象' : '本机照片');
      copy.append(nameEl, descEl);
      metaBtn.append(copy);
      metaBtn.onclick = choosePerson;

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'account-host-edit-icon';
      editBtn.setAttribute('aria-label', '编辑 ' + (person.name || '我的出镜形象'));
      editBtn.textContent = '编辑';
      editBtn.onclick = event => {
        event.stopPropagation();
        openHostEditDialog(person);
      };

      const zoomBtn = document.createElement('button');
      zoomBtn.type = 'button';
      zoomBtn.className = 'account-host-zoom-btn';
      zoomBtn.setAttribute('aria-label', '全屏查看 ' + (person.name || '我的出镜形象'));
      zoomBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
      zoomBtn.onclick = event => {
        event.stopPropagation();
        openPhotoLightbox?.(img);
      };

      mediaWrap.append(selectBtn, zoomBtn);
      metaRow.append(metaBtn, editBtn);
      card.append(mediaWrap, metaRow);
      hostsGrid.append(card);
    }

    const active = mine.find(item => item.id === sheetHostSelectedId);
    if (active) {
      hostDockThumb.src = mediaPath(active.url);
      hostDockName.textContent = active.name || '我的出镜形象';
      hostDock.hidden = false;
    } else {
      hostDock.hidden = true;
    }
  }

  function openHostEditDialog(person) {
    if (!hostEditDialog || !person) return;
    editingHostId = person.id;
    $('host-edit-preview').src = mediaPath(person.url);
    $('host-edit-source-tag').textContent = person.generated ? 'AI 定制形象' : '本机上传形象';
    $('host-edit-name').value = person.name || '';
    $('host-edit-desc').value = person.description || '';
    setBoxStatus($('host-edit-status'));
    if (!hostEditDialog.open) hostEditDialog.showModal();
  }

  if (hostEditDialog) {
    $('host-edit-close').onclick = () => hostEditDialog.close();
    $('host-edit-form').onsubmit = async event => {
      event.preventDefault();
      if (!editingHostId) return;
      const name = $('host-edit-name').value.trim();
      const description = $('host-edit-desc').value.trim();
      const editStatus = $('host-edit-status');
      if (!name) return setBoxStatus(editStatus, '请先填写人物名称。', true);
      const saveBtn = $('host-edit-save');
      saveBtn.disabled = true;
      setBoxStatus(editStatus, '正在保存…');
      try {
        const updated = await json('/studio/avatars/' + editingHostId, { name, description }, 'PUT');
        const target = catalog.avatars.find(item => item.id === editingHostId);
        if (target) {
          target.name = updated.name;
          target.description = updated.description;
        }
        invalidateApproval();
        renderAvatars();
        syncQuickStudio();
        renderSheetHosts();
        hostEditDialog.close();
      } catch (error) {
        setBoxStatus(editStatus, error.message, true);
      } finally {
        saveBtn.disabled = false;
      }
    };
    $('host-edit-delete').onclick = async () => {
      if (!editingHostId) return;
      const target = catalog.avatars.find(item => item.id === editingHostId);
      const label = target?.name || '该形象';
      if (!window.confirm(`确定将「${label}」移出我的网红库吗？（已生成成片不受影响）`)) return;
      const delBtn = $('host-edit-delete');
      const editStatus = $('host-edit-status');
      delBtn.disabled = true;
      setBoxStatus(editStatus, '正在移出…');
      try {
        await api('/studio/avatars/' + editingHostId, { method: 'DELETE' });
        catalog.avatars = catalog.avatars.filter(item => item.id !== editingHostId);
        if (avatarId === editingHostId) avatarId = '';
        if (sheetHostSelectedId === editingHostId) sheetHostSelectedId = '';
        invalidateApproval();
        renderAvatars();
        syncQuickStudio();
        syncAccountAssetCounts();
        renderSheetHosts();
        hostEditDialog.close();
      } catch (error) {
        setBoxStatus(editStatus, error.message, true);
      } finally {
        delBtn.disabled = false;
      }
    };
  }

  hostsSheet.querySelectorAll('[data-host-creator-tab]').forEach(btn => {
    btn.onclick = () => switchCreatorTab(btn.dataset.hostCreatorTab);
  });
  const chips = hostsSheet.querySelectorAll('[data-host-preset]');
  chips.forEach(chip => {
    chip.onclick = () => {
      chips.forEach(item => item.classList.toggle('is-active', item === chip));
      hostPromptInput.value = chip.dataset.hostPreset || '';
      hostPromptInput.focus();
    };
  });
  hostPromptInput.oninput = () => {
    const val = hostPromptInput.value;
    chips.forEach(item => item.classList.toggle('is-active', item.dataset.hostPreset === val));
  };

  $('hosts-sheet-close').onclick = () => {
    hostsSheet.close();
    syncAccountAssetCounts();
    syncQuickStudio();
  };

  $('sheet-host-album-btn').onclick = () => {
    if (!hostAuthCheck.checked) {
      return setBoxStatus(hostStatus, '请先勾选确认已获得该人物的肖像使用授权。', true);
    }
    setBoxStatus(hostStatus);
    hostFileInput.click();
  };

  hostFileInput.onchange = async event => {
    const [file] = event.target.files || [];
    event.target.value = '';
    if (!file) return;
    const btn = $('sheet-host-album-btn');
    btn.disabled = true;
    setBoxStatus(hostStatus, '正在保存专属出镜形象…');
    try {
      const data = new FormData();
      data.append('image', file);
      const photo = await api('/assets?kind=avatar&authorized=1', { method: 'POST', body: data });
      catalog.avatars = (await api('/studio')).avatars;
      avatarId = photo.id;
      sheetHostSelectedId = photo.id;
      invalidateApproval();
      renderAvatars();
      syncAccountAssetCounts();
      renderSheetHosts();
      setBoxStatus(hostStatus, '已存入你的专属网红库，可用于视频制作。');
    } catch (error) {
      setBoxStatus(hostStatus, error.message, true);
    } finally {
      btn.disabled = false;
    }
  };

  let hostGenerateSubmitting = false;
  $('sheet-host-generate-btn').onclick = async () => {
    if (hostGenerateSubmitting) return;
    const prompt = hostPromptInput.value.trim();
    if (!prompt) return setBoxStatus(hostStatus, '请先输入或点选上方的形象描述。', true);
    if (!catalog.imageAI) {
      return setBoxStatus(hostStatus, '当前体验环境未接入 AI 生图服务，请先在「我的」登录/接入出片服务。', true);
    }
    setBoxStatus(hostStatus);
    hostGenerateSubmitting = true;
    let task;
    try {
      const { id } = await json('/studio/images', { kind: 'avatar', prompt });
      task = { id, prompt, state: 'WORKING', created: Date.now() };
      pendingHosts.unshift(task);
      renderSheetHosts();
    } catch (error) {
      setBoxStatus(hostStatus, error.message, true);
      hostGenerateSubmitting = false;
      return;
    }
    hostGenerateSubmitting = false;
    try {
      const image = await waitImageTask(task.id);
      const idx = pendingHosts.indexOf(task);
      if (idx >= 0) pendingHosts.splice(idx, 1);
      catalog = await api('/studio');
      avatarId = image.id;
      sheetHostSelectedId = image.id;
      invalidateApproval();
      renderAvatars();
      syncAccountAssetCounts();
      renderSheetHosts();
      syncQuickStudio();
    } catch (error) {
      task.state = 'FAILED';
      task.error = error?.message || '生成失败';
      renderSheetHosts();
    }
  };

  $('hosts-use-selected').onclick = async () => {
    if (!sheetHostSelectedId) return;
    try {
      avatarId = sheetHostSelectedId;
      if (excludedAssets.has(avatarId)) {
        excludedAssets.delete(avatarId);
        void draftAssets();
      }
      invalidateApproval();
      await json('/studio/draft/avatar', { avatarId }, 'PUT');
      renderAvatars();
      syncQuickStudio();
      hostsSheet.close();
      go(0);
    } catch (error) {
      setBoxStatus(hostStatus, error.message, true);
    }
  };

  refreshAssetSheets = () => {
    syncAccountAssetCounts();
    if (storeSheet.open) {
      renderSheetStores();
      renderSheetProducts();
    }
    if (hostsSheet.open) renderSheetHosts();
  };

  async function selectStorePreset(id) {
    const result = await json('/studio/store-presets/select', { id }, 'PUT');
    catalog.store = result.store;
    catalog.activeStoreId = result.activeStoreId;
    catalog.environment = result.environment || [];
    inputs($('store-form'), catalog.store || { name: '', address: '', intro: '' });
    selectProduct(result.product || null);
    $('idea').value = result.product?.detail || catalog.store?.intro || '';
    photoStrip('environment', catalog.environment);
    invalidateApproval();
    syncQuickStudio();
    syncAccountAssetCounts();
    if (storeSheet.open) {
      renderSheetStores();
      renderSheetProducts();
    }
  }

  window.StellarAccountAssets = {
    openStore() {
      closeProductEditor(true);
      closeStoreEditor();
      renderSheetStores();
      if (!storeSheet.open) storeSheet.showModal();
    },
    selectStorePreset,
    openProducts() {
      this.openStore();
    },
    openCurrentProductAi() {
      const activePreset = (catalog.storePresets || []).find(item => item.id === catalog.activeStoreId) || (catalog.storePresets || [])[0] || null;
      const activeProd = catalog.products.find(row => row.id === product?.id) || catalog.products[0] || null;
      this.openStore();
      if (activePreset) openStoreEditor(activePreset);
      else if (catalog.store?.name) openStoreEditor({ id: '__active__', name: catalog.store.name, address: catalog.store.address, intro: catalog.store.intro, environment: catalog.environment });
      openProductEditor(activeProd);
      setTimeout(() => { $('sheet-product-ai-prompt')?.focus(); }, 60);
    },
    openHosts(tab = 'upload') {
      switchCreatorTab(tab === 'ai' ? 'ai' : 'upload');
      renderSheetHosts();
      if (!hostsSheet.open) hostsSheet.showModal();
    },
    syncCounts: syncAccountAssetCounts,
  };

  syncAccountAssetCounts();
}

function initPromoBanner() {
  const banner = $('template-promo-banner');
  const track = $('promo-track');
  const dotsWrap = $('promo-dots');
  if (!android || !banner || !track || !dotsWrap) return;
  const slides = Array.from(track.querySelectorAll('.promo-slide'));
  const dots = Array.from(dotsWrap.querySelectorAll('button'));
  let activeIndex = 0;

  const syncDots = index => {
    activeIndex = Math.max(0, Math.min(slides.length - 1, index));
    dots.forEach((dot, i) => dot.setAttribute('aria-current', String(i === activeIndex)));
  };

  const scrollToSlide = index => {
    const target = Math.max(0, Math.min(slides.length - 1, index));
    track.scrollTo({ left: target * track.clientWidth, behavior: 'smooth' });
    syncDots(target);
  };

  track.addEventListener('scroll', () => {
    if (!track.clientWidth) return;
    syncDots(Math.round(track.scrollLeft / track.clientWidth));
  }, { passive: true });

  dots.forEach((dot, index) => {
    dot.onclick = event => {
      event.stopPropagation();
      scrollToSlide(index);
    };
  });

  slides.forEach(slide => {
    slide.onclick = () => {
      if (!loaded || busy) return;
      const action = slide.dataset.promoAction;
      if (action === 'create') {
        go(0);
      } else if (action === 'category') {
        const target = slide.dataset.promoTarget || '';
        const catBtn = Array.from($('template-categories')?.querySelectorAll('[role="tab"]') || [])
          .find(btn => btn.textContent.trim() === target);
        if (catBtn) catBtn.click();
        $('template-categories')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } else if (action === 'store' && window.StellarAccountAssets) {
        window.StellarAccountAssets.openStore();
      }
    };
  });

  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    window.setInterval(() => {
      if ($('templates')?.hidden || document.hidden || !track.clientWidth) return;
      scrollToSlide((activeIndex + 1) % slides.length);
    }, 5000);
  }
}

async function init() {
  await act(async () => {
    if (window.createFixedRemixEditor) showFixedEditor = window.createFixedRemixEditor({
      request: api, getCatalog: () => catalog, getProduct: () => product, getBlob: imageBlob,
      onJob: openJob, onChangeTemplate: () => show('templates'), run: act,
    });
    if (android) android.initializeUI(features => {
      if (!loaded) return;
      Object.assign(catalog, features);
      updateAccents();
      document.querySelectorAll('[data-ai-hint]').forEach(node => { node.hidden = features.imageAI; });
      updateControls();
    });
    catalog = await api('/studio');
    $('dianping-store').hidden = !catalog.dianpingImport;
    $('dianping-dish').hidden = !catalog.dianpingImport;
    const draft = catalog.draft || {};
    templateCopyDraft = draft.templateCopyDraft || null;
    quickPhotoIds = draft.quickPhotoIds || {};
    excludedAssets = new Set(Array.isArray(draft.excludedAssets) ? draft.excludedAssets : []);
    const settings = catalog.settings || {};
    activeTemplate = catalog.templates.find(item => item.id === settings.templateId);
    renderTemplates();
    if (catalog.store) inputs($('store-form'), catalog.store);
    photoStrip('environment', catalog.environment);
    selectProduct(catalog.products.find(row => row.id === draft.productId));
    avatarId = draft.avatarId || '';
    renderAvatars();
    $('language').replaceChildren(...catalog.languages.map(language => new Option(language.name, language.id)));
    $('video-model').replaceChildren(...catalog.videoModels.map(model => new Option(model.name, model.id)));
    if (catalog.checkout) {
      $('checkout-topic').textContent = catalog.checkout.topic;
      $('add-topic').checked = false;
      updatePrice();
    }
    $('language').value = draft.language || 'zh';
    $('voice').replaceChildren(...catalog.voices.map(voice => new Option(voice.name, voice.id)));
    $('voice').value = settings.voice || 'natural';
    if ($('quick-voice')) {
      $('quick-voice').replaceChildren(...catalog.voices.map(voice => new Option(voice.name, voice.id)));
      $('quick-voice').value = $('voice').value;
    }
    updateAccents(settings.accent);
    $('idea').value = draft.idea || '';
    if (android && activeTemplate?.id && draft.quickFacts?.productId === product.id) {
      $('store-form').elements.namedItem('name').value = draft.quickFacts.shop;
      $('product-form').elements.namedItem('name').value = draft.quickFacts.dish;
      $('idea').value = draft.quickFacts.detail || '';
    }
    setLines(android ? draft.storyboard ?? draft.lines : draft.lines);
    if (android) {
      $('output-ratio').value = draft.aspectRatio === '16:9' ? '16:9' : '9:16';
      $('output-ratio').onchange = () => {
        syncQuickStudio();
        json('/studio/draft/output', { aspectRatio: $('output-ratio').value }, 'PUT').catch(error => message(error.message));
      };
      initQuickStudio();
      syncQuickStudio();
      initAccountAssetLibraries();
      initImageLightbox();
      initPromoBanner();
      initAppNavLiquid();
    }
    if (catalog.scriptAI && !android) {
      $('script-mode').hidden = true;
      $('draft').textContent = 'AI 一键优化文案';
    }
    if (catalog.imageAI) document.querySelectorAll('[data-ai-hint]').forEach(node => { node.hidden = true; });
    loaded = true;
    const orderId = new URLSearchParams(window.location.search).get('checkout');
    if (orderId) await openCheckout(orderId);
    else if (!android && activeTemplate) go(0);
    else show('templates');
  });
}

function initImageLightbox() {
  const dlg = $('android-image-lightbox');
  const previewImg = $('lightbox-image');
  const captionEl = $('lightbox-caption');
  const closeBtn = $('lightbox-close');
  const canvasEl = $('lightbox-canvas');
  if (!dlg || !previewImg) return;
  const tapOpenSelectors = [
    '.shot img',
    '#host-edit-preview',
    '#hosts-dock-thumb',
  ].join(',');
  const cardSelectors = [
    '.account-host-portrait img',
    '.quick-avatar-item img',
    '.avatar-option img',
    '.asset-store-thumb img',
    '.asset-prod-thumb img',
  ].join(',');
  const allSelectors = `${tapOpenSelectors}, ${cardSelectors}`;

  let lastOpenedAt = 0;
  function openPhoto(img) {
    if (!img || !img.src) return;
    const now = Date.now();
    if (now - lastOpenedAt < 250) return;
    lastOpenedAt = now;
    const card = img.closest('.account-host-card, .quick-avatar-item, .avatar-option');
    const title = card?.querySelector('strong, .quick-avatar-name')?.textContent?.trim()
      || img.alt?.trim()
      || '照片预览';
    previewImg.src = img.currentSrc || img.src;
    previewImg.alt = title;
    if (captionEl) captionEl.textContent = title;
    if (!dlg.open) dlg.showModal();
  }
  openPhotoLightbox = openPhoto;

  // Single-tap pure preview photos directly; keep long-press + double-tap on selectable cards.
  let suppressNextClick = false;
  let longPressTimer = 0;
  let pressOrigin = null;

  document.addEventListener('pointerdown', event => {
    if (event.button && event.button !== 0) return;
    const img = event.target?.closest?.(cardSelectors);
    if (!img) return;
    clearTimeout(longPressTimer);
    pressOrigin = { x: event.clientX, y: event.clientY, img };
    longPressTimer = setTimeout(() => {
      suppressNextClick = true;
      setTimeout(() => { suppressNextClick = false; }, 350);
      openPhoto(img);
    }, 420);
  });

  document.addEventListener('pointermove', event => {
    if (!pressOrigin) return;
    if (Math.hypot(event.clientX - pressOrigin.x, event.clientY - pressOrigin.y) > 8) {
      clearTimeout(longPressTimer);
      pressOrigin = null;
    }
  });
  const clearPress = () => {
    clearTimeout(longPressTimer);
    pressOrigin = null;
  };
  document.addEventListener('pointerup', clearPress);
  document.addEventListener('pointercancel', clearPress);

  document.addEventListener('dblclick', event => {
    const img = event.target?.closest?.(allSelectors);
    if (!img) return;
    event.preventDefault();
    openPhoto(img);
  });

  let lastSrc = '';
  let lastAt = 0;
  function checkClickOrDouble(img, event, singleTapAllowed) {
    if (suppressNextClick && event.type === 'click') {
      suppressNextClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (singleTapAllowed) {
      event.preventDefault();
      openPhoto(img);
      return;
    }
    const src = img.currentSrc || img.src;
    if (!src) return;
    const now = Date.now();
    if (lastSrc === src && now - lastAt < 380) {
      lastSrc = '';
      lastAt = 0;
      event.preventDefault();
      openPhoto(img);
      return;
    }
    lastSrc = src;
    lastAt = now;
  }
  document.addEventListener('click', event => {
    const pureImg = event.target?.closest?.(tapOpenSelectors);
    if (pureImg) { checkClickOrDouble(pureImg, event, true); return; }
    const cardImg = event.target?.closest?.(cardSelectors);
    if (cardImg) checkClickOrDouble(cardImg, event, false);
  }, true);

  if (closeBtn) closeBtn.onclick = () => dlg.close();
  if (canvasEl) canvasEl.onclick = () => dlg.close();
  dlg.onclick = event => { if (event.target === dlg) dlg.close(); };
}
init();

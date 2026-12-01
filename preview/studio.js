const $ = id => document.getElementById(id);
const android = window.StellarAndroid;
function mediaPath(value) {
  const url = new URL(value);
  return android ? url.href : url.pathname + url.search;
}
const phases = Array.from(document.querySelectorAll('[data-stage]'));
const tabs = Array.from($('steps').querySelectorAll('button'));
const labels = ['网红开场', '门店环境', '产品介绍'];
// Per-step video tutorial sources. Empty = tutorial not uploaded yet; the
// dialog then says so instead of substituting a sample clip.
const tutorials = { 1: '', 2: '', 3: '', 4: '' };
const statusText = {
  QUEUED: '等待生成', VOICE: '正在配音', AVATAR: '正在生成数字人口播', RENDER: '正在合成',
  REVIEW: '正在审核', READY: '可下载', FAILED: '生成失败',
};
let catalog = { store: null, environment: [], products: [], avatars: [], imageAI: false };
let step = 0;
let loaded = false;
let activeJob;
let timer;
let busy = false;
let avatarId;
let onlySaved = false;
let activeTemplate;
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
  if (!res.ok) throw new Error(data.message);
  return data;
}

const json = (path, data, method = 'POST', key) => api(path, {
  method, headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(data),
});
const fields = form => Object.fromEntries(new FormData(form));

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
  $('render').disabled = busy;
  $('generate-product').disabled = busy || !catalog.imageAI || (android && !$('optimized-product').value.trim());
  if (android) {
    $('product-camera').disabled = $('product-album').disabled = busy || product.photos.length >= 6;
    $('optimize-product').disabled = busy || !$('product-prompt').value.trim();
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

function leaveJob() {
  clearTimeout(timer);
  activeJob = null;
  const video = $('player');
  video.pause();
  video.onerror = null;
  video.removeAttribute('src');
  mediaBlobs.splice(0).forEach(url => URL.revokeObjectURL(url));
}

function show(where) {
  leaveJob();
  $('back').hidden = where !== 'create' || step === 0;
  $('history').hidden = where !== 'history';
  $('job').hidden = where !== 'job';
  $('checkout').hidden = where !== 'checkout';
  $('templates').hidden = where !== 'templates';
  phases.forEach(node => { node.hidden = where !== 'create' || Number(node.dataset.stage) !== step; });
  $('nav-create').setAttribute('aria-pressed', String(where === 'create'));
  $('nav-templates').setAttribute('aria-pressed', String(where === 'templates'));
  $('nav-history').setAttribute('aria-pressed', String(where === 'history'));
  message();
  updateControls();
}

function go(target) {
  step = target;
  if (!target) updateSummary();
  document.querySelectorAll('[data-advance]').forEach(button => { button.hidden = !activeTemplate; });
  $('use-original').hidden = Boolean(android) || !activeTemplate;
  if (target === 5) {
    renderMaterials();
    $('render-summary').textContent = [activeTemplate?.name, catalog.store?.name, product.name, $('voice').selectedOptions[0]?.textContent].filter(Boolean).join(' · ');
    const lines = copyLines();
    $('review-lines').replaceChildren(...(android ? lines : (activeTemplate?.order || [0, 1, 2]).map(index => lines[index])).filter(line => line.trim()).map(line => {
      const p = document.createElement('p');
      p.textContent = line;
      return p;
    }));
  }
  show('create');
  window.scrollTo(0, 0);
}

function updateSummary() {
  $('active-template').hidden = !activeTemplate;
  $('active-template').textContent = activeTemplate ? '正在复刻 · ' + activeTemplate.name : '';
  const selected = catalog.avatars.find(avatar => avatar.id === avatarId);
  const summary = [
    [catalog.store?.name, catalog.environment.length ? catalog.environment.length + ' 张图' : ''].filter(Boolean).join(' · ') || '待填写',
    product.id ? (product.name || '未命名产品') + ' · ' + product.photos.length + ' 张图' : '待填写',
    selected?.name || '待选择',
    copyLines().some(line => line.trim()) ? '已有口播稿' : $('idea').value.trim() ? '已保存想法' : '待填写',
  ];
  summary.forEach((value, index) => { tabs[index].querySelector('.step-status').textContent = value; });
}

function saveSettings(template = activeTemplate, voice = $('voice').value) {
  return json('/studio/settings', { templateId: template?.id || '', voice, accent: $('accent').value }, 'PUT');
}

function chooseTemplate(template) {
  return act(async () => {
    const voice = template?.voice || 'natural';
    await saveSettings(template || null, voice);
    activeTemplate = template;
    $('voice').value = voice;
    invalidateApproval();
    go(template ? 1 : 0);
  });
}

function renderTemplates() {
  const dialog = $('template-dialog');
  const video = $('template-preview');
  const status = $('template-preview-status');
  function previewStatus(text) {
    status.textContent = text;
    status.hidden = !text;
  }
  let previewBlob;
  let previewRequest = 0;
  $('template-list').replaceChildren(...catalog.templates.map(template => {
    const card = document.createElement('article');
    card.className = 'template-card';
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
    detail.textContent = template.category + ' · ' + template.rhythm;
    const flow = document.createElement('p');
    flow.textContent = template.flow;
    const actions = document.createElement('div');
    actions.className = 'action-row';
    const play = document.createElement('button');
    play.type = 'button';
    play.className = android ? 'template-play' : 'secondary';
    if (android) play.append(cover);
    else play.textContent = '看样片';
    play.setAttribute('aria-label', '播放 · ' + template.name);
    play.onclick = async () => {
      if (dialog.open) return;
      $('template-preview-title').textContent = template.name;
      const source = (video.canPlayType('video/mp4; codecs="avc1.42E01E"') ? template.preview : template.previewWebm) || template.preview;
      video.poster = cover.src;
      video.muted = true;
      previewStatus('正在加载视频…');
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
    use.textContent = '复刻';
    use.setAttribute('aria-label', '复刻 · ' + template.name);
    use.onclick = () => chooseTemplate(template);
    if (android) {
      actions.className = 'template-title-row';
      actions.append(title, use);
      info.append(actions, detail, flow);
      card.append(play, info);
      card.onclick = event => { if (!event.target.closest('button')) play.click(); };
    } else {
      actions.append(play, use);
      info.append(title, detail, flow, actions);
      card.append(cover, info);
    }
    return card;
  }));
  $('close-template').onclick = () => dialog.close();
  dialog.onclose = () => {
    previewRequest += 1;
    video.onplaying = video.onerror = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    previewStatus('');
    if (previewBlob) {
      URL.revokeObjectURL(previewBlob);
      previewBlob = null;
    }
  };
}

function initTutorials() {
  const dialog = $('tutorial-dialog');
  const video = $('tutorial-video');
  const status = $('tutorial-status');
  let tutorialRequest = 0;
  for (const button of document.querySelectorAll('.tutorial-button')) {
    button.onclick = () => {
      const source = tutorials[button.dataset.tutorial] || '';
      $('tutorial-title').textContent = '视频教程 · 第 ' + button.dataset.tutorial + ' 步';
      status.textContent = '';
      status.hidden = true;
      video.onplaying = video.onerror = null;
      if (!source) {
        video.removeAttribute('src');
        video.load();
        status.textContent = '教程尚未上传。';
        status.hidden = false;
        dialog.showModal();
        return;
      }
      const request = ++tutorialRequest;
      dialog.showModal();
      (async () => {
        try {
          let src = source;
          if (android) src = URL.createObjectURL(await imageBlob(source));
          if (request !== tutorialRequest || !dialog.open) return;
          video.src = src;
          await video.play();
        } catch {
          if (request !== tutorialRequest || !dialog.open) return;
          status.textContent = '暂时无法播放视频。';
          status.hidden = false;
        }
      })();
    };
  }
  $('close-tutorial').onclick = () => dialog.close();
  dialog.onclose = () => {
    tutorialRequest += 1;
    video.onplaying = video.onerror = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    status.hidden = true;
  };
}
initTutorials();

// Step 5 素材: images removed with × are excluded from THIS video only; the
// originals stay in the account material library. The exclusion list is part
// of the draft so it survives leaving and re-entering the step.
let excludedAssets = new Set();
function draftAssets() {
  return json('/studio/draft/assets', { excludedAssets: [...excludedAssets] }, 'PUT').catch(error => message(error.message));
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
}

function photoStrip(kind, photos) {
  const list = $(kind + '-film');
  list.replaceChildren();
  photos.forEach((photo, index) => {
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
    }, remove);
    shot.append(image, remove);
    if (photo.generated) {
      const tag = document.createElement('span');
      tag.textContent = 'AI 示意';
      shot.append(tag);
    }
    list.append(shot);
  });
  if (kind === 'environment') $('environment-count').textContent = photos.length + ' / 6';
  if (!android && kind === 'product' && photos.length < 6) {
    const add = document.createElement('button');
    add.className = 'add';
    add.type = 'button';
    add.textContent = '＋ 从相册添加产品图';
    add.onclick = () => { if (!busy) $(kind + '-files').click(); };
    list.append(add);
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

async function generate(kind) {
  const isProduct = kind === 'product';
  const input = isProduct && android ? $('optimized-product') : $(kind + '-prompt');
  const prompt = input.value.trim();
  if (!prompt) return message('请先填写图片描述。');
  return act(async () => {
    if (isProduct && product.photos.length >= 6) throw new Error('请先移除一张产品图。');
    const reference = isProduct && catalog.imageEditAI && product.photos.find(photo => !photo.generated);
    const { id } = await json('/studio/images', { kind, prompt, ...(reference ? { referenceId: reference.id } : {}) });
    let image;
    for (let attempt = 0; attempt < 75; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const result = await api('/studio/images/' + id);
      if (result.state === 'FAILED') throw new Error(result.error);
      if (result.state === 'READY') { image = result.image; break; }
    }
    if (!image) throw new Error('生图等待超时，请稍后重试。');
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
$('voice').onchange = invalidateApproval;
$('accent').onchange = invalidateApproval;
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
    if (!catalog.environment.length) missing.push('门店环境照');
    if (!product.photos.length) missing.push('产品图');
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
      if (activeJob !== id) return;
      const object = URL.createObjectURL(blob);
      mediaBlobs.push(object);
      use(object);
    });
  }
  const failure = () => {
    if (activeJob !== id) return;
    $('playback-note').hidden = false;
    player.hidden = Boolean(poster.getAttribute('src'));
    poster.hidden = !player.hidden;
  };
  poster.removeAttribute('src');
  player.onerror = failure;
  if (job.posterUrl) media(job.posterUrl, object => {
    player.poster = object;
    poster.src = object;
    if (!$('playback-note').hidden) failure();
  }).catch(() => {});
  if (android) player.src = job.videoUrl;
  else media(job.previewUrl || job.videoUrl, object => { player.src = object; }).catch(failure);
  $('download').onclick = () => act(() => download(id), $('download'));
  $('edit').onclick = () => act(() => download(id, true), $('edit'));
  $('publish').onclick = () => message('请在抖音真机打开同一作品，使用一键发布并在发布器确认。也可保存后从抖音相册发布。', false);
}

function openJob(id) {
  show('job');
  activeJob = id;
  updateControls();
  $('job-title').textContent = '探店视频';
  $('status').textContent = '正在读取进度…';
  $('result').hidden = true;
  $('waiting').hidden = false;
  async function poll() {
    try {
      const job = await api('/jobs/' + id);
      if (activeJob !== id) return;
      $('job-title').textContent = job.title;
      $('status').textContent = statusText[job.state];
      $('status').classList.toggle('ready', job.state === 'READY');
      message();
      if (job.state === 'READY') {
        $('waiting').hidden = true;
        $('result').hidden = false;
        bindResult(job);
        return;
      }
      if (job.state === 'FAILED') {
        $('waiting').hidden = true;
        message(job.error);
        return;
      }
    } catch (error) { if (activeJob === id) message(error.message); }
    if (activeJob === id) timer = setTimeout(poll, 2000);
  }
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
  if (!$('checkout').hidden) clearCheckoutUrl();
  if ($('back').hidden) go(0);
  else $('back').click();
};
$('nav-templates').onclick = () => { if (!busy && loaded) show('templates'); };
$('blank-project').onclick = () => { if (loaded) chooseTemplate(); };
$('nav-history').onclick = () => act(async () => {
  show('history');
  const list = $('history-list');
  list.textContent = '正在加载作品…';
  const jobs = await api('/jobs');
  list.replaceChildren();
  if (!jobs.length) list.textContent = '还没有作品。';
  for (const job of jobs) {
    const card = document.createElement('button');
    card.className = 'work-card';
    const frame = document.createElement('span');
    frame.className = 'work-frame';
    const placeholder = document.createElement('span');
    placeholder.textContent = job.state === 'READY' ? '暂无缩略图' : statusText[job.state];
    frame.append(placeholder);
    if (job.posterUrl) {
      const poster = document.createElement('img');
      poster.alt = '';
      poster.loading = 'lazy';
      poster.src = mediaPath(job.posterUrl);
      poster.onload = () => { placeholder.hidden = true; };
      poster.onerror = () => { poster.remove(); placeholder.hidden = false; };
      frame.append(poster);
    }
    const info = document.createElement('span');
    info.className = 'work-info';
    const title = document.createElement('strong');
    title.textContent = job.title;
    const status = document.createElement('span');
    status.textContent = statusText[job.state];
    if (job.state === 'READY') status.className = 'ready';
    info.append(title, status);
    card.append(frame, info);
    card.onclick = () => openJob(job.id);
    list.append(card);
  }
});
$('next').onclick = () => {
  $('add-topic').checked = false;
  if (!android) updatePrice();
  selectProduct();
  go(2);
};

async function init() {
  await act(async () => {
    if (android) android.initializeUI();
    catalog = await api('/studio');
    $('dianping-store').hidden = !catalog.dianpingImport;
    $('dianping-dish').hidden = !catalog.dianpingImport;
    const draft = catalog.draft || {};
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
    updateAccents(settings.accent);
    $('idea').value = draft.idea || '';
    setLines(android ? draft.storyboard ?? draft.lines : draft.lines);
    if (android) {
      $('output-ratio').value = draft.aspectRatio === '16:9' ? '16:9' : '9:16';
      $('output-ratio').onchange = () => json('/studio/draft/output', { aspectRatio: $('output-ratio').value }, 'PUT').catch(error => message(error.message));
    }
    if (catalog.scriptAI && !android) {
      $('script-mode').hidden = true;
      $('draft').textContent = 'AI 一键优化文案';
    }
    if (catalog.imageAI) document.querySelectorAll('[data-ai-hint]').forEach(node => { node.hidden = true; });
    loaded = true;
    const orderId = new URLSearchParams(window.location.search).get('checkout');
    if (orderId) await openCheckout(orderId);
    else if (activeTemplate) go(0);
    else show('templates');
  });
}
init();

window.renderRemixCredit = function (element, attribution, prefix = '样片改编自 ') {
  element.replaceChildren();
  if (!attribution) return;
  const { author, title, source, license, licenseUrl } = attribution;
  const status = document.createElement('span');
  status.className = 'remix-credit-status';
  status.setAttribute('role', 'status');
  function link(label, url) {
    if (!/^https:\/\//.test(url || '')) return document.createTextNode(label);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.textContent = label;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    if (window.StellarNative) {
      anchor.title = '复制链接';
      anchor.setAttribute('aria-label', '复制 ' + label + ' 的链接');
      anchor.onclick = async event => {
        event.preventDefault();
        try {
          await navigator.clipboard.writeText(anchor.href);
          status.textContent = '已复制链接，可粘贴至浏览器。';
        } catch {
          status.textContent = anchor.href;
        }
      };
    }
    return anchor;
  }
  element.append(prefix, link(title, source), ' · ' + author + ' · ', link(license, licenseUrl));
  if (attribution.changes) element.append('。' + attribution.changes);
  if (window.StellarNative) element.append(status);
};

// The fixed edit has its own draft. Switching templates never changes narration or portraits.
window.createFixedRemixEditor = function ({ request, getCatalog, getProduct, getBlob, onJob, onChangeTemplate, run }) {
  const $ = id => document.getElementById(id);
  let slotIds = [];
  let template, draft, dbPromise, load, editing = false;
  let exampleError = '';
  const controls = new Map();
  const objectUrls = new Map();

  function database() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('stellar-fixed-remix', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('drafts');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; reject(new Error('暂时无法打开本机复刻草稿。')); };
    });
    return dbPromise;
  }
  async function access(id, update) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', update ? 'readwrite' : 'readonly');
      const store = tx.objectStore('drafts');
      const op = store.get(id);
      let value;
      op.onsuccess = () => {
        value = op.result || {};
        const next = update?.(value);
        if (next) { value = next; store.put(next, id); }
      };
      tx.oncomplete = () => resolve(value);
      tx.onerror = tx.onabort = () => reject(new Error('本机复刻草稿存取失败，请检查可用存储空间。'));
    });
  }
  async function photoBlob(file) {
    if (file.size > 12 * 1024 * 1024) throw new Error('请选择小于 12 MB 的照片。');
    const image = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
      if (!jpeg || jpeg.size > 2 * 1024 * 1024) throw new Error('照片处理失败，请换一张尺寸较小的照片。');
      return jpeg;
    } finally { image.close(); }
  }
  function staleProcess(saved, fixed) {
    const item = saved?.process;
    if (!item || !fixed?.exampleMedia?.process) return false;
    // V1 examples were downloaded Blobs; a chosen album video is always a File, even with the same display name.
    const version = item.exampleVersion ?? (item.label === '示例素材' && item.file instanceof Blob && !(item.file instanceof File) ? 1 : null);
    return version != null && version < (fixed.exampleVersion || 1);
  }
  function exampleSelection(id) {
    const fixed = template.fixedRemix;
    const exampleVersion = fixed.exampleVersion || 1;
    const url = new URL(fixed.exampleMedia[id], location.href);
    if (id === 'process' && exampleVersion > 1) url.searchParams.set('v', String(exampleVersion));
    return { id, exampleVersion, getFile: () => getBlob(url.href), label: '示例素材' };
  }
  function refresh() {
    for (const [id, { media, input, library, pickerLabel }] of controls) {
      const selected = draft?.[id];
      const previous = objectUrls.get(id);
      if (previous?.file !== selected?.file) {
        if (previous) URL.revokeObjectURL(previous.url);
        objectUrls.delete(id);
        media.removeAttribute('src');
        if (selected) {
          const url = URL.createObjectURL(selected.file);
          objectUrls.set(id, { file: selected.file, url });
          media.src = url;
        }
      }
      media.hidden = !selected;
      pickerLabel.textContent = (selected ? '更换' : '从相册选择') + (id === 'process' ? '视频' : '照片');
      input.disabled = !draft || editing;
      if (library) library.disabled = input.disabled;
    }
    const missing = slotIds.filter(id => !draft?.[id]);
    const stale = staleProcess(draft, template?.fixedRemix);
    $('fixed-submit').disabled = !draft || editing || missing.length > 0 || stale;
    const examples = $('fixed-use-examples');
    examples.hidden = !template?.fixedRemix.exampleMedia || (!missing.length && !stale);
    examples.disabled = !draft || editing;
    examples.textContent = stale ? '更新示例过程视频' : missing.length === slotIds.length ? '一键填入示例素材' : '用示例补齐素材';
    const status = $('fixed-example-status');
    status.hidden = !stale;
    if (stale) status.textContent = editing ? '正在获取新版示例过程视频…' :
      exampleError + '已保留草稿。请重试更新示例过程视频，或选择自己的视频。';
  }
  async function pick(selections) {
    if (editing || !draft) return;
    exampleError = '';
    editing = true;
    refresh();
    const current = template;
    try {
      const entries = {};
      for (const { id, getFile, label, exampleVersion } of selections) {
        const file = await getFile();
        if (!file.size) throw new Error('文件为空，请重新选择。');
        if (id === 'process' && (file.size > 32 * 1024 * 1024 || (file.type !== 'video/mp4' && !/\.mp4$/i.test(file.name || '')))) {
          throw new Error('制作过程请选择不超过 32 MB 的 MP4 视频。');
        }
        entries[id] = { file: id === 'process' ? file : await photoBlob(file), label: label || file.name || '',
          ...(exampleVersion ? {exampleVersion} : {}) };
      }
      const next = await access(current.id, saved => {
        const changes = Object.entries(entries).filter(([id, item]) => !item.exampleVersion || !saved[id] ||
          (id === 'process' && staleProcess(saved, current.fixedRemix)));
        if (changes.length) return { ...saved, ...Object.fromEntries(changes), key: crypto.randomUUID() };
      });
      if (current === template) draft = next;
    } finally { editing = false; refresh(); }
  }
  function fillLibrary(id, select) {
    const catalog = getCatalog();
    const candidates = id === 'environment' || id === 'interior'
      ? [...(catalog.environment || []).map((photo, i) => [photo, (catalog.store?.name || '当前门店') + ' · 环境照 ' + (i + 1)]),
        ...(catalog.storePresets || []).flatMap(store => (store.environment || []).map((photo, i) => [photo, store.name + ' · 环境照 ' + (i + 1)]))]
      : [getProduct(), ...(catalog.products || [])].filter(Boolean).flatMap(row =>
        (row.photos || []).map((photo, i) => [photo, (row.name || '当前产品') + ' · 成品照 ' + (i + 1)]));
    const unique = new Map(candidates.filter(([photo]) => !photo.generated).map(([photo, name]) => [photo.id, { photo, name }]));
    select.replaceChildren(new Option('从已有素材选择', ''), ...Array.from(unique, ([key, item]) => new Option(item.name, key)));
    select.hidden = !unique.size;
    select.onchange = () => {
      const item = unique.get(select.value);
      select.value = '';
      if (item) run(() => pick([{ id, getFile: () => getBlob(item.photo.url), label: item.name }]));
    };
  }
  for (const id of ['environment', 'interior', 'process', 'product']) {
    const row = document.createElement('div');
    row.className = 'fixed-slot';
    const field = document.createElement('label');
    const heading = document.createElement('span');
    const input = document.createElement('input');
    input.type = 'file'; input.id = 'fixed-' + id;
    input.accept = id === 'process' ? 'video/mp4,.mp4' : 'image/jpeg,image/png,image/webp';
    const picker = document.createElement('span');
    picker.className = 'fixed-picker';
    const pickerLabel = document.createElement('span');
    picker.append(pickerLabel, input);
    field.append(heading, picker);
    const hint = id === 'process' ? document.createElement('small') : null;
    if (hint) field.append(hint);
    const media = document.createElement(id === 'process' ? 'video' : 'img');
    media.hidden = true;
    if (id === 'process') { media.controls = true; media.playsInline = true; media.preload = 'metadata'; }
    const library = id === 'process' ? null : document.createElement('select');
    row.append(field, media);
    if (library) row.append(library);
    controls.set(id, { row, heading, hint, input, media, library, pickerLabel });
    input.onchange = () => {
      const file = input.files[0];
      input.value = '';
      if (file) run(() => pick([{ id, getFile: () => file }]));
    };
  }
  $('fixed-change-template').onclick = onChangeTemplate;
  $('fixed-use-examples').onclick = () => run(async () => {
    const examples = template?.fixedRemix.exampleMedia;
    if (!draft || !examples) return;
    const selections = staleProcess(draft, template.fixedRemix) ? [exampleSelection('process')] :
      slotIds.filter(id => !draft[id]).map(exampleSelection);
    if (selections.length) await pick(selections);
  });
  $('fixed-submit').onclick = () => run(async () => {
    if (!template || !draft || staleProcess(draft, template.fixedRemix) || slotIds.some(id => !draft[id])) return;
    const shop = getCatalog().store?.name || '我的门店';
    const dish = getProduct()?.name || template.name;
    if (draft.shop !== shop || draft.dish !== dish) {
      draft = await access(template.id, saved => ({ ...saved, shop, dish, key: crypto.randomUUID() }));
    }
    const form = new FormData();
    form.set('manifest', JSON.stringify({
      templateId: template.id, shop, dish,
      environmentCount: 1, ...(slotIds.includes('interior') ? { interiorCount: 1 } : {}), productCount: 1,
      processClip: true, aspectRatio: template.fixedRemix.aspectRatio, avatarMode: 'none',
    }));
    form.append('image', draft.environment.file, 'environment.jpg');
    if (slotIds.includes('interior')) form.append('image', draft.interior.file, 'interior.jpg');
    form.append('image', draft.product.file, 'product.jpg');
    form.append('image', draft.process.file, 'process.mp4');
    const job = await request('/template-reels', { method: 'POST', headers: { 'Idempotency-Key': draft.key }, body: form });
    onJob(job.id);
  }, $('fixed-submit'));
  return async function show(next) {
    const panel = $('fixed-remix');
    panel.hidden = !next;
    if (!next) { template = null; return; }
    const android = window.StellarAndroid;
    $('fixed-connect').hidden = !android || android.previewMode || android.connected();
    if (template === next) return load;
    template = next;
    draft = null;
    exampleError = '';
    $('fixed-title').textContent = next.name;
    $('fixed-connect').onclick = () => $('quick-login-prompt').click();
    const { slots, fps, duration, processSeconds, aspectRatio, audioSource } = next.fixedRemix;
    const spoken = audioSource === 'process';
    slotIds = slots.map(slot => slot.id);
    $('fixed-slots').replaceChildren();
    $('fixed-description').textContent = spoken
      ? '上传一段连续讲解和两张实拍照。切到照片时继续播放讲解原声，成片 ' + duration + ' 秒，' + aspectRatio + '。'
      : '替换以下镜头，生成 ' + duration + ' 秒 ' + aspectRatio + ' 视频。';
    for (const { id, label, startFrame, endFrame } of slots) {
      const { row, heading, hint, media, library } = controls.get(id);
      heading.textContent = label + (spoken ? ' · 画面 ' : ' · ') + startFrame / fps + '–' + endFrame / fps + ' 秒';
      if (hint) hint.textContent = spoken
        ? '选至少 ' + processSeconds + ' 秒、带清晰人声的 MP4（最多 32 MB）。从开头连续说完，保留前 ' + duration + ' 秒原声。'
        : '选择至少 ' + processSeconds + ' 秒的 MP4（最多 32 MB），从开头截取。';
      if (library) {
        media.alt = label + '预览';
        library.setAttribute('aria-label', '复用' + label);
        fillLibrary(id, library);
      }
      $('fixed-slots').append(row);
    }
    refresh();
    window.renderRemixCredit($('fixed-credit'), next.attribution);
    const exampleCredit = $('fixed-example-credit');
    exampleCredit.hidden = !next.fixedRemix.exampleAttribution;
    window.renderRemixCredit(exampleCredit, next.fixedRemix.exampleAttribution, '示例素材来自 ');
    load = access(next.id).then(async saved => {
      if (template !== next) return;
      draft = saved;
      refresh();
      if (staleProcess(saved, next.fixedRemix)) {
        try { await pick([exampleSelection('process')]); }
        catch (error) {
          if (template === next) { exampleError = error.message + ' '; refresh(); }
        }
      }
    });
    return load;
  };
};

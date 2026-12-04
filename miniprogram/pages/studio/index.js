const api = require('../../lib/api');
const stages = { QUEUED: '等待生成', VOICE: '正在配音', AVATAR: '正在生成数字人口播', RENDER: '正在合成', REVIEW: '正在审核', READY: '可保存', FAILED: '生成失败' };
const displayJob = job => ({ ...job, status: job.deliveryHeld ? '暂停交付' : stages[job.state] });
const steps = ['门店资料', '产品或菜品', 'AI 网红', '口播文案', '生成视频'];
const guides = [
  { title: '门店环境参考', detail: '拍清门头、店内座位和空间。' },
  { title: '产品拍摄参考', detail: '用近景拍清主推产品，尽量保留自然光。' },
  { title: '网红选角参考', detail: '按风格选形象，再选视频口播语言。' },
  { title: '文案构思参考', detail: '先写重点和语气，生成后可以逐段编辑。' },
  { title: '竖屏成片参考', detail: '从网红开场，到门店环境，再到产品特写。' },
];
const filters = {
  gender: ['不限性别', '女', '男'],
  age: ['不限年龄', '青年', '中年', '银龄'],
  look: ['不限外观', '东亚', '南亚', '非裔', '欧洲', '拉美'],
  skin: ['不限肤色', '浅肤色', '中等肤色', '深肤色'],
  style: ['不限风格', '抖音探店', '小红书日常', 'INS 生活方式'],
};
const defaultFilters = { gender: 0, age: 0, look: 0, skin: 0, style: 0 };
const labels = ['网红开场', '门店环境', '产品介绍'];
const emptyProduct = () => ({ id: '', name: '', detail: '', photos: [] });
const invoke = (method, options) => new Promise((resolve, reject) => tt[method]({ ...options, success: resolve, fail: reject }));

Page({
  data: {
    mode: api.mode, screen: 'create', step: 0, steps, labels, guides, filters, loaded: false, busy: false, message: '',
    store: { name: '', address: '', intro: '' }, savedStore: null, environment: [], products: [], avatars: [],
    product: emptyProduct(), productId: '', avatarId: '', imageAI: false, productPrompt: '', avatarPrompt: '',
    lines: [], approved: false, job: null, history: [], saving: false, idea: '', language: 'zh',
    languages: [{ id: 'zh', name: '普通话' }], scriptAI: false, visibleAvatars: [],
    filterIndexes: { ...defaultFilters }, onlySaved: false, selectedPreset: null, summary: [],
    videoModels: [], videoModelIndex: 0, checkout: null, includeTopic: false,
    templates: [], activeTemplate: null, previewTemplate: null, voices: [], voiceIndex: 0, accents: [], accentIndex: 0,
    dianpingImport: false,
    screenshot: null, cropEdges: [{ id: 'left', name: '左边缘' }, { id: 'top', name: '上边缘' }, { id: 'right', name: '右边缘' }, { id: 'bottom', name: '下边缘' }],
  },
  onLoad() { this.visible = true; if (api.mode === 'preview') this.refresh(true); },
  onShow() {
    this.visible = true;
    if (this.data.screen === 'job' && this.data.job) this.poll(this.data.job.id);
  },
  onHide() { this.visible = false; clearTimeout(this.timer); },
  onUnload() { this.onHide(); },
  setBenefits(benefits) {
    const day = benefits.memberActive && new Date(benefits.memberUntil + 8*3600000).toISOString().slice(0,10);
    this.setData({benefits, benefitsExpiry:day ? ' · 有效至 '+day : ''});
  },
  toggleBenefits() {
    if (this.data.benefitsOpen) return this.setData({benefitsOpen:false,contactInput:'',contactConsent:false});
    return this.act(async()=>{
      this.setBenefits(await api.request('/api/account/benefits'));
      this.setData({benefitsOpen:true});
    });
  },
  inputContact(event) { this.setData({contactInput:event.detail.value}); },
  consentContact(event) { this.setData({contactConsent:event.detail.value.includes('allow')}); },
  saveContact(event) {
    const removing=String(event.currentTarget.dataset.remove)==='1';
    return this.act(async()=>{
      const phone=(this.data.contactInput || '').trim();
      if (!removing && (!/^1[3-9]\d{9}$/.test(phone) || !this.data.contactConsent)) throw new Error('请填写 11 位手机号并确认同意提供。');
      const changes=removing ? {remove:true} : {phone,consent:true};
      try {
        this.setBenefits(await api.request('/api/account/contact','POST',{...changes,contactVersion:this.data.benefits.contactVersion}));
        this.setData({contactInput:'',contactConsent:false});
      } catch(error) {
        if (error.status===409) this.setBenefits(await api.request('/api/account/benefits'));
        throw error;
      }
    });
  },
  async act(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, message: '' });
    try { await action(); }
    catch (error) { this.setData({ message: error.message || '操作未完成，请重试。' }); }
    finally { this.setData({ busy: false }); }
  },
  async refresh(initial = false) {
    try {
      const data = await api.request('/api/studio');
      const draft = data.draft || {};
      const settings = data.settings || {};
      const activeTemplate = data.templates.find(item => item.id === settings.templateId) || null;
      const accents = data.accents.map(item => ({ ...item, label: item.name + (item.available ? '' : ' · 未接通') }));
      const product = data.products.find(item => item.id === draft.productId) || emptyProduct();
      this.setData({
        loaded: true, savedStore: data.store, environment: data.environment, products: data.products,
        avatars: data.avatars, imageAI: data.imageAI, scriptAI: data.scriptAI, languages: data.languages,
        videoModels: data.videoModels, checkout: data.checkout,
        templates: data.templates, voices: data.voices, accents,
        dianpingImport: data.dianpingImport,
        ...(initial ? {
          store: data.store || this.data.store, product, productId: product.id,
          avatarId: draft.avatarId || '', language: draft.language || 'zh',
          idea: draft.idea || '', lines: draft.lines?.length ? draft.lines : ['', '', ''],
          activeTemplate, screen: activeTemplate ? 'create' : 'templates',
          voiceIndex: Math.max(0, data.voices.findIndex(item => item.id === settings.voice)),
          accentIndex: draft.language === 'zh' ? Math.max(0, accents.findIndex(item => item.id === settings.accent && item.available)) : 0,
        } : {}),
      });
      this.filterAvatars();
      this.updateSummary();
    } catch (error) {
      this.setData({ message: error.message || '无法加载工作区。' });
    }
  },
  retryLoad() { this.refresh(true); },
  showTemplates() {
    if (!this.data.loaded || this.data.busy) return;
    clearTimeout(this.timer);
    this.setData({ screen: 'templates', previewTemplate: null, message: '' });
    tt.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  inspectTemplate(event) {
    const template = this.data.templates.find(item => item.id === event.currentTarget.dataset.id);
    this.setData({ previewTemplate: template || null });
  },
  closeTemplate() { this.setData({ previewTemplate: null }); },
  chooseTemplate(event) {
    const template = this.data.templates.find(item => item.id === event.currentTarget.dataset.id);
    return this.act(async () => {
      const voice = template?.voice || 'natural';
      await this.persistSettings(template || null, voice);
      this.invalidateApproval();
      this.setData({
        activeTemplate: template || null, previewTemplate: null, screen: 'create',
        voiceIndex: Math.max(0, this.data.voices.findIndex(item => item.id === voice)),
      });
      if (template) this.setData({ step: 1 });
      else this.showOverview();
      tt.pageScrollTo({ scrollTop: 0, duration: 0 });
    });
  },
  persistSettings(template = this.data.activeTemplate, voice = this.data.voices[this.data.voiceIndex].id) {
    return api.request('/api/studio/settings', 'PUT', {
      templateId: template?.id || '', voice, accent: this.data.accents[this.data.accentIndex].id,
    });
  },
  chooseVoice(event) {
    this.invalidateApproval();
    this.setData({ voiceIndex: Number(event.detail.value) });
  },
  chooseAccent(event) {
    const index = Number(event.detail.value);
    if (!this.data.accents[index]?.available) return this.setData({ message: '接通方言配音服务后可选这个口音。' });
    this.invalidateApproval();
    this.setData({ accentIndex: index, message: '' });
  },
  importPortrait() {
    return this.act(async () => {
      const choice = await invoke('showModal', {
        title: '确认肖像授权', content: '请确认照片中的本人已同意使用其肖像生成探店视频。可选择已保存的授权照片。',
        confirmText: '已获授权',
      });
      if (!choice.confirm) return;
      let chosen;
      try {
        chosen = await invoke('chooseImage', { count: 1, sizeType: ['compressed'], sourceType: ['album'] });
      } catch (error) {
        if (/cancel/i.test(String(error.errMsg))) return;
        if (/auth|permission/i.test(String(error.errMsg))) return this.permissionHelp('相册');
        throw new Error('无法选择照片，请重试。');
      }
      const portrait = await api.upload(chosen.tempFilePaths[0], 'avatar');
      await this.refresh();
      this.invalidateApproval();
      this.setData({ avatarId: portrait.id, onlySaved: true });
      this.filterAvatars();
    });
  },
  importDianping(event) {
    const kind = event.currentTarget.dataset.kind;
    return this.act(async () => {
      const dish = this.data.product.name.trim();
      if (kind === 'product' && !dish) throw new Error('请先填写点评菜单上的菜名。');
      const choice = await invoke('showModal', {
        title: '确认图片使用权', content: '请确认你有权将点评返回的图片用于探店视频。',
        confirmText: '已获授权',
      });
      if (!choice.confirm) return;
      const photo = await api.request('/api/studio/dianping/photo', 'POST', { kind, dish, authorized: true });
      this.invalidateApproval();
      if (kind === 'environment') this.setData({ environment: [...this.data.environment, photo] });
      else this.setData({ 'product.photos': [...this.data.product.photos, photo] });
    });
  },
  pickScreenshot(event) {
    const kind = event.currentTarget.dataset.kind;
    return this.act(async () => {
      let result;
      try {
        result = await invoke('chooseImage', { count: 1, sourceType: ['album'], sizeType: ['original'] });
      } catch (error) {
        const detail = String(error.errMsg || '');
        if (/cancel/i.test(detail)) return;
        if (/auth|permission/i.test(detail)) return this.permissionHelp('相册');
        throw new Error('无法选择截图，请重试。');
      }
      const shot = await api.uploadScreenshot(result.tempFilePaths[0], kind);
      const width = Math.round(Math.min(460, 525 * shot.width / shot.height));
      this.setData({ screenshot: {
        ...shot, kind, index: 0, box: shot.regions[0], adjust: !shot.detected, message: '',
        previewWidth: width, previewHeight: Math.round(width * shot.height / shot.width),
      } });
    });
  },
  chooseScreenshotRegion(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({ 'screenshot.index': index, 'screenshot.box': this.data.screenshot.regions[index], 'screenshot.message': '' });
  },
  toggleCrop() { this.setData({ 'screenshot.adjust': !this.data.screenshot.adjust }); },
  adjustCrop(event) {
    const edge = event.currentTarget.dataset.edge;
    const { left, top, right, bottom } = this.data.screenshot.box;
    const ranges = { left: [0, right - 8], top: [0, bottom - 8], right: [left + 8, 100], bottom: [top + 8, 100] };
    const [min, max] = ranges[edge];
    const value = Math.min(max, Math.max(min, Number(event.detail.value)));
    this.setData({ ['screenshot.box.' + edge]: value });
  },
  closeScreenshot() {
    if (!this.data.busy) this.releaseScreenshot();
  },
  releaseScreenshot() {
    const id = this.data.screenshot?.id;
    this.setData({ screenshot: null });
    if (id) api.request('/api/studio/screenshots/' + id, 'DELETE').catch(() => {});
  },
  saveScreenshot() {
    return this.act(async () => {
      const shot = this.data.screenshot;
      if (!shot) return;
      const { environment, product } = this.data;
      const photos = shot.kind === 'environment' ? environment : product.photos;
      if (shot.kind !== 'avatar' && photos.length >= 6) return this.setData({ 'screenshot.message': '已达到 6 张图片上限。' });
      if (shot.kind === 'avatar') {
        const choice = await invoke('showModal', {
          title: '确认肖像授权', content: '请确认照片中的本人已同意将肖像用于生成探店视频。', confirmText: '已获授权',
        });
        if (!choice.confirm) return;
      }
      try {
        const photo = await api.request('/api/studio/screenshots/' + shot.id + '/import', 'POST', {
          box: shot.box, authorized: shot.kind === 'avatar',
        });
        this.invalidateApproval();
        if (shot.kind === 'avatar') {
          await this.refresh();
          this.setData({ avatarId: photo.id, onlySaved: true });
          this.filterAvatars();
          this.releaseScreenshot();
        } else {
          if (photos.some(item => item.id === photo.id)) return this.setData({ 'screenshot.message': '这个区域已导入，可选择其他区域。' });
          this.setData({ [shot.kind === 'environment' ? 'environment' : 'product.photos']: [...photos, photo] });
          if (shot.regions.length === 1 || photos.length + 1 >= 6) this.releaseScreenshot();
          else this.setData({ 'screenshot.message': '已加入素材，可继续选择其他区域。' });
        }
      } catch (error) {
        this.setData({ 'screenshot.message': error.message || '提取失败，请重试。' });
      }
    });
  },
  field(event) {
    const key = event.currentTarget.dataset.key;
    this.setData({ [key]: event.detail.value });
    this.invalidateApproval();
  },
  go(event) {
    const step = Number(event.currentTarget.dataset.step);
    if (this.data.busy || !this.data.loaded) return;
    this.setData({ step, message: '' });
    tt.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  updateSummary() {
    const { savedStore, environment, product, avatars, avatarId, lines, idea } = this.data;
    const avatar = avatars.find(item => item.id === avatarId);
    this.setData({ summary: [
      [savedStore?.name, environment.length ? environment.length + ' 张图' : ''].filter(Boolean).join(' · ') || '待填写',
      product.id ? (product.name || '未命名产品') + ' · ' + product.photos.length + ' 张图' : '待填写',
      avatar?.name || '待选择',
      lines.some(line => line.trim()) ? '已有口播稿' : idea.trim() ? '已保存想法' : '待填写',
      '检查素材并生成',
    ] });
  },
  async persistStore() {
    const store = await api.request('/api/studio/store', 'PUT', this.data.store);
    this.setData({ savedStore: store, store });
  },
  saveStep(event) {
    return this.act(async () => {
      const { step, avatarId, language, idea, lines } = this.data;
      if (step === 1) await this.persistStore();
      if (step === 2) await this.persistProduct();
      if (step === 3) {
        await api.request('/api/studio/draft/avatar', 'PUT', { avatarId, language });
        await this.persistSettings();
      }
      if (step === 4) await api.request('/api/studio/draft/copy', 'PUT', { idea, lines });
      if (event?.currentTarget?.dataset.advance && step < 5) {
        this.setData({ step: step + 1, message: '' });
        tt.pageScrollTo({ scrollTop: 0, duration: 0 });
      } else this.showOverview();
    });
  },
  async permissionHelp(kind) {
    const choice = await invoke('showModal', {
      title: '需要' + kind + '权限',
      content: '请在小程序设置中允许访问' + kind + '。如果系统仍阻止访问，请到手机设置里为抖音开启权限。',
      confirmText: '打开设置',
    }).catch(() => ({}));
    if (choice.confirm) await invoke('openSetting', {}).catch(() => {});
  },
  pick(event) {
    const { kind, source = 'album' } = event.currentTarget.dataset;
    const isEnvironment = kind === 'environment';
    const count = 6 - (isEnvironment ? this.data.environment.length : this.data.product.photos.length);
    if (count < 1) return this.setData({ message: '最多添加 6 张照片。' });
    return this.act(async () => {
      let result;
      try {
        result = await invoke('chooseImage', { count: source === 'camera' ? 1 : count, sizeType: ['compressed'], sourceType: [source] });
      } catch (error) {
        const detail = String(error.errMsg || error.message || '');
        if (/cancel/i.test(detail)) return;
        if (/not declared/i.test(detail)) throw new Error('当前版本尚未声明该隐私能力。');
        if (/auth|permission/i.test(detail)) return this.permissionHelp(source === 'camera' ? '相机' : '相册');
        throw new Error('无法选择照片，请重试。');
      }
      this.invalidateApproval();
      for (const path of result.tempFilePaths) {
        const photo = await api.upload(path, kind);
        if (isEnvironment) this.setData({ environment: [...this.data.environment, photo] });
        else this.setData({ 'product.photos': [...this.data.product.photos, photo] });
      }
    });
  },
  removeEnvironment(event) {
    return this.act(async () => {
      const id = event.currentTarget.dataset.id;
      await api.request('/api/studio/environment/' + id, 'DELETE');
      this.setData({ environment: this.data.environment.filter(photo => photo.id !== id) });
      this.invalidateApproval();
    });
  },
  removeProductPhoto(event) {
    this.invalidateApproval();
    this.setData({ 'product.photos': this.data.product.photos.filter(photo => photo.id !== event.currentTarget.dataset.id) });
  },
  selectProduct(event) {
    const product = this.data.products.find(item => item.id === event.currentTarget.dataset.id);
    if (product) {
      if (product.id !== this.data.productId) this.invalidateApproval();
      this.setData({ product, productId: product.id, message: '' });
    }
  },
  newProduct() {
    this.invalidateApproval();
    this.setData({ product: emptyProduct(), productId: '', productPrompt: '', message: '' });
  },
  async persistProduct() {
    const { id, name, detail, photos } = this.data.product;
    if (!id && !name.trim() && !detail.trim() && !photos.length) {
      await api.request('/api/studio/draft/product', 'PUT', { productId: '' });
      return;
    }
    const product = await api.request('/api/studio/products', 'POST', {
      ...(id ? { id } : {}), name, detail, photos: photos.map(photo => photo.id), select: true,
    });
    this.setData({
      product, productId: product.id,
      products: [product, ...this.data.products.filter(item => item.id !== product.id)],
    });
  },
  generateImage(event) {
    const kind = event.currentTarget.dataset.kind;
    return this.act(async () => {
      const product = kind === 'product';
      if (product && this.data.product.photos.length >= 6) throw new Error('请先移除一张产品图。');
      const prompt = (product ? this.data.productPrompt : this.data.avatarPrompt).trim();
      if (!prompt) throw new Error('请先描述希望生成的画面。');
      const reference = product && this.data.product.photos.find(photo => !photo.generated);
      const image = await api.generateImage({ kind, prompt, ...(reference ? { referenceId: reference.id } : {}) });
      this.invalidateApproval();
      if (product) this.setData({ 'product.photos': [...this.data.product.photos, image] });
      else {
        await this.refresh();
        this.setData({ avatarId: image.id, avatarPrompt: '', onlySaved: true });
        this.filterAvatars();
      }
    });
  },
  selectAvatar(event) {
    this.invalidateApproval();
    const id = event.currentTarget.dataset.id;
    this.setData({ avatarId: id === this.data.avatarId ? '' : id });
    this.filterAvatars();
  },
  filterAvatars() {
    const { avatars, avatarId, onlySaved, filterIndexes } = this.data;
    const visibleAvatars = avatars.filter(avatar => onlySaved ? avatar.saved :
      Object.keys(filters).every(key => !filterIndexes[key] || avatar[key] === filters[key][filterIndexes[key]]));
    const selectedPreset = visibleAvatars.find(avatar => avatar.id === avatarId && avatar.id.startsWith('host-'));
    this.setData({ visibleAvatars, selectedPreset: selectedPreset || null });
  },
  filterChange(event) {
    this.setData({ ['filterIndexes.' + event.currentTarget.dataset.key]: Number(event.detail.value) });
    this.filterAvatars();
  },
  toggleLibrary() {
    this.setData({ onlySaved: !this.data.onlySaved, filterIndexes: { ...defaultFilters } });
    this.filterAvatars();
  },
  saveAvatar() {
    return this.act(async () => {
      const avatar = this.data.avatars.find(item => item.id === this.data.avatarId);
      if (!avatar) throw new Error('请先选择一位网红。');
      if (avatar.id.indexOf('host-') !== 0) return;
      const result = await api.request('/api/studio/avatars/' + avatar.id, 'PUT', { saved: !avatar.saved });
      this.setData({ avatars: this.data.avatars.map(item => item.id === avatar.id ? { ...item, saved: result.saved } : item) });
      this.filterAvatars();
      tt.showToast({ title: result.saved ? '已加入我的网红库' : '已取消收藏', icon: 'none' });
    });
  },
  chooseLanguage(event) {
    this.invalidateApproval();
    const language = event.currentTarget.dataset.id;
    this.setData({ language, ...(language !== 'zh' ? { accentIndex: 0 } : {}) });
  },
  invalidateApproval() {
    this.pendingOrder = null;
    this.setData({ approved: false });
  },
  draft(event) {
    return this.act(async () => {
      if (!this.data.idea.trim()) throw new Error('先写一句你想拍的内容。');
      const result = await api.request('/api/draft', 'POST', {
        studio: true, productId: this.data.productId, idea: this.data.idea.trim(), language: this.data.language,
        templateId: this.data.activeTemplate?.id || '', direct: Boolean(event?.currentTarget?.dataset.direct),
      });
      this.invalidateApproval();
      this.setData({ lines: result.lines });
    });
  },
  setLine(event) {
    this.invalidateApproval();
    this.setData({ ['lines[' + event.currentTarget.dataset.index + ']']: event.detail.value });
  },
  confirm() {
    this.pendingOrder = null;
    this.setData({ approved: !this.data.approved });
  },
  chooseVideoModel(event) {
    this.pendingOrder = null;
    this.setData({ videoModelIndex: Number(event.detail.value) });
  },
  toggleTopic() {
    this.pendingOrder = null;
    this.setData({ includeTopic: !this.data.includeTopic });
  },
  render() {
    return this.act(async () => {
      const { environment, product, avatarId, lines, approved } = this.data;
      const missing = [];
      if (!environment.length) missing.push('门店环境照');
      if (!product.photos.length) missing.push('产品图');
      if (missing.length) throw new Error('请先补充' + missing.join('和') + '。');
      if (!avatarId) throw new Error('请先选择一位 AI 网红。');
      if (lines.length !== 3 || !lines.some(line => line.trim()) ||
          (!this.data.activeTemplate && lines.some(line => !line.trim()))) throw new Error('请先填写或生成口播文案。');
      if (!approved) throw new Error('请确认素材可用、内容真实。');
      const { checkout, includeTopic, videoModels, videoModelIndex, productId, language } = this.data;
      if (!checkout) throw new Error('正式视频生成服务暂未开放。');
      if (!this.pendingOrder || this.pendingOrder.expires <= Date.now()) {
        this.pendingOrder = await api.request('/api/studio/checkout', 'POST', {
          productId, avatarId, lines, confirmed: true, language,
          videoModel: videoModels[videoModelIndex].id, topic: includeTopic ? checkout.topic : '',
          templateId: this.data.activeTemplate?.id || '', voice: this.data.voices[this.data.voiceIndex].id,
          accent: this.data.accents[this.data.accentIndex].id,
        });
      }
      const order = this.pendingOrder;
      const choice = await invoke('showModal', {
        title: '模拟支付 ¥' + (order.amount / 100).toFixed(2),
        content: order.topic ? '成片开头将显示 ' + order.topic + '。当前为本地测试订单。' : '本地测试订单，确认后生成视频。',
        confirmText: '模拟支付',
      });
      if (!choice.confirm) return;
      const job = await api.request('/api/studio/checkout/' + order.id, 'POST', {});
      this.invalidateApproval();
      this.setData({ includeTopic: false });
      this.openJob(job);
    });
  },
  showCreate() {
    if (this.data.screen === 'create' && this.data.step > 0) return this.saveStep();
    this.showOverview();
  },
  showOverview() {
    clearTimeout(this.timer);
    this.updateSummary();
    this.setData({ screen: 'create', step: 0, message: '' });
    tt.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  async showHistory() {
    clearTimeout(this.timer);
    this.setData({ screen: 'history', message: '' });
    try {
      const jobs = await api.request('/api/jobs');
      this.setData({ history: jobs.map(displayJob) });
    } catch (error) { this.setData({ message: error.message }); }
  },
  hideBrokenPoster(event) {
    this.setData({ ['history[' + event.currentTarget.dataset.index + '].posterUrl']: '' });
  },
  selectJob(event) {
    const job = this.data.history[event.currentTarget.dataset.index];
    if (job) this.openJob(job);
  },
  openJob(job) {
    this.setData({ screen: 'job', job: displayJob(job), message: '' });
    this.poll(job.id);
  },
  async poll(id) {
    clearTimeout(this.timer);
    if (this.data.screen !== 'job') return;
    const pollVersion = this.pollVersion = (this.pollVersion || 0) + 1;
    try {
      const job = await api.request('/api/jobs/' + id);
      if (this.data.screen !== 'job' || this.data.job.id !== id || pollVersion !== this.pollVersion) return;
      // Keep an actively playing video's src stable while its short-lived signature rotates.
      const current = this.data.job;
      if (job.state !== 'READY' || current.state !== 'READY' || Boolean(job.deliveryHeld) !== Boolean(current.deliveryHeld) || !current.videoUrl) {
        this.setData({ job: displayJob(job), message: '' });
      } else if (this.data.message) this.setData({ message: '' });
      if (job.deliveryHeld || job.state === 'READY') {
        if (this.visible) this.timer = setTimeout(() => this.poll(id), 15000);
        return;
      }
      if (job.state === 'FAILED') return;
    } catch (error) {
      if (this.data.screen !== 'job' || this.data.job.id !== id || pollVersion !== this.pollVersion) return;
      if ([401,403,404].includes(error.status)) {
        this.setData({ job:{...this.data.job,videoUrl:null,previewUrl:null,posterUrl:null,deliveryHeld:true,status:'不可访问'},message:error.message });
        return;
      }
      this.setData({ message: error.message });
    }
    if (this.visible) this.timer = setTimeout(() => this.poll(id), 3000);
  },
  async videoFile(id) {
    const job = await api.request('/api/jobs/' + id);
    if (job.deliveryHeld) {
      if (this.data.screen === 'job' && this.data.job?.id === id) this.openJob(job);
      throw new Error('此视频已暂停交付，请稍后查看。');
    }
    if (!job.videoUrl) throw new Error('成片暂不可下载，请稍后查看。');
    const file = await invoke('downloadFile', { url: job.videoUrl });
    if (file.statusCode !== 200 || !file.tempFilePath) throw new Error('下载未完成，请重试。');
    return file.tempFilePath;
  },
  async save(event) {
    if (this.data.saving || this.data.job.state !== 'READY' || this.data.job.deliveryHeld) return;
    const edit = event.currentTarget.dataset.edit;
    this.setData({ saving: true, message: '' });
    try {
      const filePath = await this.videoFile(this.data.job.id);
      await invoke('saveVideoToPhotosAlbum', { filePath });
      if (edit) {
        await invoke('showModal', { title: '成片已保存', content: '打开剪映，选择「开始创作」，从相册选择刚保存的视频。', showCancel: false });
      } else tt.showToast({ title: '已保存到相册', icon: 'success' });
    } catch (error) {
      if (/auth|permission/i.test(String(error.errMsg))) {
        await this.permissionHelp('相册');
      } else this.setData({ message: error.message || '保存未完成，请在抖音真机重试。' });
    } finally { this.setData({ saving: false }); }
  },
  async onUploadDouyinVideo() {
    if (this.data.screen !== 'job' || this.data.job?.state !== 'READY') throw new Error('请先打开已完成的作品。');
    if (this.data.job.deliveryHeld) throw new Error('此视频已暂停交付，请稍后查看。');
    try {
      return {
        videoPath: await this.videoFile(this.data.job.id), anchorType: 'none',
        success: () => tt.showToast({ title: '已提交发布', icon: 'success' }),
        fail: () => this.setData({ message: '发布未完成，可重试或保存后从抖音相册发布。' }),
      };
    } catch (error) {
      this.setData({ message: error.message || '无法准备发布，请尝试保存后发布。' });
      throw error;
    }
  },
  publishHelp() {
    tt.showModal({ title: '在抖音中发布', content: '请在抖音真机打开小程序，进入作品页后使用一键发布。也可以保存视频后从相册发布。', showCancel: false });
  },
  copyTopic() {
    if (this.data.job?.topic) tt.setClipboardData({ data: this.data.job.topic });
  },
  nextProduct() {
    this.invalidateApproval();
    this.setData({ screen: 'create', step: 2, approved: false, job: null, message: '', includeTopic: false });
    this.newProduct();
  },
});

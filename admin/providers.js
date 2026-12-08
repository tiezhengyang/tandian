import { escape } from './views.js';

const keySources = {
  deployment: '当前使用部署密钥',
  stored: '当前使用后台保存的密钥',
  empty: '尚未配置密钥',
};

export function renderProviders({ content, data, api, notify, reload, signal }) {
  const useForGeneration = data.videoOptions.includes('apimart');
  content.innerHTML = `<section class="panel provider-settings"><div class="section-head"><div>
    <h2>APIMart 账号</h2><p class="hint">${useForGeneration
      ? '文案、生图和视频共用一把密钥。更换账号时，在下方填写新账号的密钥。'
      : '此服务可预存 APIMart 密钥。Android 出片服务使用其所在实例保存的密钥。'}</p>
    </div></div><div class="section-body"><form data-provider-form="update" class="service-form provider-form">
    <div class="credential-fields">
      <label class="field"><span>APIMart API 密钥</span>
        <input name="key-apimart" type="password" required maxlength="512" autocomplete="new-password" spellcheck="false"
          aria-describedby="apimart-source" placeholder="填写新账号的 API Key"></label>
      <p class="hint" id="apimart-source"></p>
      <label class="field"><span>变更原因</span><textarea name="reason" required maxlength="200" placeholder="例如：更换出片账号"></textarea></label>
      <p class="form-error" role="alert" hidden></p><button type="submit" class="primary" disabled>保存 APIMart 密钥</button></div>
      <aside class="provider-readiness" aria-label="密钥发布条件"><h3>发布条件</h3>
      <dl><div><dt>新生成开关</dt><dd data-paused></dd></div><div><dt>在途图片与视频</dt><dd data-active></dd></div>
      <div><dt>密钥版本</dt><dd data-version></dd></div></dl>
      <p class="hint" data-provider-status role="status"></p>
      <button type="button" class="secondary" data-reconcile hidden>核对并采用最新版本</button>
      <div class="readiness-actions"><button type="button" class="text-link" data-check>重新检查发布条件</button>
      <a href="#controls">打开服务开关</a></div></aside>
    </form>${data.deployment?`<p class="hint">当前实例模型：视频 <code>${escape(data.deployment.video)}</code> · 文案 <code>${escape(data.deployment.text)}</code> · 生图 <code>${escape(data.deployment.image)}</code></p>`:''}</div></section>`;
  const form = content.querySelector('[data-provider-form]');
  const submit = form.querySelector('[type=submit]');
  const status = form.querySelector('[data-provider-status]');
  const error = form.querySelector('.form-error');
  const reconcile = form.querySelector('[data-reconcile]');
  let baseline = data, canSave = false, saving = false, checkNumber = 0;

  function showStatus(latest) {
    const stale = latest.version !== baseline.version;
    canSave = !stale && latest.generationPaused && latest.activeJobs === 0;
    submit.disabled = saving || !canSave;
    reconcile.hidden = !stale;
    form.querySelector('#apimart-source').textContent = keySources[latest.keys.apimart] + '。已保存的密钥不会回显。';
    form.querySelector('[data-paused]').textContent = latest.generationPaused ? '已暂停' : '已开启';
    form.querySelector('[data-active]').textContent = latest.activeJobs + ' 项';
    form.querySelector('[data-version]').textContent = 'v' + latest.version;
    status.textContent = stale ? '其他管理员已更新至 v' + latest.version + '。输入内容已保留，核对后可继续保存。' :
      canSave ? '可以保存密钥。保存后可在服务开关恢复生成。' :
      latest.generationPaused ? '等待在途任务完成后，重新检查发布条件。' :
      '请先暂停新生成，等在途任务完成后保存密钥。';
  }
  async function check() {
    const number = ++checkNumber;
    try {
      const latest = await api('providers', { signal });
      if (number !== checkNumber || signal.aborted) return;
      showStatus(latest);
      return latest;
    } catch (err) {
      if (number !== checkNumber || signal.aborted) return;
      canSave = false;
      submit.disabled = true;
      status.textContent = err.message;
    }
  }
  showStatus(data);
  form.querySelector('[data-check]').addEventListener('click', check);
  reconcile.addEventListener('click', async () => {
    const reviewed = form.querySelector('[data-version]').textContent;
    reconcile.disabled = true;
    try {
      const latest = await check();
      if (!latest || reviewed !== 'v' + latest.version) return;
      baseline = latest;
      error.hidden = true;
      showStatus(latest);
      notify('已核对 v' + latest.version + '，请确认后保存密钥');
    } finally { reconcile.disabled = false; }
  });
  window.addEventListener('focus', check, { signal });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    event.stopPropagation();
    if (!canSave || saving || signal.aborted) return;
    error.hidden = true;
    const key = form.elements['key-apimart'].value.trim();
    if (!key || !form.elements.reason.value.trim()) {
      error.textContent = '请填写 APIMart 密钥和变更原因。';
      error.hidden = false;
      return;
    }
    saving = true;
    submit.disabled = true;
    form.elements['key-apimart'].disabled = true;
    form.elements.reason.disabled = true;
    try {
      await api('providers', { method: 'PUT', signal, body: {
        version: baseline.version, reason: form.elements.reason.value.trim(), keys: { apimart: key },
        video: useForGeneration ? 'apimart' : baseline.video,
        creative: useForGeneration ? 'apimart' : baseline.creative,
      } });
      form.reset();
      if (!signal.aborted) { notify('APIMart 密钥已保存'); await reload(); }
    } catch (err) {
      if (signal.aborted) return;
      error.textContent = err.message;
      error.hidden = false;
      if (err.status === 409) {
        const latest = await check();
        if (latest && baseline.version !== latest.version) error.hidden = true;
      }
    } finally {
      saving = false;
      if (!signal.aborted) {
        submit.disabled = !canSave;
        form.elements['key-apimart'].disabled = false;
        form.elements.reason.disabled = false;
      }
    }
  });
}

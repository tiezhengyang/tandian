import { escape } from './views.js';
import { renderProviders } from './providers.js';

export async function renderManagement(page) {
  if (page.section === 'providers') return renderProviders(page);
  const {data, content, api, reload, notify, signal} = page;
  let accounts = data.items, migratedRoles = data.migratedRoles;
  const roles = {admin:'管理员', operator:'运营员'};
  const rows = () => accounts.map(item => `<tr><td><strong>${escape(item.name)}</strong><small class="subline">${escape(item.username)}</small></td>
    <td>${roles[item.role]}</td><td><span class="badge ${item.enabled?'good':''}">${item.enabled?'已启用':'已停用'}</span></td>
    <td><button type="button" class="text-link" aria-label="编辑 ${escape(item.username)}" data-edit="${escape(item.id)}">编辑</button></td></tr>`).join('');
  content.innerHTML = `<section class="panel staff-directory"><div class="section-head"><div><h2>工作人员</h2><p>管理员可分配权限，运营员可处理复核、售后与对账跟进。</p></div>
    <button type="button" id="new-staff" class="primary">添加个人账号</button></div>
    ${accounts.length?`<div class="table-scroll" role="region" aria-label="工作人员账号表" tabindex="0"><table><thead><tr><th scope="col">姓名 / 登录账号</th><th scope="col">岗位角色</th><th scope="col">账号状态</th><th scope="col">操作</th></tr></thead><tbody>${rows()}</tbody></table></div>`:
      '<p class="staff-empty">尚无个人账号。添加后，操作日志会记录经办人。</p>'}</section>
    <section class="panel" id="staff-editor" hidden></section>`;
  const editor = content.querySelector('#staff-editor');
  function edit(item) {
    editor.hidden = false;
    editor.innerHTML = `<div class="section-head"><h2>${item?'编辑个人账号':'添加个人账号'}</h2></div><div class="section-body">
      <form class="case-form staff-form"><label class="field"><span>登录账号</span><input name="username" autocomplete="off" maxlength="40"
        pattern="[a-z][a-z0-9._\\-]{2,39}" placeholder="3–40 位，小写字母开头" value="${escape(item?.username||'')}" ${item?'disabled':'required'}></label>
      <label class="field"><span>姓名</span><input name="name" maxlength="64" required value="${escape(item?.name||'')}"></label>
      <label class="field"><span>岗位角色</span><select name="role"><option value="operator">运营员</option><option value="admin">管理员</option></select></label>
      ${item?'<label class="field"><span>账号状态</span><select name="enabled"><option value="1">启用</option><option value="0">停用</option></select></label>':''}
      <label class="field field-wide"><span>${item?'新口令（选填）':'独立口令'}</span><input type="password" name="password" minlength="16" maxlength="256" autocomplete="new-password" placeholder="${item?'留空沿用当前口令':'16–256 个字符'}" ${item?'':'required'}></label>
      <p class="hint" data-migration></p>
      <label class="field field-wide"><span>操作原因</span><textarea name="reason" maxlength="200" required></textarea></label>
      <p class="form-error" role="alert" hidden></p><div class="actions"><button type="submit" class="primary">保存账号</button>
      <button type="button" class="secondary" data-cancel>取消</button></div></form></div>`;
    const form = editor.querySelector('form');
    form.elements.role.value = item?.role || 'operator';
    if (item) form.elements.enabled.value = item.enabled ? '1':'0';
    function describe() {
      const role = form.elements.role.value;
      form.querySelector('[data-migration]').textContent = migratedRoles.includes(role) || (item && form.elements.enabled.value === '0')
        ? (item ? '更新账号资料后，原登录会话将失效。' : '账号启用后，工作人员可使用个人账号和口令登录。')
        : '启用该账号后，原'+roles[role]+'共享口令及其登录会话将停用。请先保管好新口令。';
    }
    form.elements.role.onchange = describe;
    if (item) form.elements.enabled.onchange = describe;
    describe();
    form.querySelector('[data-cancel]').onclick=()=>{ editor.replaceChildren(); editor.hidden=true;
      (item ? content.querySelector(`[data-edit="${item.id}"]`) : content.querySelector('#new-staff'))?.focus(); };
    form.onsubmit = async event => {
      event.preventDefault();
      event.stopPropagation();
      const button = form.querySelector('[type=submit]');
      if (button.disabled) return;
      const body = Object.fromEntries(new FormData(form));
      if (item) {
        body.enabled = body.enabled==='1';
        body.version = item.version;
        if (!body.password) delete body.password;
      }
      const error = form.querySelector('.form-error');
      error.hidden=true;
      const toDisable = [...form.elements, ...content.querySelectorAll('#new-staff,[data-edit]')].filter(el=>!el.disabled);
      toDisable.forEach(el=>{el.disabled=true;});
      try {
        const result = await api(item?'staff/'+item.id:'staff',{method:item?'PUT':'POST',body,signal});
        if (signal.aborted || !form.isConnected) return;
        form.elements.password.value='';
        if (result.loginRequired) { location.reload(); return; }
        if (result.changed===false) { notify('资料与当前账号一致，无需保存'); return; }
        await reload(); notify('个人账号已保存');
      } catch (e) {
        if (signal.aborted || !form.isConnected) return;
        error.textContent=e.message;
        error.hidden=false;
        if (item && e.code==='STAFF_VERSION_CONFLICT') {
          try {
            const fresh = await api('staff',{signal});
            if (signal.aborted || !form.isConnected) return;
            const next = fresh.items.find(account=>account.id===item.id);
            if (!next) { error.textContent='账号已不存在，请返回工作人员列表。'; return; }
            if (body.name.trim()===item.name) form.elements.name.value=next.name;
            if (body.role===item.role) form.elements.role.value=next.role;
            if (body.enabled===item.enabled) form.elements.enabled.value=next.enabled?'1':'0';
            item=next; accounts=fresh.items; migratedRoles=fresh.migratedRoles;
            content.querySelector('.staff-directory tbody').innerHTML=rows();
            describe();
            error.textContent='其他管理员已更新资料。当前记录为「'+next.name+' · '+roles[next.role]+' · '+(next.enabled?'启用':'停用')+'」。你的修改和原因已保留，请核对后保存。';
            button.textContent='核对后保存';
          } catch (refreshError) {
            if (!signal.aborted) error.textContent='暂时无法读取最新资料。草稿已保留，可再次提交以重新核对。';
          }
        }
      }
      finally { toDisable.forEach(el=>{el.disabled=false;}); }
    };
    form.querySelector('input:not(:disabled)').focus();
  }
  content.querySelector('#new-staff').onclick=()=>edit(null);
  content.querySelector('.staff-directory').addEventListener('click', event=>{
    const button=event.target.closest('[data-edit]');
    if (button) edit(accounts.find(item=>item.id===button.dataset.edit));
  });
  if (page.id) {
    const account = accounts.find(item => item.id === page.id);
    if (account) edit(account);
    else notify('找不到该工作人员');
  }
}

import { compactId, empty, escape as e, href } from './views.js';

const names={'points.credit':'增加积分','points.debit':'扣减积分','membership.grant':'开通 / 续期会员',
  'membership.revoke':'撤销会员','user.ban':'封禁账户','user.unban':'解除封禁'};
const date=n=>n==null?'—':new Date(n).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
const url=(owner,params={})=>e(href('users',params,owner));
const idText=value=>`<span class="identifier">${e(value)}</span>`;
const badge=(label,tone)=>`<span class="badge ${tone}">${e(label)}</span>`;
const member=item=>item.memberActive?item.memberLabel:(item.memberUntil?'已结束':'未开通');
const field=(title,html,cls='')=>`<label class="field ${cls}"><span>${title}</span>${html}</label>`;
const points=new Intl.NumberFormat('zh-CN');
const button=(title,type='button',cls='secondary',extra='')=>`<button type="${type}" class="${cls}" ${extra}>${title}</button>`;
const errorBox='<p class="form-error" role="alert" hidden></p>';
function options(values,current) {
  return Object.entries(values).map(([v,k])=>`<option value="${e(v)}"${v===current?' selected':''}>${e(k)}</option>`).join('');
}
function footer(result,attr) {
  const pages=Math.max(1,Math.ceil(result.total/result.pageSize));
  return `<div class="footer-row"><span>共 ${points.format(result.total)} 条记录</span>${pages>1?`<div class="pager">${button('上一页','button','secondary',attr+'="'+(result.page-1)+'" '+(result.page<=1?'disabled':''))}<span>${result.page} / ${pages}</span>${button('下一页','button','secondary',attr+'="'+(result.page+1)+'" '+(result.page>=pages?'disabled':''))}</div>`:''}</div>`;
}
function userList(data,params) {
  const rows=data.items.map(row=>`<tr><td><a class="record-link" href="${url(row.owner,params)}">${row.storeName?e(row.storeName):'用户 '+e(row.owner.slice(-6))}</a><small class="subline">${compactId(row.owner)}</small></td>
    <td class="record-phone" data-label="联系手机">${e(row.contactMasked || '未提供')}</td><td data-label="账户状态">${badge(row.banned?'已封禁':'正常',row.banned?'bad':'good')}</td><td data-label="会员">${e(member(row))}</td><td class="record-number" data-label="积分余额">${points.format(row.points)}</td><td class="nowrap" data-label="最近登录">${date(row.lastLogin)}</td></tr>`).join('');
  const filtered=Boolean(params.q || params.status);
  return `<section class="panel records-panel user-records"><form class="filters" id="user-filters">${field('搜索用户',`<input type="search" name="q" maxlength="160" value="${e(params.q)}" placeholder="用户编号、店名或手机号后四位">`,'search-field')}
    ${field('账户筛选',`<select name="status">${options({'':'全部用户',active:'正常账户',banned:'已封禁',member:'有效会员'},params.status)}</select>`)}
    ${button('查询','submit')}${params.q||params.status?'<a class="text-link" href="#users">清除筛选</a>':''}${errorBox}</form>
    ${rows?`<div class="table-scroll" tabindex="0" role="region" aria-label="用户列表"><table><thead><tr><th scope="col">门店 / 用户编号</th><th scope="col">联系手机</th><th scope="col">账户状态</th><th scope="col">会员</th><th scope="col" class="record-number">积分余额</th><th scope="col">最近登录</th></tr></thead><tbody>${rows}</tbody></table></div>`:empty(filtered?'没有符合条件的用户':'暂无用户记录',filtered?'可更换用户编号、店名或手机号后四位，或调整账户筛选。':'用户登录或产生业务记录后，可在这里查看账户。')}
    ${footer(data,'data-page')}</section>`;
}
function ledger(history,plans) {
  const rows=history.items.map(row=>`<tr><td><strong>${e(names[row.action] || row.action)}</strong><small class="subline">${date(row.created)}</small></td><td>${idText(row.reference)}</td>
    <td>${row.delta!=null?e((row.delta>0?'+':'')+row.delta+' 分（累计入账 '+row.balance+' 分）'):'—'}${row.plan?`<small class="subline">${e(plans[row.plan]?.label || row.plan)} · ${row.action==='membership.revoke'?'结束于':'到期'} ${date(row.nextUntil)}</small>`:''}</td>
    <td>${e(row.actor)}<small class="subline reason">${e(row.reason)}</small></td></tr>`).join('');
  return (rows?`<div class="table-scroll" tabindex="0" role="region" aria-label="账户变动"><table><thead><tr><th>操作 / 时间</th><th>业务单号</th><th>权益变动</th><th>经办人 / 原因</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p class="empty">尚无账户调整单据。</p>')+footer(history,'data-ledger-page');
}
function usageHistory(items = []) {
  const usageKinds = { video: 'AI 视频', image: 'AI 生图' };
  const usageStates = { READY: ['已扣减', 'good'], FAILED: ['失败已退还', ''] };
  const rows = items.map(row => {
    const [stLabel, stTone] = usageStates[row.state] || ['冻结中', 'wait'];
    return `<tr>
      <td><a class="record-link" href="${e(href('jobs',{},row.id))}">${e(row.title || '生成任务')}</a><small class="subline">${e(usageKinds[row.kind] || row.kind)} · ${date(row.created)}</small></td>
      <td class="record-number">${row.currency === 'points'
        ? (row.state === 'FAILED' ? e(`已退还（原 ${points.format(row.amount)} 分）`) : e('-' + points.format(row.amount) + ' 积分'))
        : e('¥' + ((row.amount || 0) / 100).toFixed(2))}</td>
      <td>${badge(stLabel, stTone)}</td>
    </tr>`;
  }).join('');
  return rows
    ? `<div class="table-scroll" tabindex="0" role="region" aria-label="生成消费流水"><table><thead><tr><th>任务 / 时间</th><th class="record-number">消耗额度</th><th>计费状态</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="empty">尚无视频或生图积分消耗记录。</p>';
}
function manageForm(user,plans) {
  const available={'points.credit':names['points.credit'],'points.debit':names['points.debit'],'membership.grant':names['membership.grant']};
  if (user.memberActive) available['membership.revoke']=names['membership.revoke'];
  const statusAction=user.banned?'user.unban':'user.ban'; available[statusAction]=names[statusAction];
  const planOptions=Object.fromEntries(Object.entries(plans).filter(([k])=>!user.memberActive || k===user.memberPlan).map(([k,p])=>[k,p.label+' · '+points.format(p.points)+' 积分 / 期']));
  return `<section class="panel"><div class="section-head"><h2>调整账户</h2></div><div class="section-body"><form id="user-action" class="case-form account-adjust">
    ${field('操作',`<select name="action">${options(available,'points.credit')}</select>`)}
    <div data-field="amount">${field('积分数量','<input name="amount" type="number" required min="1" step="1" inputmode="numeric">')}</div>
    <div data-field="plan" hidden>${field('会员套餐',`<select name="plan" required>${options(planOptions,user.memberPlan || 'monthly')}</select>`)}</div>
    <p class="hint" data-effect></p>${field('业务单号','<input name="reference" required maxlength="80" placeholder="填写可追溯的业务凭证编号">')}
    ${field('操作原因','<textarea name="reason" required maxlength="200" placeholder="填写调整依据，请勿填写手机号或凭据"></textarea>')}
    ${errorBox}${button('核对操作','submit','primary')}<div class="account-confirm" data-confirm hidden><h3>核对本次调整</h3><p class="reason" data-summary></p>${button('确认执行','button','primary','data-apply')} ${button('返回修改','button','secondary','data-edit')}</div></form></div></section>`;
}
function facts(user,canWrite) {
  const entries=[['用户编号',idText(user.owner)],['联系手机',e(user.contactMasked || '未提供')],['首次登录记录',date(user.firstLogin)],['最近登录',date(user.lastLogin)]];
  const reveal=user.contactMasked && canWrite?`<details id="contact-reveal"><summary>查看完整联系方式</summary><form class="case-form">${field('查看原因','<textarea name="reason" maxlength="200" required placeholder="填写联系该用户的业务原因"></textarea>')}
    ${errorBox}${button('记录原因并查看','submit','secondary')}<output class="reason" hidden></output></form></details>`:'';
  const stats = `累计 ${points.format(user.earnedPoints ?? user.points)} · 冻结 ${points.format(user.heldPoints ?? 0)} · 已用 ${points.format(user.spentPoints ?? 0)}`;
  return `<section class="panel account-profile"><div class="section-head"><h2>${e(user.storeName || '用户 '+user.owner.slice(-6))}</h2>${badge(user.banned?'已封禁':'正常账户',user.banned?'bad':'good')}</div>
    <dl class="account-balances"><div><dt>可用积分余额</dt><dd>${points.format(user.points)} <small>分</small></dd><small>${e(stats)}</small></div><div><dt>会员权益</dt><dd>${e(member(user))}</dd>${user.memberUntil?`<small>${user.memberActive?'到期':'结束'} · ${date(user.memberUntil)}</small>`:''}</div></dl><dl class="facts">${entries.map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    <div class="section-body">${user.contactSource?'<p class="hint">'+e(user.contactSource)+(user.contactChanged?' · '+date(user.contactChanged):'')+'</p>':''}${reveal}
    <p><a class="text-link" href="${e(href('jobs',{q:user.owner}))}">查看任务</a>　<a class="text-link" href="${e(href('orders',{q:user.owner}))}">查看订单</a></p></div></section>`;
}
function showError(form, message) {
  const box=form.querySelector('.form-error'); box.hidden=!message; box.textContent=message;
}
export function renderUsers({id,params,data,content,api,session,notify,reload,signal}) {
  if (!id) {
    const lastPage=Math.max(1,Math.ceil(data.total/data.pageSize));
    if (data.page>lastPage) {location.replace(href('users',{...params,page:lastPage}));return;}
    content.innerHTML=userList(data,params);
    const filters=content.querySelector('#user-filters');
    filters.onsubmit=event=>{
      event.preventDefault(); event.stopPropagation();
      const q=filters.elements.q.value.trim();
      if (!/^[a-f\d]{64}$/i.test(q) && /(?:^|\D)1[3-9]\d{9}(?!\d)/.test(q)) {showError(filters,'手机号仅支持后四位搜索。');return;}
      const next=href('users',{q,status:filters.elements.status.value});
      if (location.hash===next) reload(); else location.hash=next;
    };
    return;
  }
  const user=data.item,canWrite=session.administrator.role==='admin';
  content.innerHTML=`<a class="text-link back" href="${url('',params)}">返回用户列表</a>${facts(user,canWrite)}${canWrite?manageForm(user,data.plans):''}
    <section class="panel"><div class="section-head"><h2>生成消费流水（最近 20 条）</h2></div><div id="user-usage">${usageHistory(data.usage)}</div></section>
    <section class="panel"><div class="section-head"><h2>权益与账户变动</h2></div><div id="user-ledger">${ledger(data.history,data.plans)}</div></section>`;
  const base='users/'+encodeURIComponent(id);
  const ledgerBox=content.querySelector('#user-ledger');
  ledgerBox.onclick=async event=>{
    const btn=event.target.closest('[data-ledger-page]'); if (!btn || btn.disabled) return;
    const enabled=Array.from(ledgerBox.querySelectorAll('button:enabled'));
    for(const b of enabled) b.disabled=true;
    ledgerBox.querySelector('.form-error')?.remove();
    try {
      const next=await api(base+'/history?page='+btn.dataset.ledgerPage,{signal});
      if (ledgerBox.isConnected) ledgerBox.innerHTML=ledger(next,data.plans);
    } catch(error){
      if (ledgerBox.isConnected && !signal?.aborted) {
        ledgerBox.insertAdjacentHTML('beforeend',`<p class="form-error ledger-error" role="alert">${e(error.message)}</p>`);
        for (const b of enabled) b.disabled=false;
        btn.focus();
      }
    }
  };
  const reveal=content.querySelector('#contact-reveal');
  if (reveal) {
    const form=reveal.querySelector('form'), output=form.querySelector('output');
    let timer, seq=0;
    const clear=()=>{seq++;clearTimeout(timer); output.textContent='';output.hidden=true;};
    reveal.ontoggle=()=>{if(!reveal.open){clear();form.reset();}};
    form.onsubmit=async event=>{
      event.preventDefault();event.stopPropagation();
      clear();const current=seq;
      const button=form.querySelector('button'); button.disabled=true;showError(form,'');
      try{
        const result=await api(base+'/contact/reveal',{method:'POST',body:{reason:form.elements.reason.value.trim(),contactVersion:user.contactVersion}});
        if (reveal.isConnected && reveal.open && seq===current) {
          output.textContent=result.phone;output.hidden=false;timer=setTimeout(clear,30000);
        }
      }catch(error){if (form.isConnected) showError(form,error.message);}
      finally{button.disabled=false;}
    };
  }
  const form=content.querySelector('#user-action');
  if (!form) return;
  const confirm=form.querySelector('[data-confirm]'),preview=form.querySelector('button[type=submit]'), reason=form.elements.reason;
  const amount=form.elements.amount, plan=form.elements.plan, action=form.elements.action, ref=form.elements.reference;
  let pending=null, previous='',requestId='';
  function effects() {
    const op=action.value,point=op.startsWith('points.');
    form.querySelector('[data-field=amount]').hidden=!point; amount.required=point; amount.disabled=!point;
    form.querySelector('[data-field=plan]').hidden=op!=='membership.grant';plan.disabled=op!=='membership.grant';
    form.querySelector('[data-effect]').textContent=point?'当前可用 '+points.format(user.points)+' 积分。调整记录将计入积分账本。':op==='membership.grant'?(user.memberActive?'有效会员仅可续同档。':'')+'开通或续期一个套餐周期，同时发放该期积分。':
      op==='membership.revoke'?'立即结束剩余会员有效期。已发积分如需收回，请另建扣减单据。':op==='user.ban'?'封禁后，该用户将无法登录或使用商家服务。':'恢复该用户的商家服务访问。';
  }
  effects(); action.onchange=effects;
  function freeze(yes){for (const field of [action,amount,plan,ref,reason]) field.disabled=yes;confirm.hidden=!yes;preview.hidden=yes;if(!yes)effects();}
  form.onsubmit=event=>{
    event.preventDefault();event.stopPropagation();if(pending)return; showError(form,'');
    if (!reason.value.trim() || !ref.value.trim()) {showError(form,'请填写单号和操作原因。');return;}
    const op=action.value;
    const body={action:op,version:user.version,reference:ref.value.trim(),reason:reason.value.trim()};
    if(op.startsWith('points.')){
      body.amount=Number(amount.value);
      if(!Number.isSafeInteger(body.amount) || body.amount<=0){showError(form,'积分须为正整数。');amount.focus();return;}
    }
    if(op==='membership.grant')body.plan=plan.value;
    const delta=body.amount?(op==='points.debit'?-body.amount:body.amount):body.plan?data.plans[body.plan].points:0;
    const balance=user.points+delta;
    if(!Number.isSafeInteger(balance) || balance<0){showError(form,balance<0?'扣减数量超过当前可用积分。':'调整后的余额超出可记录范围。');amount.focus();return;}
    const signature=JSON.stringify(body);
    if(signature!==previous){requestId=crypto.randomUUID();previous=signature;}
    pending={...body,requestId};
    const detail=body.amount?points.format(body.amount)+' 积分':body.plan?data.plans[body.plan].label+'，发放 '+points.format(delta)+' 积分':'';
    form.querySelector('[data-summary]').textContent=[names[op]+' '+detail,delta?'积分余额 '+points.format(user.points)+' → '+points.format(balance):'',(user.storeName || '用户')+' · '+user.owner,'业务单号 '+body.reference].filter(Boolean).join('\n');
    freeze(true);
    form.querySelector('[data-apply]').focus();
  };
  form.querySelector('[data-edit]').onclick=()=>{pending=null;freeze(false);action.focus();};
  const apply=form.querySelector('[data-apply]'),edit=form.querySelector('[data-edit]');
  apply.onclick=async()=>{
    if(!pending || apply.disabled)return;
    apply.disabled=edit.disabled=true;showError(form,'');
    try{
      await api(base+'/actions',{method:'POST',body:pending});
      if(form.isConnected){notify('账户操作已记账。');await reload();}
    }catch(error){
      if (!form.isConnected) return;
      showError(form,error.message);
      if (error.status!==409) return;
      try {
        const latest=await api(base,{signal});
        if (!form.isConnected || latest.item.version===user.version) return;
        const draft=pending;
        renderUsers({id,params,data:latest,content,api,session,notify,reload,signal});
        const fresh=content.querySelector('#user-action');
        if (!fresh || !Array.from(fresh.elements.action.options).some(option=>option.value===draft.action)) {
          notify('账户状态已更新，本次操作已失效。');return;
        }
        fresh.elements.action.value=draft.action;fresh.elements.action.dispatchEvent(new Event('change'));
        fresh.elements.reference.value=draft.reference; fresh.elements.reason.value=draft.reason;
        if (draft.plan && Array.from(fresh.elements.plan.options).some(option=>option.value===draft.plan)) fresh.elements.plan.value=draft.plan;
        if (draft.amount) fresh.elements.amount.value=draft.amount;
        showError(fresh,'账户已更新，单号和原因已保留。请核对最新权益后重新确认。');
      } catch(readError) {
        if (form.isConnected) showError(form,error.message+' '+readError.message);
      }
    }
    finally{apply.disabled=edit.disabled=false;}
  };
}

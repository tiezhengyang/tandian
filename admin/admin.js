import { pages, roleText, icon, escape, empty, href, overview, list, detail, controls, delivery } from './views.js';

const $ = selector => document.querySelector(selector);
const content = $('#content');
const refresh = $('#refresh');
let session = null;
let revision = 0;
let noticeTimer;
let pendingRead;
const drafts=new Map();
const sections = [
  ['业务运营',['overview','jobs','merchants','users','feedback']],
  ['订单与账务',['orders','reconciliation']],
  ['系统管理',['controls','providers','staff','audit']],
];
function renderNavigation() {
  $('#navigation').innerHTML=sections.map(([label,group])=>`<div class="nav-group" role="group" aria-label="${label}"><p class="nav-group-label" aria-hidden="true">${label}</p>${group.filter(key=>!['providers','staff'].includes(key)||session.administrator.role==='admin').map(key=>`<a class="nav-link" href="#${key}" data-section="${key}">${icon(key)}${pages[key][0]}</a>`).join('')}</div>`).join('');
}
$('#logout').innerHTML = icon('logout');
refresh.innerHTML = icon('refresh') + '刷新数据';
$('#nav-toggle').innerHTML = icon('menu') + '<span>菜单</span>';
$('#close-menu').innerHTML = icon('close');
const readTime = $('#last-read');
const beijingClock = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});

function notify(message) {
  clearTimeout(noticeTimer);
  $('#notice').textContent = message;
  $('#notice').hidden = false;
  noticeTimer = setTimeout(()=>{ $('#notice').hidden=true; },4300);
}
function menu(open,restoreFocus=false) {
  $('#sidebar').classList.toggle('open',open);
  document.body.classList.toggle('nav-open',open);
  $('#workspace').inert=open;
  $('.mobile-bar').inert=open;
  $('#nav-toggle').setAttribute('aria-expanded',String(open));
  $('#nav-shade').hidden=!open;
  if (open) $('#navigation [aria-current="page"]')?.focus();
  if (!open && restoreFocus) $('#nav-toggle').focus();
}
$('#nav-toggle').addEventListener('click',()=>menu(!$('#sidebar').classList.contains('open')));
$('#close-menu').addEventListener('click',()=>menu(false,true));
$('#nav-shade').addEventListener('click',()=>menu(false,true));
$('#sidebar').addEventListener('click',e=>{
  if (e.target.closest('a') && $('#sidebar').classList.contains('open')) {
    menu(false);
    $('#workspace').focus({preventScroll:true});
  }
});
document.addEventListener('keydown',e=>{
  if (!$('#sidebar').classList.contains('open')) return;
  if (e.key==='Escape') { menu(false,true); return; }
  if (e.key!=='Tab') return;
  const links=$('#sidebar').querySelectorAll('a[href],button:not(:disabled)');
  const first=links[0],last=links[links.length-1];
  if (e.shiftKey && document.activeElement===first) { e.preventDefault(); last.focus(); }
  if (!e.shiftKey && document.activeElement===last) { e.preventDefault(); first.focus(); }
});
window.matchMedia('(min-width:821px)').addEventListener('change',()=>menu(false));
$('.skip').addEventListener('click',event=>{
  event.preventDefault();
  ($('#console').hidden ? $('#username') : $('#workspace')).focus();
});

function loginScreen(message='') {
  revision++;
  pendingRead?.abort();
  session=null;
  drafts.clear();
  content.replaceChildren();
  $('#operator-name').textContent='';
  $('#operator-role').textContent='';
  $('#startup').hidden=true;
  $('#console').hidden=true;
  $('#login').hidden=false;
  $('#notice').hidden=true;
  menu(false);
  $('#login-form').reset();
  $('#login-error').textContent=message;
  $('#login-error').hidden=!message;
  document.title='登录运营后台 · 流光智能探店';
  $('#password').focus({preventScroll:true});
}
async function api(path,{method='GET',body,signal,login=false}={}) {
  const headers={Accept:'application/json'};
  if (body !== undefined) headers['Content-Type']='application/json';
  if (method!=='GET' && session) headers['X-CSRF-Token']=session.csrfToken;
  let response;
  try {
    response=await fetch('/api/admin/'+path,{method,headers,credentials:'same-origin',cache:'no-store',signal,body:body===undefined?undefined:JSON.stringify(body)});
  } catch (error) {
    if (error.name==='AbortError') throw error;
    throw new Error('无法连接后台，请检查网络后重试。');
  }
  if (!response.ok) {
    let message='后台请求失败（'+response.status+'），请重试。', code;
    if (response.headers.get('content-type')?.includes('json')) {
      const error=await response.json();
      if (typeof error.message==='string') message=error.message;
      code=error.code;
    }
    if (response.status===401 && !login && !signal?.aborted) loginScreen('登录已失效，请重新输入管理口令。');
    throw Object.assign(new Error(message),{status:response.status,code});
  }
  return response.status===204 ? null : response.json();
}
function getRoute() {
  const hash=location.hash.slice(1);
  const split=hash.indexOf('?');
  const path=split<0?hash:hash.slice(0,split);
  const query=new URLSearchParams(split<0?'':hash.slice(split+1));
  const [name,encoded,extra]=path.split('/');
  const section=Object.hasOwn(pages,name) ? name : 'overview';
  let id='';
  if (encoded && !extra && ['jobs','orders','reconciliation','users','providers','staff'].includes(section)) {
    try { id=decodeURIComponent(encoded); } catch { id=encoded; }
  }
  const params={};
  for (const key of ['q','status','caseStatus','category','page','delivery','scope','issue','kind']) if (query.get(key)) params[key]=query.get(key);
  if (['overview','jobs','orders','reconciliation'].includes(section)) {
    for (const key of ['period','date']) if (query.has(key)) params[key]=query.get(key);
    if (section==='overview' && !query.has('period')) params.period='all';
  }
  return {section,id,params};
}
function navigate(url) {
  if (location.hash===url) load();
  else location.hash=url;
}
function errorPanel(message,route) {
  const back = route.id ? `<a class="text-link" href="${escape(href(route.section,route.params))}">返回列表</a>` : '';
  return `<section class="panel">${empty('数据加载失败',message,`<button type="button" class="secondary" data-retry>重新加载</button>${back}`)}</section>`;
}
const draftKey=(route,id)=>JSON.stringify([route.section,route.id,id]);
const targetState = form => form.dataset.enabled ?? form.dataset.held;
function remember(form) {
  if (!form?.matches('#case-form,.service-form[id]')) return;
  const values={};
  for (const name of ['reason','status','externalRefundReference']) if (form.elements.namedItem(name)) values[name]=form.elements[name].value;
  const key=draftKey(getRoute(),form.id);
  if (!values.reason && !values.externalRefundReference && !values.status) drafts.delete(key);
  else drafts.set(key,{values,requestId:form.dataset.requestId,intent:form.dataset.intent,target:targetState(form)});
}
for (const event of ['input','change']) content.addEventListener(event,e=>remember(e.target.form));
function restoreDrafts(container=content) {
  for (const form of container.querySelectorAll('#case-form,.service-form[id]')) {
    const key=draftKey(getRoute(),form.id),draft=drafts.get(key);
    if (!draft) continue;
    if (draft.target!==targetState(form)) {
      drafts.delete(key);
      notify('当前状态已变化，已清除原操作的草稿。');
      continue;
    }
    for (const [name,value] of Object.entries(draft.values)) if (form.elements[name]) form.elements[name].value=value;
    if (draft.requestId) {form.dataset.requestId=draft.requestId;form.dataset.intent=draft.intent;}
    if (form.classList.contains('service-form')) {
      form.hidden=false;
      content.querySelector('[aria-controls="'+form.id+'"]')?.setAttribute('aria-expanded','true');
    }
  }
}
async function renderDetail(section,params,result) {
  const canWrite=session.administrator.role==='admin';
  content.innerHTML=detail(section,params,result,canWrite);
  restoreDrafts();
  const panel=content.querySelector('#delivery');
  if (!panel) return;
  try {
    const state=await api('jobs/'+encodeURIComponent(result.item.id)+'/delivery',{signal:pendingRead.signal});
    if (panel.isConnected) {panel.innerHTML=delivery(state,canWrite);restoreDrafts(panel);}
  } catch(error) {
    if (panel.isConnected) panel.innerHTML=empty('交付状态加载失败',error.message,'<button type="button" class="secondary" data-retry>重新加载</button>');
  }
}
async function load() {
  if (!session) return;
  pendingRead?.abort();
  pendingRead=new AbortController();
  const {signal}=pendingRead;
  const current=++revision, route=getRoute(), {section,params,id}=route;
  const [baseTitle,description]=pages[section];
  const title=id ? ({jobs:'任务详情',orders:'订单详情',reconciliation:'账务详情',users:'用户详情',staff:'后台账号详情',providers:'供应商配置'}[section]||baseTitle) : baseTitle;
  $('#page-title').textContent=title;
  $('#page-description').textContent=id ? ({
    jobs:'查看生成结果、交付状态与处理记录。', orders:'核对订单金额、支付状态与售后记录。',
    reconciliation:'核对交易凭据、账务差异与处理记录。', users:'查看用户资料、积分及会员变动。',
    staff:'查看账号权限和启用状态。', providers:'查看 APIMart 配置或更换调用密钥。',
  }[section] || description) : description;
  document.title=title+' · 流光智能探店';
  for (const el of document.querySelectorAll('.nav-link')) {
    if (el.dataset.section===section) el.setAttribute('aria-current','page');
    else el.removeAttribute('aria-current');
  }
  content.innerHTML='<p class="panel busy" role="status">正在读取数据…</p>';
  content.setAttribute('aria-busy','true');
  readTime.hidden=true;
  refresh.disabled=true;
  try {
    const query=new URLSearchParams(params);
    const path=section+(id && ['jobs','orders','users','reconciliation'].includes(section)?'/'+encodeURIComponent(id):query.size?'?'+query:'');
    const result=await api(path,{signal});
    if (current!==revision) return;
    if (section==='overview') content.innerHTML=overview(result);
    else if (section==='controls') {content.innerHTML=controls(result,session.administrator.role==='admin');restoreDrafts();}
    else if (['users','feedback','providers','staff'].includes(section)) {
      const renderer=section==='users'?(await import('./users.js')).renderUsers:(await import('./management-pages.js')).renderManagement;
      if (current!==revision) return;
      await renderer({section,id,params,data:result,content,api,session,notify,reload:load,signal});
    }
    else if (id) await renderDetail(section,params,result);
    else {
      const lastPage=Math.max(1,Math.ceil(result.total/result.pageSize));
      if (result.page>lastPage) { location.replace(href(section,{...params,page:lastPage})); return; }
      content.innerHTML=list(section,params,result,session.administrator.role);
    }
    if (current===revision && !signal.aborted) {
      const received=new Date();
      readTime.dateTime=received.toISOString();
      readTime.textContent='最近读取 '+beijingClock.format(received);
      readTime.hidden=false;
    }
  } catch(error) {
    if (current!==revision || signal.aborted) return;
    content.innerHTML=errorPanel(error.message,route);
  } finally {
    if (current===revision) { content.removeAttribute('aria-busy'); refresh.disabled=false; }
  }
}
function showConsole(data) {
  session=data;
  renderNavigation();
  $('#login-form').reset();
  $('#startup').hidden=true;
  $('#login').hidden=true;
  $('#console').hidden=false;
  $('#operator-name').textContent=data.administrator.name;
  $('#operator-role').textContent=roleText(data.administrator.role);
  load();
}
$('#login-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const button=event.submitter || event.currentTarget.querySelector('button');
  if (button.disabled) return;
  button.disabled=true;
  $('#login-error').hidden=true;
  try {
    const result=await api('login',{method:'POST',body:{username:$('#username')?.value.trim() || '',password:$('#password').value},login:true});
    showConsole(result);
  } catch(error) {
    $('#login-error').textContent=error.message;
    $('#login-error').hidden=false;
    $('#password').focus();
    $('#password').select();
  } finally { button.disabled=false; }
});
$('#logout').addEventListener('click',async event=>{
  const button=event.currentTarget;
  button.disabled=true;
  try { await api('logout',{method:'POST'}); loginScreen(); }
  catch(error) { if (session) notify(error.message); }
  finally { button.disabled=false; }
});
refresh.addEventListener('click',load);
content.addEventListener('change',event=>{
  const input=event.target;
  if (input.matches('[data-stat-date]') && input.value && input.validity.valid) {
    navigate(href('overview',{period:'day',date:input.value}));
  }
});
window.addEventListener('hashchange',()=>{ menu(false); load(); window.scrollTo(0,0); });
// A page restored from the browser's back/forward cache needs a fresh session check.
window.addEventListener('pageshow',event=>{ if (event.persisted) location.reload(); });

function toggleControl(key,open) {
  const form=document.getElementById('control-'+key), toggle=content.querySelector(`[data-open-form="${key}"]`);
  if (!form||!toggle) return;
  form.hidden=!open;
  toggle.setAttribute('aria-expanded',String(open));
  if (open) form.querySelector('textarea').focus();
  else { form.reset(); drafts.delete(draftKey(getRoute(),form.id)); form.querySelector('.form-error').hidden=true; toggle.focus(); }
}
content.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if (!button || button.disabled) return;
  const {section,params}=getRoute();
  if (button.hasAttribute('data-retry')) load();
  if (button.dataset.page) navigate(href(section,{...params,page:button.dataset.page}));
  if (button.dataset.openForm) toggleControl(button.dataset.openForm,button.getAttribute('aria-expanded')!=='true');
  if (button.dataset.closeForm) toggleControl(button.dataset.closeForm,false);
});
function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64; bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
content.addEventListener('submit',async event=>{
  const form=event.target;
  if (!form.matches('#filters,#case-form,#control-delivery,#job-force-fail-form,.service-form[data-key]')) return;
  const {section,id,params}=getRoute(), data=new FormData(form);
  event.preventDefault();
  if (form.id==='filters') {
    const filters=Object.fromEntries(data);
    if (params.period && (section!=='reconciliation' || filters.scope==='credits')) {
      filters.period=params.period;
      if (params.period==='day' && params.date) filters.date=params.date;
    } else {
      delete filters.period;
      delete filters.date;
    }
    if (typeof filters.q==='string') filters.q=filters.q.trim();
    navigate(href(section,filters));
    return;
  }
  if (form.dataset.saving==='true') return;
  const reason=data.get('reason')?.trim();
  const errorBox=form.querySelector('.form-error');
  if (!errorBox) return;
  if (!reason) {
    errorBox.textContent='请填写处理原因。'; errorBox.hidden=false;
    form.querySelector('textarea').focus(); return;
  }
  const startRevision=revision;
  const savedKey=draftKey({section,id},form.id);
  form.dataset.saving='true';
  for (const field of form.elements) field.disabled=true;
  errorBox.hidden=true;
  try {
    if (form.id==='case-form') {
      const status=data.get('status');
      const externalRefundReference=data.get('externalRefundReference')?.trim() || '';
      const intent=JSON.stringify([id,status,reason,externalRefundReference]);
      if (form.dataset.intent!==intent) {
        form.dataset.intent=intent; form.dataset.requestId=requestId();
      }
      remember(form);
      const action={jobs:'review',orders:'support',reconciliation:'reconcile'}[section];
      const result=await api(section+'/'+encodeURIComponent(id)+'/'+action,{method:'POST',body:{version:Number(form.dataset.version),status,reason,externalRefundReference,requestId:form.dataset.requestId}});
      drafts.delete(savedKey);
      if (revision!==startRevision) return;
      await renderDetail(section,params,result);
      notify('处理记录已保存');
    } else if (form.id==='control-delivery') {
      await api('jobs/'+encodeURIComponent(id)+'/delivery',{method:'PUT',body:{held:form.dataset.held==='true',version:Number(form.dataset.version),reason}});
      drafts.delete(savedKey);
      if (revision!==startRevision) return;
      await load();
      notify('成片交付状态已更新');
    } else if (form.id==='job-force-fail-form') {
      const intent = `${id}:${reason}`;
      if (form.dataset.intent !== intent) {
        form.dataset.intent = intent;
        form.dataset.requestId = requestId();
      }
      await api('jobs/'+encodeURIComponent(id)+'/fail',{method:'POST',body:{reason,requestId:form.dataset.requestId}});
      drafts.delete(savedKey);
      if (revision!==startRevision) return;
      await load();
      notify('已终止任务并释放预占额度');
    } else if (form.classList.contains('service-form')) {
      const key=form.dataset.key;
      const result=await api('controls/'+key,{method:'PUT',body:{enabled:form.dataset.enabled==='true',version:Number(form.dataset.version),reason}});
      drafts.delete(savedKey);
      if (revision!==startRevision) return;
      const panel=document.createElement('div');
      panel.innerHTML=controls(result,session.administrator.role==='admin');
      const currentRow=content.querySelector('[data-service="'+key+'"]');
      if (currentRow && result[key].version>=Number(currentRow.dataset.version)) currentRow.replaceWith(panel.querySelector('[data-service="'+key+'"]'));
      notify('服务开关已更新');
    }
  } catch(error) {
    if (revision===startRevision && error.status===409 && (error.code==='CASE_VERSION_CONFLICT'||form.classList.contains('service-form'))) {
      remember(form);
      await load();
      const nextForm=document.getElementById(form.id);
      if (nextForm && (nextForm.id==='case-form' || targetState(nextForm)===targetState(form)) && !nextForm.hidden) {
        const box=nextForm.querySelector('.form-error');
        box.textContent='已加载最新状态，草稿已保留。请核对当前状态和记录后再提交。';
        box.hidden=false;
      }
    } else if (revision===startRevision) { errorBox.textContent=error.message; errorBox.hidden=false; }
  } finally {
    form.dataset.saving='false';
    for (const field of form.elements) field.disabled=false;
  }
});
try {
  showConsole(await api('session',{login:true}));
} catch (error) {
  loginScreen(error.status===401?'':error.message);
}

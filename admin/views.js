export const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[ch]);

const paths = {
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  users:'<circle cx="10" cy="8" r="3"/><path d="M3 20v-2a7 7 0 0 1 14 0v2m0-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 2 4"/>',
  feedback:'<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/>',
  reconciliation:'<path d="M4 5h15v15H4zM7 9h9M7 13h3m3 2 2 2 4-5"/>',
  staff:'<path d="m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6z"/><path d="m9 12 2 2 4-5"/>',
  providers:'<path d="M7 6H3v12h4m10-12h4v12h-4m-2-14-6 16"/>',
  overview:'<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>',
  jobs:'<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 10h18M8 5l-3 5m9-5-3 5m9-5-3 5"/>',
  merchants:'<path d="M3 10l2-6h14l2 6a3 3 0 0 1-4.5 2.4 3.4 3.4 0 0 1-4.5-.3 3.4 3.4 0 0 1-4.5.3A3 3 0 0 1 3 10Zm2 4v6h14v-6m-9 6v-5h4v5"/>',
  orders:'<path d="M6 3h12v18l-3-1.8-3 1.8-3-1.8L6 21V3Zm3 5h6m-6 5h6"/>',
  audit:'<path d="M4 12a8 8 0 1 0 2.3-5.8L3 9m0-5v5h5m4-2v5l3 2"/>',
  controls:'<path d="M3 6h5m5 0h8M3 12h11m5 0h2M3 18h3m5 0h10"/><circle cx="10.5" cy="6" r="2.5"/><circle cx="16.5" cy="12" r="2.5"/><circle cx="8.5" cy="18" r="2.5"/>',
  refresh:'<path d="M20 8a8 8 0 0 0-13-2L3.5 9M3 4v5h5m-4 7a8 8 0 0 0 13 2l3.5-3M21 20v-5h-5"/>',
  logout:'<path d="M10 4H5v16h5m0-8h11m-4-4 4 4-4 4"/>',
  back:'<path d="m10 5-7 7 7 7M4 12h16"/>',
  empty:'<path d="m3 14 3-8h12l3 8v5H3v-5Zm0 0h5l2 2h4l2-2h5"/>'
};
export const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
export const pages = {
  overview:['运营总览','查看生成进度、任务走势与充值到账情况。'],
  jobs:['生成任务','查看视频和图片的处理进度，跟进失败原因与人工复核。'],
  merchants:['商家档案','按商家编号或门店名称查找档案，追溯关联业务。'],
  orders:['业务订单','核对充值与预览订单，记录售后跟进结果。'],
  users:['用户管理','查询账号、会员权益、积分流水与消耗记录。'],
  feedback:['用户反馈','查看 App 用户提交的问题与建议，并记录处理回复。'],
  reconciliation:['财务对账','核对订单、钱包入账与生成计费流水，追踪异常处理。'],
  providers:['供应商配置','管理 APIMart 账号的 API 密钥。'],
  staff:['后台账号','管理后台人员、角色与账号状态。'],
  controls:['服务开关','管理新生成请求与新支付订单的受理状态。'],
  audit:['操作日志','追溯复核、售后与服务变更的操作人和处理原因。']
};
const states = {
  ACTIVE:'进行中', QUEUED:'排队中', PREPARING:'准备中', WORKING:'生成中',
  VOICE:'制作配音', AVATAR:'生成画面', RENDER:'合成中', REVIEW:'内容审核', READY:'已完成', FAILED:'失败',
  PENDING:'待处理', CREDITED:'已到账', PAID:'已支付', CLOSED:'已关闭', EXPIRED:'已过期', COMPLETED:'已提交生成',
  open:'跟进中', resolved:'已处理', spent:'已扣费', held:'已冻结', released:'已释放', unmetered:'无计费记录'
};
const actions = {review:'任务复核',support:'订单售后','job.fail':'终止任务并退还积分','service.resume':'恢复受理','service.pause':'暂停受理','delivery.hold':'暂停成片交付','delivery.release':'恢复成片交付','account.delete':'用户注销账号','feedback.resolve':'处理用户反馈'};
const targets = {job:'生成任务',order:'业务订单',service:'服务开关',generation:'内容生成',payment:'新建订单'};
const issueNames={expiredPending:'已过期仍待支付',missingCredit:'缺少到账流水',creditMismatch:'订单与入账不符',orphanCredit:'缺少对应订单',unmatchedUsage:'计费未匹配任务'};
const periods = { all:'全部', day:'按天', '7d':'近7天', '1m':'近一个月', '6m':'近半年' };
const roleText = role => ({admin:'管理员',operator:'运营员'}[role] || role || '—');
export {roleText};
const cny = new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'});
const fmt = new Intl.NumberFormat('zh-CN');
const chartNumber = new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:1});
const dateFormat = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const money = fen => fen == null ? '—' : cny.format(fen/100);
const date = value => value == null ? '—' : dateFormat.format(new Date(value));
const number = n => n == null ? '—' : fmt.format(n);
const text = value => escape(value || '—');
export function href(section, params={}, id='') {
  const query = new URLSearchParams();
  for (const [key,value] of Object.entries(params)) if (value && !(key==='page' && Number(value)===1)) query.set(key,value);
  return '#' + section + (id ? '/'+encodeURIComponent(id) : '') + (query.size ? '?'+query : '');
}
const link = (url,label,cls='text-link') => `<a class="${cls}" href="${escape(url)}">${escape(label)}</a>`;
const ident = value => `<span class="identifier">${text(value)}</span>`;
export function compactId(value) {
  if (!value) return '';
  const short=value.length>22 ? value.slice(0,8)+'…'+value.slice(-8) : value;
  return `<span class="identifier compact-id" title="${escape(value)}" aria-label="${escape(value)}">${escape(short)}</span>`;
}
function badge(value) {
  if (!value) return '<span class="muted">—</span>';
  const tone = ['READY','CREDITED','PAID','COMPLETED','resolved','spent'].includes(value) ? 'good'
    : value==='FAILED' ? 'bad' : ['PENDING','open','QUEUED','REVIEW','held'].includes(value) ? 'wait' : '';
  return `<span class="badge ${tone}">${escape(states[value] || value)}</span>`;
}
export function empty(title,description='',action='') {
  return `<div class="empty">${icon('empty')}<strong>${escape(title)}</strong><p>${escape(description)}</p>${action}</div>`;
}
const heading = (title,action='') => `<div class="section-head"><h2>${escape(title)}</h2>${action}</div>`;
const table = (heads,rows) => `<div class="table-scroll" tabindex="0" role="region" aria-label="${escape(heads[0])}记录"><table><thead><tr>${heads.map(s=>`<th scope="col">${s}</th>`).join('')}</tr></thead><tbody>${rows.map(cols=>`<tr>${cols.map((v,i)=>`<td data-label="${escape(heads[i])}">${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const kind = item => ({video:'视频',image:'图片',alipay:'支付宝充值',preview:'模拟视频订单',commerce_membership:'会员套餐',commerce_points:'积分礼包'}[item.kind] || item.kind);
const options = (labels,current) => Object.entries(labels).map(([value,label])=>`<option value="${escape(value)}"${value===current?' selected':''}>${escape(label)}</option>`).join('');
const sub = label => `<small class="subline">${text(label)}</small>`;
const merchantName = row => row.storeName || '未填写店名';
const caseCell = row => row.caseStatus ? badge(row.caseStatus) : '<span class="muted">未登记</span>';
const when = value => `<span class="nowrap">${escape(date(value))}</span>`;
function jobRows(items,params) {
  return items.map(row=>[
    link(href('jobs',params,row.id),row.title || (kind(row)+'任务'),'record-link record-title') + sub(kind(row) + (row.deletedAt?' · 已删除':'')),
    link(href('merchants',{q:row.owner}),merchantName(row),'record-link'), badge(row.state)+(row.deliveryHeld?'<br><span class="badge wait">已暂停交付</span>':''), caseCell(row), when(row.created)
  ]);
}
const jobHeads = ['任务名称','所属商家','生成状态','人工复核','提交时间'];
const identity = row => ident(row.owner);
const listTitles = {jobs:'生成任务',orders:'业务订单',merchants:'商家档案',audit:'操作日志',reconciliation:'对账记录'};
const placeholders = {jobs:'任务名称、编号或商家',orders:'订单号、交易号或商家',merchants:'店名或商家编号',audit:'操作人、动作、对象或原因',reconciliation:'订单号、目标编号、交易号或账号'};
function filterForm(section,params) {
  const status = section==='jobs' ? ['ACTIVE','QUEUED','PREPARING','VOICE','AVATAR','RENDER','REVIEW','WORKING','READY','FAILED'] : section==='orders' ? ['PENDING','CREDITED','PAID','CLOSED','EXPIRED','COMPLETED'] : [];
  const period = Object.hasOwn(periods, params.period) ? params.period : null;
  return `<form id="filters" class="filters">
    ${period ? `<p class="period-summary">统计周期 · ${escape(period==='day' && params.date ? params.date : periods[period])}</p>` : ''}
    <label class="field search-field"><span>搜索</span><input type="search" name="q" maxlength="160" placeholder="${placeholders[section]}" value="${escape(params.q)}"></label>
    ${status.length ? `<label class="field"><span>${section==='jobs'?'生成状态':'订单状态'}</span><select name="status">${options({'':'全部状态',...Object.fromEntries(status.map(x=>[x,states[x]]))},params.status)}</select></label>
    <label class="field"><span>${section==='jobs'?'人工复核':'售后跟进'}</span><select name="caseStatus">${options({'':'全部记录',open:'跟进中',resolved:'已处理'},params.caseStatus)}</select></label>` : ''}
    ${section==='jobs'?`<label class="field"><span>成片交付</span><select name="delivery">${options({'':'全部交付状态',held:'已暂停交付'},params.delivery)}</select></label>`:''}
    ${section==='reconciliation'?`<label class="field"><span>记录范围</span><select name="scope">${options({'':'当前异常',credits:'全部钱包入账'},params.scope)}</select></label>
    <label class="field"><span>账务类别</span><select name="kind">${options({'':'全部类别',payment:'充值订单',usage:'生成扣费'},params.kind)}</select></label>
    <label class="field"><span>异常类型</span><select name="issue">${options({'':'全部类型',...issueNames},params.issue)}</select></label>
    <label class="field"><span>对账跟进</span><select name="caseStatus">${options({'':'全部记录',open:'跟进中',resolved:'已处理'},params.caseStatus)}</select></label>`:''}
    <button class="secondary" type="submit">查询</button>${Object.keys(params).some(k=>k!=='page') ? link(href(section),'清除筛选') : ''}
    </form>`;
}
function auditEntry(row) {
  return row.actionLabel || actions[row.action] || row.action;
}
function auditTarget(row,role) {
  const area={reconciliation:'reconciliation',user:'users',staff:'staff',provider:'providers'}[row.targetType];
  if (area) return ['providers','staff'].includes(area)&&role!=='admin' ? ident(row.targetId) : link(href(area,{},area==='providers'?'':row.targetId),row.targetId,'text-link identifier');
  if (row.targetType==='job' || row.targetType==='order') return link(href(row.targetType==='job'?'jobs':'orders',{},row.targetId),row.targetId,'text-link identifier');
  return text(targets[row.targetId] || row.targetId);
}
function emptyReconciliation(params,sources) {
  const filtered=Boolean(params.q || params.issue || params.caseStatus || params.kind);
  const payment=params.scope==='credits' || params.kind==='payment' || (params.issue && params.issue!=='unmatchedUsage');
  const usage=params.kind==='usage' || params.issue==='unmatchedUsage';
  if (sources) {
    if (!sources.payment && !sources.usage && !payment && !usage) {
      return empty('当前没有可核对的账本','此环境尚无可读取的充值对账和生成计费账本。');
    }
    if (!sources.payment && payment) return empty('充值对账账本不可用','核对充值需要同时读取本地充值订单与钱包入账流水。');
    if (!sources.usage && usage) return empty('生成计费账本不可用','此环境尚无可读取的生成计费流水。');
    if (!payment && !usage && (!sources.payment || !sources.usage)) {
      const label=sources.payment?'充值对账':'生成计费';
      return empty(filtered?'当前账本中没有符合条件的记录':label+'未发现异常',
        '本次仅查询'+label+'记录。'+(sources.payment?'生成计费':'充值对账')+'账本不可用。');
    }
  }
  if (filtered) return empty('没有符合条件的记录','请调整搜索词或筛选条件。');
  if (params.scope==='credits') return empty('当前范围没有钱包入账记录',params.period?'可清除筛选查看其他时段的入账。':'已记录的充值到账流水会显示在这里。');
  return empty('当前没有待核对的异常记录','可切换到全部钱包入账，按订单查看已记录的到账流水。',link(href('reconciliation',{scope:'credits'}),'查看钱包入账'));
}
export function list(section,params,data,role) {
  let heads, rows;
  if (section==='jobs') { heads = jobHeads; rows = jobRows(data.items,params); }
  if (section==='orders') {
    heads = ['订单编号','所属商家','金额','订单状态','售后跟进','创建时间'];
    rows = data.items.map(r=>[`<a class="record-link" href="${escape(href(section,params,r.id))}">${compactId(r.id)}</a>`+sub(kind(r)+(r.skuTitle?' · '+r.skuTitle:'')),link(href('merchants',{q:r.owner}),merchantName(r),'record-link'),money(r.amountFen),badge(r.status),caseCell(r),when(r.created)]);
  }
  if (section==='reconciliation') {
    heads=['账务记录','订单或计费金额','实际钱包入账','核对结果','跟进状态'];
    rows=data.items.map(r=>[`<a class="record-link" href="${escape(href(section,params,r.id))}" aria-label="${escape((r.kind==='usage'?'查看计费流水 ':'查看充值记录 ')+r.reference)}">${r.kind==='usage'?'生成计费流水':'支付宝充值'}</a><small class="subline">${compactId(r.reference)}</small>`,
      (r.pointsCost != null ? `${r.pointsCost} 积分` : money(r.amountFen))+(r.owner?`<small class="subline">${compactId(r.owner)}</small>`:''),money(r.creditAmountFen)+(r.creditOwner?`<small class="subline">${compactId(r.creditOwner)}</small>`:''),
      r.reason?`<span class="badge wait">${text(issueNames[r.reason])}</span>`:'<span class="badge good">已匹配</span>',caseCell(r)]);
  }
  if (section==='merchants') {
    heads = ['门店 / 商家编号','门店地址','产品数','任务数','关联业务'];
    rows = data.items.map(r=>[`<strong>${text(merchantName(r))}</strong>${r.nameSource==='job'?sub('取自最近任务'):''}<small class="subline">${identity(r)}</small>`,text(r.address),number(r.productCount),number(r.jobCount),`<span class="related">${link(href('jobs',{q:r.owner}),'查看任务')} ${link(href('orders',{q:r.owner}),'查看订单')}</span>`]);
  }
  if (section==='audit') {
    heads = ['操作 / 时间','操作人','关联对象','操作原因'];
    rows = data.items.map(r=>[`<strong>${text(auditEntry(r))}</strong>${sub(date(r.created))}`,text(r.actor)+sub(roleText(r.role))+(r.actorId?sub(r.actorId):''),text(targets[r.targetType]||({reconciliation:'财务对账',user:'用户',staff:'后台账号',provider:'供应商'}[r.targetType])||r.targetType)+`<small class="subline">${auditTarget(r,role)}</small>`,`<span class="reason">${text(r.reason)}</span>`]);
  }
  const totalPages = Math.max(1,Math.ceil(data.total/data.pageSize));
  const hasFilter = Object.keys(params).some(k=>k!=='page');
  const noRecords=section==='reconciliation'?emptyReconciliation(params,data.ledgerSources):
    empty(hasFilter?'没有符合条件的记录':'暂无'+listTitles[section],hasFilter?'请调整搜索词或筛选条件。':'业务发生后会显示在这里。');
  return `<section class="panel records-panel" data-records="${escape(section)}">${filterForm(section,params)}
    ${data.items.length ? table(heads,rows) : noRecords}
    <div class="footer-row"><span>共 ${number(data.total)} 条记录</span>${totalPages>1?`<div class="pager"><button type="button" class="secondary" data-page="${data.page-1}" ${data.page<=1?'disabled':''}>上一页</button><span>${data.page} / ${totalPages}</span><button type="button" class="secondary" data-page="${data.page+1}" ${data.page>=totalPages?'disabled':''}>下一页</button></div>`:''}</div></section>`;
}
function chart(trend, grain, range) {
  const totals=trend.reduce((sum,d)=>({count:sum.count+d.total,ready:sum.ready+d.ready,failed:sum.failed+d.failed}),{count:0,ready:0,failed:0});
  if (!totals.count) return `<div class="trend-empty">${icon('jobs')}
    <strong>所选周期暂无生成任务</strong>${range.period==='all' ? '' : link(href('overview',{period:'all'}),'查看全部时段')}</div>`;
  const max = Math.max(...trend.map(d=>d.total));
  const base = 10 ** Math.floor(Math.log10(Math.max(1,max/3)));
  const unit = [1,2,5,10].find(n=>n*base>=max/3)*base;
  const top = Math.ceil(max/unit)*unit;
  const axisValues=Array.from({length:1+top/unit},(_,i)=>i*unit);
  const widestLabel=Math.max(...axisValues.map(n=>chartNumber.format(n).length));
  const bottom=132, height=108, left=Math.max(36,widestLabel*12+10), right=505;
  const step=(right-left)/trend.length;
  let drawing = axisValues.map(n=>{
    const y=bottom-n/top*height;
    return `<line x1="${left}" x2="${right}" y1="${y}" y2="${y}"/><text x="${left-5}" y="${y+4}" text-anchor="end">${chartNumber.format(n)}</text>`;
  }).join('');
  // Reserve space for both end labels, even on a phone with a full month of daily bars.
  const tickCount = Math.min(trend.length, grain === 'month' ? 4 : 7);
  const ticks = new Set(Array.from({length:tickCount}, (_, i) => Math.round(i*(trend.length-1)/Math.max(1,tickCount-1))));
  const rows = [];
  for (const [i,d] of trend.entries()) {
    const x=left+(i+.5)*step, barWidth=Math.min(24,step*.55);
    let y=bottom;
    const label = grain==='hour' ? d.day+'时' : grain==='day' ? d.day.slice(5).replace('-','/') : d.day.replace('-','/');
    const progress = d.total - d.ready - d.failed;
    const desc = `${grain==='hour' ? d.day+'时' : d.day}，共 ${d.total} 个，已完成 ${d.ready} 个，进行中 ${progress} 个，失败 ${d.failed} 个`;
    rows.push(`<tr><th scope="row">${escape(grain==='hour' ? d.day+':00' : d.day)}</th>
      <td>${number(d.total)}</td><td>${number(d.ready)}</td><td>${number(progress)}</td><td>${number(d.failed)}</td></tr>`);
    drawing += `<g><title>${escape(desc)}</title><rect x="${x-step/2}" y="${bottom-height}" width="${step}" height="${height}" fill="transparent"/>`;
    for (const [cls,n] of [['complete',d.ready],['progress',progress],['failure',d.failed]]) {
      const h=n/top*height; y-=h;
      drawing+=`<rect class="${cls}" x="${x-barWidth/2}" y="${y}" width="${barWidth}" height="${h}"/>`;
    }
    if (!d.total) drawing+=`<rect class="zero" x="${x-barWidth/2}" y="${bottom-1}" width="${barWidth}" height="1"/>`;
    if (ticks.has(i)) {
      const anchor = trend.length<=2 ? 'middle' : i===0 ? 'start' : i===trend.length-1 ? 'end' : 'middle';
      const tickX = anchor==='start' ? left : anchor==='end' ? right : x;
      drawing+=`<text x="${tickX}" y="153" text-anchor="${anchor}">${escape(label)}</text>`;
    }
    drawing+='</g>';
  }
  const legend=[['complete','已完成',totals.ready],['progress','进行中',totals.count-totals.ready-totals.failed],['failure','失败',totals.failed]];
  const tableName={hour:'分时数据',day:'每日数据',month:'每月数据',year:'每年数据'}[grain];
  return `<figure class="chart-wrap"><figcaption class="legend">${legend.map(([cls,label,n])=>
    `<span><i class="${cls}"></i>${label}<b>${number(n)}</b></span>`).join('')}</figcaption>
    <svg viewBox="0 0 515 163" role="img" aria-label="生成任务趋势，共 ${number(totals.count)} 项。下方可展开${tableName}。" class="trend">${drawing}</svg>
    <details class="trend-details"><summary>${tableName}</summary>
      <div tabindex="0" class="trend-table" role="region" aria-label="${tableName}">
      <table><thead><tr><th scope="col">时间</th><th scope="col">任务数</th><th scope="col">已完成</th><th scope="col">进行中</th><th scope="col">失败</th></tr></thead>
      <tbody>${rows.join('')}</tbody></table></div></details></figure>`;
}
function healthPanel(health, periodLabel) {
  const reasons={expiredPending:'已过期且仍待支付',missingCredit:'充值单缺少到账流水',creditMismatch:'充值单与到账流水不符',orphanCredit:'到账流水缺少充值单'};
  const payments=(health.paymentOrderSamples || []).map(row=>{
    const ref=link(href('reconciliation',{},'payment:'+row.id),row.id,'text-link identifier');
    return `<li>${ref}<small class="subline">${text(reasons[row.reason] || row.reason)}</small></li>`;
  });
  const usage=(health.unmatchedUsageSamples || []).map(row=>`<li>${link(href('reconciliation',{},'usage:'+row.targetId),row.targetId,'text-link identifier')}<small class="subline">${text(kind(row))} · 商家 ${text(row.owner)}</small></li>`);
  const indicators=[
    ['待核对充值',health.paymentOrdersToCheck,'笔','无充值账本','核对已过期仍挂账的支付宝充值单，以及本地订单和到账流水的缺失或不一致。',payments],
    ['未匹配任务的计费',health.unmatchedUsage,'笔','无计费账本','计费流水没有匹配到同一商家、同一类型的生成任务。',usage],
    ['授权成片下载失败',health.downloadFailures,'次','尚未采集','所选周期内，服务端授权后传输成片失败的请求次数。同一作品重试会按请求计数。',[]],
    ['上游接口错误',health.upstreamErrors,'次','尚未采集','所选周期内，APIMart 上传、提交和轮询等调用发生网络或 HTTP 错误的请求次数。',[]]
  ];
  return `<section class="panel health">${heading('异常监控',link(href('reconciliation'),'查看全部财务异常'))}<div class="health-grid">${indicators.map(([label,count,unit,missing,info,samples])=>{
    const value=count===undefined?'尚未采集':count===null?missing:number(count)+' '+unit;
    return `<details class="health-indicator"><summary><span class="health-name">${label}<small>${unit==='次'?escape(periodLabel):'当前'}</small></span><strong class="${count>0?'attention':count==null?'muted':''}">${escape(value)}</strong></summary>
    <div class="health-explanation"><p>${info}</p>${samples.length?`<h3>异常样本</h3><ul>${samples.join('')}</ul>`:''}</div></details>`;
  }).join('')}</div></section>`;
}
export function overview(data) {
  const m=data.metrics, period=Object.hasOwn(periods,data.period) ? data.period : 'all';
  const range = period==='day' ? {period,date:data.dayDate} : {period};
  const rangeLabel = period==='day' ? data.dayDate : periods[period];
  const grain = data.grain || 'day';
  const grainLabel = {hour:'按小时',day:'按日',month:'按月',year:'按年'}[grain];
  const periodPicker = `<div class="period-toolbar"><nav class="period-picker" aria-label="统计周期">
    ${Object.entries(periods).map(([id,label])=>{
      const params = id==='day' ? {period:id,date:data.dayDate || data.today} : {period:id};
      return `<a href="${escape(href('overview',params))}"${id===period?' aria-current="page"':''}>${label}</a>`;
    }).join('')}</nav>${period==='day' ? `<label class="stat-date">统计日期 <input type="date" name="date" data-stat-date value="${escape(data.dayDate)}" max="${escape(data.today)}" required></label>` : ''}</div>`;
  const commerceStat = data.commerceSummary;
  const stats = [
    ['merchants','当前商家总数',number(m.merchantCount),href('merchants')],
    ['jobs','生成任务',number(data.jobCount),href('jobs',range)],
    ['orders','业务订单',number(data.orderCount),href('orders',range)],
    m.creditedFen==null && commerceStat
      ? ['orders','会员与积分订单实收',`${money(commerceStat.paidFen)} <small>(${number(commerceStat.pointsGranted)} 积分)</small>`,href('orders',range),false]
      : ['orders','钱包入账',m.creditedFen==null?'无充值账本':money(m.creditedFen),href('reconciliation',{scope:'credits',...range}),m.creditedFen==null]
  ];
  const latency=m.videoP95Ms;
  const duration=latency==null?'<small>暂无已结束视频</small>':latency<1000?number(latency)+' 毫秒':
    latency<60000?number(Math.round(latency/100)/10)+' 秒':number(Math.round(latency/6000)/10)+' 分';
  return `<div class="overview-report">${periodPicker}<div class="panel stats">${stats.map(([ic,label,value,url,unavailable])=>
    `<a class="stat" href="${escape(url)}"><span class="label">${icon(ic)}${label}</span><strong${unavailable?' class="stat-unavailable"':''}>${value}</strong></a>`).join('')}</div>
    <div class="dashboard-pair"><section class="panel trend-panel">${heading('生成任务趋势',`<p>${escape(rangeLabel)} · ${grainLabel} · 北京时间</p>`)}${chart(data.trend,grain,range)}</section>
    <section class="panel run-panel">${heading('任务运行情况')}<div class="run-live" aria-label="当前队列">
      <a href="${href('jobs',{status:'ACTIVE'})}"><span>当前进行中</span><strong>${number(m.activeJobs)}</strong></a>
      <a href="${href('jobs',{status:'QUEUED'})}"><span>其中排队视频</span><strong>${number(m.queueDepth)}</strong></a></div>
      <div class="run-period"><h3>周期统计</h3><span>${escape(rangeLabel)}</span></div><div class="queue">
      <a href="${escape(href('jobs',{status:'FAILED',...range}))}"><span>生成失败</span><strong>${number(m.failedJobs)}</strong></a>
      <div class="queue-row"><span>视频审核拒绝</span><strong>${number(m.reviewRejected)}</strong></div>
      <div class="queue-row"><span title="所选周期内完成或失败的视频，95% 的处理耗时低于或等于该值">视频耗时 P95</span><strong>${duration}</strong></div></div></section></div>
    ${healthPanel(data.health,rangeLabel)}
    <section class="panel overview-jobs">${heading('最近生成任务',link(href('jobs',range),'查看任务明细'))}${data.recentJobs.length?table(jobHeads,jobRows(data.recentJobs,range)):empty('所选周期暂无生成任务')}</section></div>`;
}

function media(item) {
  if (!item.mediaPath || item.mediaPath!=='/api/admin/jobs/'+encodeURIComponent(item.id)+'/media') return '';
  const src=escape(item.mediaPath);
  const player = item.kind==='video' ? `<video src="${src}" controls preload="metadata" playsinline aria-label="待复核的视频"></video>` : `<img src="${src}" alt="待复核的生成图片">`;
  return `<section class="panel">${heading('成品预览')}<div class="section-body media-preview">${player}</div></section>`;
}
function paymentEvidence(row) {
  const differences=[];
  if (row.reason==='creditMismatch') {
    if (row.amountFen!==row.creditAmountFen) {
      const delta=row.creditAmountFen-row.amountFen;
      differences.push('实际入账'+(delta>0?'多':'少')+money(Math.abs(delta)));
    }
    if (row.owner!==row.creditOwner) differences.push('入账账号与订单账号不同');
    if (row.status!=='CREDITED') differences.push('已有入账流水，订单状态为「'+(states[row.status] || row.status)+'」');
  }
  const sides=[['订单金额',row.amountFen,row.owner,'没有对应订单'],['实际钱包入账',row.creditAmountFen,row.creditOwner,'没有入账流水']];
  return `<div class="finance-evidence"><dl class="finance-comparison">${sides.map(([label,value,owner,missing])=>`<div><dt>${label}</dt><dd class="evidence-amount">${money(value)}</dd><dd class="evidence-owner">${owner?'所属账号 '+ident(owner):missing}</dd></div>`).join('')}</dl>${differences.length?`<p class="evidence-difference">${escape(differences.join('。'))}。</p>`:''}</div>`;
}
export function detail(section,params,data,canWrite=false) {
  const r=data.item, isJob=section==='jobs', finance=section==='reconciliation',name=isJob?'任务复核':finance?'对账跟进':'售后跟进';
  const facts = finance ? [
    ['记录编号',ident(r.reference)],['核对结果',text(issueNames[r.reason] || (r.credited!=null?'已匹配':'暂无异常'))],
    ...(r.kind==='payment'?[['平台交易号',ident(r.tradeNo)],['入账时间',when(r.credited)],...(r.hasOrder?[['订单状态',badge(r.status)],['关联订单',link(href('orders',{},r.reference),r.reference,'text-link identifier')]]:[])]:[['计费所属账号',ident(r.owner)],['计费金额',r.pointsCost!=null?`${number(r.pointsCost)} 积分`:money(r.amountFen)],['任务类型',text(kind({kind:r.usageKind}))]])
  ] : [
    [isJob?'任务编号':'订单编号',ident(r.id)],['所属商家',link(href('merchants',{q:r.owner}),merchantName(r))+sub(r.owner)],
    [isJob?'任务类型':'订单类型',text(kind(r))],
    [isJob?'生成状态':'订单状态',badge(isJob?r.state:r.status)],['创建时间',when(r.created)],
    [isJob?'更新时间':'到期时间',when(isJob?r.updated:r.expires)]
  ];
  if (isJob) {
    facts.push(['计费金额',r.pointsCost!=null?`${number(r.pointsCost)} 积分`:money(r.amountFen)],['计费状态',badge(r.feeState)]);
    if (r.templateName) facts.push(['使用模板',text(r.templateName)]);
    if (r.aspectRatio) facts.push(['输出画幅',text(r.aspectRatio)]);
    if (r.providerId) facts.push(['上游任务号',ident(r.providerId)]);
    if (r.scriptPreview) facts.push(['口播 / 分镜',`<span class="reason">${text(r.scriptPreview)}</span>`]);
    if (r.deletedAt) facts.push(['商家删除时间',when(r.deletedAt)]);
    if (r.error) facts.push(['失败原因',`<span class="error-text">${text(r.error)}</span>`]);
  } else if (!finance) {
    facts.push([r.kind==='preview'?'模拟金额':'订单金额',money(r.amountFen)]);
    if (r.skuTitle) facts.push(['购买商品',text(r.skuTitle)]);
    if (r.pointsGranted) facts.push(['发放积分',`${number(r.pointsGranted)} 积分`]);
    if (r.payChannel) facts.push(['支付方式',r.payChannel==='sandbox'?'沙盒体验（免实付）':'钱包余额支付']);
    if (r.tradeNo) facts.push([r.kind?.startsWith('commerce_')?'商品编码':'平台交易号',ident(r.tradeNo)]);
    if (r.credited!=null) facts.push(['到账时间',when(r.credited)]);
    if (r.kind==='alipay') facts.push(['实际钱包入账',money(r.creditAmountFen)],['实际入账账号',ident(r.creditOwner)],
      ['核对账务',link(href('reconciliation',{},'payment:'+r.id),issueNames[r.reconciliationReason] || '查看账务证据')]);
    if (r.jobId) facts.push(['关联任务',link(href('jobs',{},r.jobId),r.jobId,'text-link identifier')]);
  }
  const note=isJob?'复核记录用于运营跟进，生成状态由任务流程更新。':'这里保存人工跟进记录。退款须在支付渠道办理，金额与状态以渠道凭证为准。';
  const canRecord=!finance || r.reason || data.version;
  const forceFailPanel = isJob && canWrite && !['READY','FAILED'].includes(r.state)
    ? `<section class="panel"><div class="section-head"><h2>异常处理 · 终止卡死任务</h2><span class="badge wait">进行中</span></div><div class="section-body">
        <form id="job-force-fail-form" class="case-form"><p class="hint">若上游供应商长期卡住或需要人工介入止损，终止后任务将置为失败，系统自动退还本次冻结积分/额度。</p>
        <label class="field"><span>终止原因</span><textarea name="reason" required maxlength="500" placeholder="填写人工终止与退还积分的原因"></textarea></label>
        <p class="form-error" role="alert" hidden></p><button type="submit" class="secondary">终止任务并退还冻结积分</button></form></div></section>`
    : '';
  return link(href(section,params),'返回'+listTitles[section],'text-link back')+
    `<section class="panel record-detail">${heading(isJob ? r.title || '生成任务':finance?'账务证据':'订单信息')}${finance && r.kind==='payment'?paymentEvidence(r):''}<dl class="facts">${facts.map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></section>
    ${isJob?media(r):''}
    ${isJob && r.kind==='video' && r.state==='READY' && r.deletedAt==null?'<section class="panel" id="delivery"><p class="busy" role="status">正在读取成片交付状态…</p></section>':''}
    ${forceFailPanel}
    ${canRecord?`<section class="panel">${heading(name,caseCell(r))}<div class="section-body">
      <form id="case-form" data-version="${data.version}" class="case-form"><p class="hint">${note}</p>
      <label class="field"><span>处理状态</span><select name="status">${options({open:'跟进中',resolved:'已处理'},r.caseStatus || 'open')}</select></label>
      <label class="field"><span>处理记录</span><textarea name="reason" required maxlength="500" placeholder="填写核查情况与处理结果"></textarea></label>
      ${['alipay','payment'].includes(r.kind)?'<label class="field"><span>外部退款参考号（已在渠道办理时填写）</span><input name="externalRefundReference" maxlength="100" pattern="[a-zA-Z0-9._\\-]{1,100}" autocomplete="off"></label>':''}
      <p class="form-error" role="alert" hidden></p><button type="submit" class="primary">保存${name}记录</button></form></div></section>`:''}
    <section class="panel record-history">${heading('历史记录',data.history.length?`<span class="muted">${data.history.length===100?'最近 ':''}${number(data.history.length)} 条</span>`:'')}<div class="section-body">${data.history.length ? data.history.map(h=>`<article class="history-item"><div class="action-line"><div><strong>${text(auditEntry(h))}</strong> ${h.details?.status?badge(h.details.status):''}</div><time>${escape(date(h.created))}</time></div><p>${text(h.reason)}</p><small class="history-author">经办人 · ${text(h.actor)}（${text(roleText(h.role))}）</small>${h.details?.externalRefundReference?sub('外部退款参考号 '+h.details.externalRefundReference):''}</article>`).join(''):'<p class="muted">尚无处理记录。</p>'}</div></section>`;
}
export function delivery({held,version},canWrite) {
  const action=held?'恢复交付':'暂停交付';
  const description=held?'商家的预览和下载已暂停，后台仍可复核成品。':'商家可以预览和下载此成片。暂停交付会关闭此视频的商家访问。';
  return `<div class="service-row"><div class="action-line"><div><h2>成片交付</h2><p class="hint">${description}</p></div><div><span class="badge ${held?'wait':'good'}">${held?'已暂停':'可交付'}</span>${canWrite?`<button type="button" class="secondary" aria-controls="control-delivery" aria-expanded="false" data-open-form="delivery">${action}</button>`:''}</div></div>
  ${canWrite?`<form class="service-form" id="control-delivery" data-held="${!held}" data-version="${version}" hidden><label class="field"><span>${action}的原因</span><textarea name="reason" required maxlength="200"></textarea></label><p class="form-error" role="alert" hidden></p><div class="actions"><button type="submit" class="primary">确认${action}</button><button type="button" class="secondary" data-close-form="delivery">取消</button></div></form>`:''}</div>`;
}
const services={
  generation:['内容生成','控制新提交的图片、视频、脚本与分镜请求。已受理的任务继续处理。'],
  payment:['新建订单','控制新充值与模拟视频订单。已有订单仍可查单、接收支付回调。']
};
export function controls(state,canWrite) {
  return `<section class="panel">${Object.entries(services).map(([key,[name,description]])=>{
    const {enabled,version,availability}=state[key], action=enabled?'暂停受理':'恢复受理';
    return `<article class="service-row" data-service="${key}" data-version="${version}"><div class="action-line"><div><h2>${name}</h2><p class="hint">${description}</p>${availability?`<p class="hint">${text(availability.description)}</p>`:''}</div>
      <div><span class="badge ${enabled && availability?.available!==false?'good':'wait'}">${!enabled?'已暂停':availability?.available===false?'服务未就绪':'可受理'}</span>${canWrite?`<button class="secondary" type="button" data-open-form="${key}" aria-expanded="false" aria-controls="control-${key}">${action}</button>`:'<span class="muted">仅管理员可修改</span>'}</div></div>
      ${canWrite?`<form id="control-${key}" class="service-form" data-key="${key}" data-enabled="${!enabled}" data-version="${version}" hidden>
        <label class="field"><span>${action}的原因</span><textarea name="reason" required maxlength="200" placeholder="填写原因，供操作日志追溯"></textarea></label>
        <p class="form-error" role="alert" hidden></p><div class="actions"><button class="primary" type="submit">确认${action}</button><button class="secondary" type="button" data-close-form="${key}">取消</button></div></form>`:''}</article>`;
  }).join('')}</section>`;
}

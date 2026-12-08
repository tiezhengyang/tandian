'use strict';

/**
 * 创意文案纯函数：离线、确定性、不联网、不读写文件。
 * 只基于传入内容生成，不编造品牌、配料、店铺或镜头细节。
 */

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const PRODUCT_STYLE = '商业食品摄影，真实实拍质感，斜上方近景，主体完整入画，柔和侧光呈现食材与器皿质感，简洁背景，浅景深，自然色彩，保留描述中的摆盘，不另加配料、品牌标识、文字或水印';

/**
 * 生成可直接复制到 Midjourney / 即梦的中文食品摄影提示词。
 * @param {string} description 用户填写的产品描述（原样保留，不扩写不编造）
 * @returns {string} 整段提示词，不超过 450 字
 */
function productPrompt(description) {
  const base = clean(description);
  const text = base
    ? `${base}。${PRODUCT_STYLE}。`
    : `一张诱人的食品摄影作品。${PRODUCT_STYLE}。`;
  return text.length > 450 ? text.slice(0, 447) + '……' : text;
}

const SHOT_META = [
  {
    title: '开场镜头',
    frame: '开场画面：以与主题相关的氛围画面切入，节奏明快，抓住注意力',
    transition: '随后硬切进入门店画面',
  },
  {
    title: '门店镜头',
    frame: '门店画面：展示真实门店环境与整体氛围，镜头平稳，体现到店体验',
    transition: '镜头顺势过渡到产品特写',
  },
  {
    title: '产品镜头',
    frame: '产品画面：聚焦产品主体特写，突出质感与细节，收尾干净利落',
    transition: '',
  },
  {
    title: '收尾镜头',
    frame: '收尾画面：定格招牌亮点与到店指引，画面节奏干脆收束',
    transition: '',
  },
];

function slotFrameDirection(slot, template, noAvatar = false) {
  const base = SHOT_META[slot]?.frame || SHOT_META[0].frame;
  if (!template) return base;
  const cat = String(template.category || '');
  const id = String(template.id || '');
  if (slot === 0) {
    if (noAvatar) return '开场画面：无出镜人物，以门店氛围或招牌菜微动态镜头直接切入主题';
    if (cat.includes('快剪')) return '开场画面：出镜人正面近景快速切入点题，衔接节奏紧凑';
    if (cat.includes('氛围')) return '开场画面：出镜人自然轻松进入画框，暖调光线铺垫故事氛围';
    if (cat.includes('动线')) return '开场画面：出镜人门外/门口第一视角带路入店，镜头流畅过渡';
    return '开场画面：出镜人亲切开场点明亮点，自然引出店内实拍';
  }
  if (slot === 1) {
    if (cat.includes('动线') || /atmosphere|patio/.test(id)) return '门店画面：沿门头、吧台与座位动线平稳推进，完整展示真实空间';
    if (cat.includes('氛围')) return '门店画面：柔和环境光下缓扫窗边、餐桌或吧台质感，保留舒缓呼吸感';
    return base;
  }
  if (/hotpot|bbq/.test(id)) return '产品画面：近距离聚焦锅底或烤盘质感与热气细节，收尾干脆利落';
  if (cat.includes('氛围')) return '产品画面：浅景深近景展现杯盏、切面与摆盘纹理，定格收尾';
  return base;
}

/**
 * 按 order 生成单一中文分镜脚本字符串。
 * @param {string} idea 创作主题/想法（必须包含在结果中）
 * @param {string[]} lines 口播文字数组（中文或英文均可，原样保留）
 * @param {number[]} [order] 镜头顺序，默认 [0,1,2]；0=开场 1=门店 2=产品
 * @param {{ template?: object, visualCue?: string, avatarMode?: string }} [options]
 * @returns {string} 完整分镜脚本
 */
function storyboardText(idea, lines, order = [0, 1, 2], options = {}) {
  const theme = clean(idea);
  const template = options?.template || null;
  const noAvatar = options?.avatarMode === 'none';
  const visualCue = clean(options?.visualCue);
  const shotDirections = Array.isArray(options?.shotDirections) ? options.shotDirections.map(clean).filter(Boolean) : [];
  const shotOrder = order.slice();
  while (shotOrder.length < shotDirections.length) {
    shotOrder.push(3);
  }
  const shots = shotOrder.map((slot, index) => {
    const safeSlot = Number.isInteger(slot) && SHOT_META[slot] ? slot : 0;
    const meta = SHOT_META[safeSlot];
    const line = safeSlot < 3 ? clean(lines?.[safeSlot]).replace(/[「」]/g, '“') : '';
    const spoken = line ? `口播「${line}」` : '口播（本镜头无台词，以画面为主）';
    const adapted = shotDirections[index] ? `执行画面：${shotDirections[index]}` : '';
    const parts = [`${index + 1}. ${meta.title}`, slotFrameDirection(safeSlot, template, noAvatar), ...(adapted ? [adapted] : []), spoken];
    const next = SHOT_META[shotOrder[index + 1]];
    if (next) parts.push(`衔接：切入${next.title}。`);
    return parts.join('\n');
  });
  const head = [
    theme ? `主题：${theme}` : '',
    visualCue ? `导演画面提示：${visualCue}` : '',
  ].filter(Boolean).join('\n');
  return (head ? head + '\n' : '') + shots.join('\n\n');
}

function storyboardSpeech(storyboard, order = [0, 1, 2]) {
  const lines = ['', '', ''];
  let scene;
  for (const line of storyboard.split(/\r?\n/u)) {
    const heading = /^\s*(?:\d+[.、]\s*)?(开场|门店|产品)(?:镜头|[｜：:])/u.exec(line);
    if (heading) scene = ['开场', '门店', '产品'].indexOf(heading[1]);
    const whole = /^\s*(?:(?:\d+[.、]\s*)?(?:开场|门店|产品)[｜|]\s*)?口播\s*[:：]?\s*「([^\r\n]*)」[ \t]*$/u.exec(line);
    const speech = whole || /口播\s*[:：]?\s*「([^」]+)」|(?:^|[｜|])\s*口播\s*[:：]\s*([^｜|]+)/u.exec(line);
    const text = (speech?.[1] ?? speech?.[2] ?? '').replace(/\u2028/g, '\n').trim();
    if (!text) continue;
    const index = scene ?? order.find(slot => !lines[slot]) ?? order.at(-1);
    lines[index] = [lines[index], text].filter(Boolean).join(' ');
  }
  return lines;
}

function storyboardVisuals(storyboard) {
  return storyboard.replace(/口播\s*[:：]?\s*(?:「[^」\r\n]*」|（[^）\r\n]*）|[^｜|\r\n]*)/gu, '').trim();
}

function defaultPresenterCopy({ shop, dish }, language) {
  return language === 'en' ? `Welcome to ${shop}. Let's see ${dish}.` : `来${shop}，看看${dish}。`;
}

module.exports = { productPrompt, storyboardText, storyboardSpeech, storyboardVisuals, defaultPresenterCopy };

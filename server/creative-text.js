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
];

/**
 * 按 order 生成单一中文分镜脚本字符串。
 * @param {string} idea 创作主题/想法（必须包含在结果中）
 * @param {string[]} lines 口播文字数组（中文或英文均可，原样保留）
 * @param {number[]} [order] 镜头顺序，默认 [0,1,2]；0=开场 1=门店 2=产品
 * @returns {string} 完整分镜脚本
 */
function storyboardText(idea, lines, order = [0, 1, 2]) {
  const theme = clean(idea);
  const shots = order.map((slot, index) => {
    const meta = SHOT_META[Number.isInteger(slot) && SHOT_META[slot] ? slot : 0];
    const line = clean(lines?.[slot]).replace(/[「」]/g, '“');
    const spoken = line ? `口播「${line}」` : '口播（本镜头无台词，以画面为主）';
    const parts = [`${index + 1}. ${meta.title}`, meta.frame, spoken];
    const next = SHOT_META[order[index + 1]];
    if (next) parts.push(`衔接：切入${next.title}。`);
    return parts.join('\n');
  });
  const head = theme ? `主题：${theme}\n` : '';
  return head + shots.join('\n\n');
}

module.exports = { productPrompt, storyboardText };

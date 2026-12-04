const springCourt = {
  title: 'The Oldest Chinese Restaurant in Singapore: Spring Court', author: 'SETHLUI.com',
  source: 'https://www.youtube.com/watch?v=53fPxmc1MBg', license: 'CC BY 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/3.0/', changes: '节选实拍镜头并裁成竖屏，替换了原声。',
};
const jinTingWan = {
  title: 'Behind The Plate · Jin Ting Wan', author: 'SETHLUI.com', source: 'https://www.youtube.com/watch?v=yvCR-EqMhng',
  license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
};
const templates = [
  {
    id: 'viral-food-15s', name: '15秒AI爆款探店', category: '爆品快剪', rhythm: '15 秒 · 爆款四拍卡点',
    flow: '3秒钩子开场 → 爆品高光特写 → 门店空间 → 食欲定格', skill: 'food-signature-dish', voice: 'crisp',
    duration: 15,
    prompt: '15秒高转化探店爆款节奏：前3秒由出镜人或强氛围画面直接抛出店名与招牌菜核心卖点抓住停留；随后切招牌菜品炭火焦香、汁水或色泽微距特写；第三拍自然带逛暖光堂食与吧台环境；结尾回到招牌菜与门头氛围定格完成到店转化。短句利落，画面紧跟商家实拍与已确认菜品特征，不虚构未确认价格或优惠。',
    order: [0, 2, 1], minimum: [3.0, 4.5, 4.5], color: '0x261a14',
    productionSpec: {
      hookStyle: '前3秒直接点名店铺与招牌卖点，情绪饱满抓住划屏停留',
      lightingPalette: '暖金高饱和商业探店影调，保留真实炭火/暖灯高光与食材食欲色温',
      cameraGrammar: '黄金首镜中近景 + 菜品微距慢推拉 + 门店平稳横移 + 末拍微微俯拍定格',
      audioDesign: '清亮干脆口播搭配真实厨房滋滋/门店暖意环境底噪，末拍留半秒自然余韵',
      assetGuidance: {
        envTip: '优先选有门头招牌或暖光堂食坐席的实拍图',
        productTip: '优先选斜45°或近景高清、能看清表面光泽与配料的菜品图',
        factTip: '填清「菜品做法/口感/门店位置或特色」最易出爆款口播',
      },
      shots: [
        { slot: 0, role: 'presenter', weight: 3.0, beatLabel: '黄金3秒钩子', shotType: '中近景', cameraMove: '轻微稳推', visualFocus: '抛出店名与招牌卖点，表情亲切自然、第一时间抓住停留', soundCue: '高能量吸睛首句 + 门店现场轻量环境声' },
        { slot: 2, role: 'product', weight: 4.5, beatLabel: '爆品高光特写', shotType: '近景微距', cameraMove: '斜角缓慢推近', visualFocus: '聚焦菜品真实色泽、油润纹理或热气细节，严格保持实拍形状与配料', soundCue: '自然烹饪滋滋/汤汁微响衬托主角食欲感' },
        { slot: 1, role: 'environment', weight: 4.5, beatLabel: '堂食空间沉浸', shotType: '中全景', cameraMove: '平稳横移带逛', visualFocus: '展现店内真实灯光、桌椅氛围与招牌区域，保持与开场光线连贯', soundCue: '自然环境空间声与口播无缝过渡' },
        { slot: 2, role: 'product', weight: 3.0, beatLabel: '招牌回扣收尾', shotType: '近景定格', cameraMove: '微俯拍稳镜收尾', visualFocus: '再次强化菜品诱人呈现并与门面氛围呼应，收口干净引导到店', soundCue: '口播干脆收束，保留半秒门店氛围余韵' },
      ],
    },
  },
  {
    id: 'signature-dish', name: '招牌菜快剪', category: '爆品快剪', rhythm: '正餐小吃 · 利落',
    flow: '网红开场 → 招牌菜特写 → 门店收尾', skill: 'food-signature-dish', voice: 'crisp',
    prompt: '开场尽早报菜名，先看整份菜，再给有实拍支撑的细节，最后用门头或现场环境收尾。短句，节奏快。',
    order: [0, 2, 1], minimum: [2.8, 2.5, 3.5], color: '0x271915',
  },
  {
    id: 'hotpot-boil', name: '沸腾红汤火锅', category: '爆品快剪', rhythm: '火锅红汤 · 强节奏', media: 'signature-dish',
    flow: '网红开场 → 沸腾锅底特写 → 门店收尾', skill: 'food-signature-dish', voice: 'crisp',
    prompt: '开场直入锅底和招牌肉卷，突出热气与食材新鲜度，末尾带出门店堂食氛围。',
    order: [0, 2, 1], minimum: [2.8, 2.5, 3.5], color: '0x271515',
  },
  {
    id: 'bbq-sizzle', name: '炭火烤肉滋滋', category: '爆品快剪', rhythm: '烧烤烤肉 · 烟火气', media: 'signature-dish',
    flow: '网红开场 → 烤盘滋滋特写 → 门店收尾', skill: 'food-signature-dish', voice: 'crisp',
    prompt: '先给炭火烤肉高光特写，短句带出肉质与蘸料搭配，结尾交代夜间聚餐环境。',
    order: [0, 2, 1], minimum: [2.8, 2.5, 3.5], color: '0x261a14',
  },
  {
    id: 'cafe-dessert', name: '咖啡甜品慢拍', category: '氛围慢拍', rhythm: '咖啡甜品 · 舒缓',
    flow: '网红开场 → 座位与吧台 → 饮品甜点', skill: 'food-cafe-dessert', voice: 'soft',
    prompt: '用自然的聊天语气。门店段围绕一个真实可见的细节，菜品段给杯中、切面或摆盘特写。句中留停顿。',
    order: [0, 1, 2], minimum: [3.6, 4.5, 4], color: '0x332720',
  },
  {
    id: 'bistro-evening', name: '小酒馆微醺夜色', category: '氛围慢拍', rhythm: '餐酒小馆 · 舒缓', media: 'cafe-dessert',
    flow: '网红开场 → 暖灯吧台氛围 → 招牌特调', skill: 'food-cafe-dessert', voice: 'soft',
    prompt: '语气温柔松弛，先带出夜晚暖光氛围，再聚焦招牌菜或特调细节。',
    order: [0, 1, 2], minimum: [3.6, 4.5, 4], color: '0x231d21',
  },
  {
    id: 'cafe-host-story', name: '主理人日常治愈', category: '氛围慢拍', rhythm: '独立咖啡 · 故事感', media: 'cafe-dessert',
    flow: '网红开场 → 阳光窗边落座 → 手冲出品', skill: 'food-cafe-dessert', voice: 'natural',
    prompt: '像跟老朋友聊日常一样开场，展示靠窗环境与招牌饮品的搭配。',
    order: [0, 1, 2], minimum: [3.6, 4.5, 4], color: '0x2e2620',
  },
  {
    id: 'store-atmosphere', name: '店面氛围路线', category: '动线打卡', rhythm: '门头空间 · 循序',
    flow: '网红开场 → 门头入店 → 主推菜收尾', skill: 'food-store-atmosphere', voice: 'natural',
    prompt: '像带观众走一遍店面。从门头到入口，再到可见的店内空间，菜品只介绍一个已确认的特点。不要推测面积和舒适度。',
    order: [0, 1, 2], minimum: [3, 5, 3.2], color: '0x191e20',
  },
  {
    id: 'street-patio', name: '街角法式门头逛店', category: '动线打卡', rhythm: '街角外摆 · 轻快', media: 'store-atmosphere',
    flow: '网红开场 → 街角招牌入店 → 人气出品', skill: 'food-store-atmosphere', voice: 'natural',
    prompt: '从街头门头切入室内吧台与点单区，最后定格在招牌出品上，节奏明快自然。',
    order: [0, 1, 2], minimum: [3, 5, 3.2], color: '0x2a1d1c',
  },
  {
    id: 'host-taste-note', name: '达人带逛实拍线', category: '动线打卡', rhythm: '真人出镜 · 沉浸', media: 'store-atmosphere',
    flow: '网红开场 → 吧台点单实景 → 端盘试吃', skill: 'food-store-atmosphere', voice: 'crisp',
    prompt: '以第一视角带逛为主，从门口到点单出品一气呵成，口播亲切自然。',
    order: [0, 1, 2], minimum: [3, 5, 3.2], color: '0x24201c',
  },
  {
    id: 'group-buy-combo', name: '双人套餐满桌种草', category: '团购种草', rhythm: '双人正餐 · 高转化', media: 'signature-dish',
    flow: '网红开场 → 满桌套餐全景 → 门店地址', skill: 'food-signature-dish', voice: 'crisp',
    prompt: '开场点明双人餐重点菜品，紧接展示多道菜品同框质感，结尾交代到店指引。',
    order: [0, 2, 1], minimum: [2.8, 2.5, 3.5], color: '0x26211c',
  },
  {
    id: 'afternoon-tea-deal', name: '下午茶双人套餐', category: '团购种草', rhythm: '甜品饮品 · 划算', media: 'cafe-dessert',
    flow: '网红开场 → 蛋糕饮品特写 → 靠窗座位', skill: 'food-cafe-dessert', voice: 'soft',
    prompt: '先晒甜品与咖啡组合亮点，再切到适合约会聊天的店内座位环境。',
    order: [0, 2, 1], minimum: [2.8, 2.5, 3.5], color: '0x312622',
  },
  {
    id: 'script-notebook', name: '周末探店打卡清单', category: '团购种草', rhythm: '攻略笔记 · 清单风', media: 'cafe-dessert',
    flow: '网红开场 → 必点招牌清单 → 门店指引', skill: 'food-cafe-dessert', voice: 'natural',
    prompt: '以打卡清单口吻推荐招牌单品，配合舒缓清晰的门店环境展示收尾。',
    order: [0, 2, 1], minimum: [2.8, 2.5, 3.5], color: '0x2b241f',
  },
  {
    id: 'food-host-guide-v1', name: '博主出镜讲解', category: '固定同款', rhythm: '15 秒 · 人物讲解',
    flow: '博主介绍门店 → 门店环境 → 招牌产品', skill: 'food-host-guide', voice: 'natural',
    presenterRemix: true, order: [0, 1, 2],
    prompt: '第一镜由选定的出镜人物介绍当前门店，第二镜展示所选门店环境，第三镜讲本次主推产品。以商家确认的资料为准。口播要能在十五秒内自然说完。',
    attribution: { ...jinTingWan,
      changes: '节选茶师本人讲解招牌茶的现场原声与画面，裁切为竖屏并穿插同店镜头。' },
    example: { version: 1, attribution: { ...jinTingWan, changes: '示例选用茶师介绍茶饼的片段及同店照片。讲解经竖屏裁切、音画同步轻微加速，保留本人原声。' }, media: {
      environment: 'food-host-guide-example-environment.jpg', product: 'food-host-guide-example-product.jpg',
      process: 'food-host-guide-example-process.mp4',
    } },
    remix: { version: 1, fps: 30, frames: 450, aspectRatio: '9:16', audioSource: 'process',
      outputCredits: `如使用内置示例：${jinTingWan.title} · ${jinTingWan.author}, ${jinTingWan.source}, ${jinTingWan.license} (${jinTingWan.licenseUrl})。片段经竖屏裁切、音画同步轻微加速，保留本人原声。`,
      shots: [
        { endFrame: 240, slot: 'process', label: '出镜讲解视频', motion: 'hold', direction: '面对镜头讲解，录下完整的十五秒原声' },
        { endFrame: 330, slot: 'environment', label: '门店环境照', motion: 'pull-out', direction: '切入店内环境，保留讲解声' },
        { endFrame: 450, slot: 'product', label: '招牌出品照', motion: 'push-in', direction: '推近成品，听完最后一句' },
      ] },
  },
  {
    id: 'restaurant-visit-v1', name: '粤菜餐厅探店', category: '固定同款', rhythm: '15 秒 · 门店到出品',
    flow: '餐厅入口 → 堂食空间 → 厨师出品 → 招牌菜', skill: 'restaurant-visit', voice: 'natural',
    order: [0, 1, 2],
    prompt: '沿已选门店的入口和空间介绍本店，再展示主推产品的出品与成品细节。以本次门店照片、产品照片及确认的卖点为准；缺少制作信息时使用有参考依据的产品细节。',
    attribution: { ...jinTingWan,
      changes: '实拍镜头经竖屏裁切、推拉和慢放，另配普通话合成旁白与餐厅环境声。' },
    example: { version: 2, attribution: springCourt, media: {
      environment: 'restaurant-visit-example-environment.jpg', interior: 'restaurant-visit-example-interior.jpg',
      process: 'restaurant-visit-example-process.mp4', product: 'restaurant-visit-example-product.jpg',
    } },
    remix: { version: 1, fps: 30, frames: 450, aspectRatio: '9:16', audioFile: 'restaurant-visit-v1.m4a',
      outputCredits: `如使用内置示例画面：${springCourt.title} · ${springCourt.author}, ${springCourt.source}, ${springCourt.license} (${springCourt.licenseUrl})，已节选、竖屏裁切。环境声：Restaurant.wav · soloan, https://freesound.org/people/soloan/sounds/82910/ (CC0)，已节选混音。普通话为合成旁白。`,
      shots: [
        { endFrame: 105, slot: 'environment', label: '餐厅入口照', motion: 'push-in', direction: '由门头或迎宾入口缓缓推向招牌' },
        { endFrame: 210, slot: 'interior', label: '堂食环境照', motion: 'pull-out', direction: '从餐桌轻轻拉开，带到座位和空间布局' },
        { endFrame: 372, slot: 'process', label: '制作或上菜视频', motion: 'hold', direction: '近景拍一个完整动作' },
        { endFrame: 450, slot: 'product', label: '招牌菜特写照', motion: 'hold', direction: '用菜品细节收尾' },
      ] },
  },
  {
    id: 'coffee-counter-v1', name: '咖啡吧台三镜复刻', category: '固定同款', rhythm: '8 秒 · 吧台到成品',
    flow: '吧台环境 → 制作动作 → 成品俯拍', skill: 'coffee-counter', voice: 'natural',
    order: [0, 1, 2],
    prompt: '先建立所选门店的吧台空间，再用近景呈现有素材依据的制作动作或出品细节，最后用俯拍展示本次主推产品。保持容器、配色与参考一致。',
    attribution: { title: 'Espresso video', author: 'Rosatrieu at English Wikipedia', source: 'https://commons.wikimedia.org/wiki/File:Espresso_video.ogv',
      license: 'CC BY-SA 3.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
      changes: '样片经节选、竖屏裁切、俯拍旋转并替换声音。' },
    remix: { version: 1, fps: 30, frames: 240, aspectRatio: '9:16', audioFile: 'coffee-counter-v1.m4a',
      shots: [
        { endFrame: 72, slot: 'environment', label: '吧台环境照', motion: 'hold', direction: '吧台环境中近景' },
        { endFrame: 168, slot: 'process', label: '制作过程视频', motion: 'hold', direction: '制作动作特写，保留实拍运动' },
        { endFrame: 240, slot: 'product', label: '成品照', motion: 'hold', direction: '成品俯拍收尾' },
      ] },
  },
];

const { readFileSync } = require('node:fs');
const { isAbsolute, resolve } = require('node:path');
const safeMediaFile = /^[a-z0-9][a-z0-9_.-]{0,100}\.(jpg|jpeg|png|webp|mp4|webm)$/i;
const cleanSpecText = (value, max = 140) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

function defaultWordBudget(seconds = 8) {
  const sec = Number.isFinite(Number(seconds)) ? Math.max(4, Math.min(30, Number(seconds))) : 8;
  const min = Math.max(20, Math.round(sec * 4.5));
  const max = Math.min(180, Math.max(min + 12, Math.round(sec * 7.2)));
  return { min, max };
}

const CATEGORY_SPECS = {
  爆品快剪: {
    hookStyle: '前2–3秒亮出招牌菜或门店亮点，短句快节奏抓停留',
    lightingPalette: '暖色高对比餐饮实拍色调，突出食材油脂与鲜亮质感',
    cameraGrammar: '近景切特写快速切换 + 轻微稳推镜，收尾交代门店',
    audioDesign: '明快紧凑口播搭配食物滋滋/环境声，音画利落卡点',
    assetGuidance: { envTip: '门头或暖光堂食图，主体明亮清晰', productTip: '近景菜品高亮照，看清摆盘与食材纹理', factTip: '写出招牌菜做法/口感，口播转化更好' },
  },
  氛围慢拍: {
    hookStyle: '自然聊天式轻柔入画，先定调再带出招牌单品',
    lightingPalette: '柔和暖白或奶油自然光，保留浅景深桌面空气感',
    cameraGrammar: '舒缓横移与缓慢推近特写，留出适当呼吸感停顿',
    audioDesign: '温柔松弛人声配细腻环境背景声，避免生硬切声',
    assetGuidance: { envTip: '窗边座位、吧台陈设或柔和室内灯光照', productTip: '杯盏、切面或精致摆盘特写照', factTip: '写一句店内空间或风味特点，更有故事感' },
  },
  动线打卡: {
    hookStyle: '第一视角门头带逛引入，从外到内递进浏览',
    lightingPalette: '真实通透现场光感，色彩还原门头与动线全貌',
    cameraGrammar: '推门步入视角 + 空间顺滑移镜 + 出品近景收束',
    audioDesign: '带逛式清亮讲解衔接自然走动与门店氛围声',
    assetGuidance: { envTip: '清晰门头入口或完整座位通道动线照', productTip: '招牌端盘出品全景或主推产品近景照', factTip: '填上街道位置或店内动线亮眼处更真实' },
  },
  团购种草: {
    hookStyle: '直击双人/多人分享或高频必点清单，突出值感',
    lightingPalette: '饱满真实桌面灯光，突出份量感与满桌色泽',
    cameraGrammar: '多角度桌景近推 + 单品纹理切镜 + 门店收尾',
    audioDesign: '条理清晰的种草口播搭配热烈而不嘈杂的用餐氛围音',
    assetGuidance: { envTip: '整洁餐区或多人聚餐环境图', productTip: '丰富套餐拼盘或主推核心菜品正面图', factTip: '写出适合几人吃、必点理由与产品卖点' },
  },
  固定同款: {
    hookStyle: '按模板固定镜头节拍精准复刻，声画严丝合缝',
    lightingPalette: '贴合原同款模板质感与自然真实光比',
    cameraGrammar: '按镜头卡点执行推拉与固定定格',
    audioDesign: '严格按成片时长安排口播字数与同步氛围音',
    assetGuidance: { envTip: '清晰展示与模板对应的门店/入口画面', productTip: '突出核心出品角度与完整产品外形', factTip: '补充最核心门店地址与卖点，台词在规定秒数内读完' },
  },
};

function defaultShotsForItem(item) {
  const order = Array.isArray(item.order) && item.order.length === 3 ? item.order : [0, 2, 1];
  const minimum = Array.isArray(item.minimum) && item.minimum.length === 3 ? item.minimum : [3, 3, 3];
  const slotLabels = {
    0: { role: 'presenter', beatLabel: '开场吸睛带入', shotType: '中近景', cameraMove: '轻微稳推', visualFocus: '抛出门店与主推亮点的黄金开场画面', soundCue: '自然开场口播与门店轻氛围音' },
    1: { role: 'environment', beatLabel: '门店空间展示', shotType: '中全景', cameraMove: '平稳横移', visualFocus: '真实呈现场地灯光、门头或桌椅陈设', soundCue: '连续人声旁白配门店现场氛围底噪' },
    2: { role: 'product', beatLabel: '菜品爆点特写', shotType: '微距近景', cameraMove: '缓慢推近对焦', visualFocus: '紧盯主推菜品或商品材质、色彩与真实细节', soundCue: '贴合食材质感的细腻环境音衬托口播' },
  };
  return order.map(slot => ({ slot, weight: minimum[slot] || 3, ...slotLabels[slot] }));
}

function normalizeProductionSpec(raw = {}, item = {}) {
  const base = CATEGORY_SPECS[item.category] || CATEGORY_SPECS['爆品快剪'];
  const seconds = item.duration ?? (item.remix ? item.remix.frames / item.remix.fps : 8);
  const rawGuidance = raw.assetGuidance || {};
  const assetGuidance = {
    envTip: cleanSpecText(rawGuidance.envTip, 80) || base.assetGuidance.envTip,
    productTip: cleanSpecText(rawGuidance.productTip, 80) || base.assetGuidance.productTip,
    factTip: cleanSpecText(rawGuidance.factTip, 80) || base.assetGuidance.factTip,
  };
  let wordBudget = defaultWordBudget(seconds);
  if (raw.wordBudget && Number.isFinite(Number(raw.wordBudget.min)) && Number.isFinite(Number(raw.wordBudget.max))) {
    const min = Math.max(12, Math.min(140, Math.round(Number(raw.wordBudget.min))));
    const max = Math.max(min + 8, Math.min(185, Math.round(Number(raw.wordBudget.max))));
    wordBudget = { min, max };
  }
  const sourceShots = Array.isArray(raw.shots) && raw.shots.length ? raw.shots : defaultShotsForItem(item);
  const shots = sourceShots.map(shot => {
    const slot = [0, 1, 2].includes(Number(shot?.slot)) ? Number(shot.slot) : 0;
    const roleMap = ['presenter', 'environment', 'product'];
    const role = ['presenter', 'environment', 'product', 'interior', 'process'].includes(shot?.role)
      ? shot.role : roleMap[slot];
    const weight = Number.isFinite(Number(shot?.weight)) && Number(shot.weight) > 0
      ? Math.min(30, Number(shot.weight)) : 1;
    return {
      slot, role, weight,
      beatLabel: cleanSpecText(shot?.beatLabel, 24) || (role === 'presenter' ? '开场吸睛' : role === 'product' ? '产品特写' : '门店空间'),
      shotType: cleanSpecText(shot?.shotType, 20) || '近景',
      cameraMove: cleanSpecText(shot?.cameraMove, 32) || '平稳推镜',
      visualFocus: cleanSpecText(shot?.visualFocus, 100) || '保留参考图真实外观与光线连贯',
      soundCue: cleanSpecText(shot?.soundCue, 80) || '人声与真实环境声自然融合',
      ...(shot?.withPresenter ? { withPresenter: true } : {}),
    };
  });
  return {
    hookStyle: cleanSpecText(raw.hookStyle, 100) || base.hookStyle,
    lightingPalette: cleanSpecText(raw.lightingPalette, 100) || base.lightingPalette,
    cameraGrammar: cleanSpecText(raw.cameraGrammar, 100) || base.cameraGrammar,
    audioDesign: cleanSpecText(raw.audioDesign, 100) || base.audioDesign,
    assetGuidance,
    wordBudget,
    shots,
  };
}

function buildShotOutline(item) {
  const spec = item.productionSpec;
  const fixed = item.presenterRemix || item.aiRemix;
  if (fixed?.shots?.length) {
    return fixed.shots.map((shot, i) => ({
      role: shot.role,
      start: shot.start,
      end: shot.end,
      beatLabel: spec?.shots?.[i]?.beatLabel || (shot.role === 'presenter' ? '出镜讲解' : shot.role === 'product' ? '招牌特写' : '门店画面'),
      shotType: spec?.shots?.[i]?.shotType || '实拍镜头',
      visualFocus: cleanSpecText(shot.direction || spec?.shots?.[i]?.visualFocus, 60),
    }));
  }
  const duration = item.duration ?? 8;
  const shots = spec?.shots || [];
  const total = shots.reduce((sum, s) => sum + (s.weight || 1), 0) || 1;
  let last = 0;
  let acc = 0;
  return shots.map(shot => {
    const start = last;
    acc += shot.weight || 1;
    last = Math.round(duration * 30 * acc / total) / 30;
    return {
      role: shot.role,
      start,
      end: last,
      beatLabel: shot.beatLabel,
      shotType: shot.shotType,
      visualFocus: cleanSpecText(shot.visualFocus, 60),
    };
  });
}

function describeRemix(remix) {
  const slots = remix.shots.map((shot, i) => ({ id: shot.slot, label: shot.label,
    startFrame: i ? remix.shots[i - 1].endFrame : 0, endFrame: shot.endFrame }));
  const process = slots.find(slot => slot.id === 'process');
  return { duration: remix.frames / remix.fps, aspectRatio: remix.aspectRatio,
    processSeconds: (remix.audioSource === 'process' ? remix.frames : process.endFrame - process.startFrame) / remix.fps,
    ...(remix.audioSource ? { audioSource: remix.audioSource } : {}), fps: remix.fps, slots };
}
function createCatalog(data = {}) {
  const items = new Map(templates.map(item => {
    const template = { ...item, skill: item.skill + '@1' };
    if (item.remix) {
      const { duration, aspectRatio, fps, slots } = describeRemix(item.remix);
      const shots = slots.map(({ id, startFrame, endFrame }, index) => ({
        role: item.presenterRemix && id === 'process' ? 'presenter' : id, start: startFrame / fps, end: endFrame / fps,
        ...(!item.presenterRemix ? { direction: item.remix.shots[index].direction } : {}),
      }));
      if (item.presenterRemix) {
        template.presenterRemix = { duration, aspectRatio, shots };
        template.minimum = shots.map(shot => shot.end - shot.start);
      } else {
        template.aiRemix = { duration, aspectRatio, shots };
      }
      template.duration = duration;
    }
    template.productionSpec = normalizeProductionSpec(item.productionSpec, template);
    return [item.id, template];
  }));
  const skills = new Map([...items.values()].filter(item => !item.remix)
    .map(({ skill, prompt, order, minimum, color, duration, productionSpec }) => [skill, { prompt, order, minimum, color, duration, productionSpec }]));
  const slug = /^[a-z0-9][a-z0-9-]{0,63}$/;
  for (const rawSkill of data.skills || []) {
    const { id, version, prompt, order, duration, minimum, productionSpec } = rawSkill || {};
    const key = `${id}@${version}`;
    const validDuration = duration === undefined || (Number.isInteger(duration) && duration >= 4 && duration <= 30);
    const validMin = minimum === undefined || (Array.isArray(minimum) && minimum.length === 3 && minimum.every(v => Number.isFinite(v) && v > 0 && v <= 30));
    const validShots = !productionSpec?.shots || (Array.isArray(productionSpec.shots) && productionSpec.shots.length >= 2 && productionSpec.shots.length <= 8);
    if (!slug.test(id) || !Number.isSafeInteger(version) || version < 1 || skills.has(key) || typeof prompt !== 'string' ||
      !prompt.trim() || prompt.length > 1800 || !Array.isArray(order) || [...order].sort().join() !== '0,1,2' ||
      !validDuration || !validMin || !validShots) throw new Error('Invalid template skill');
    const resolved = { prompt, order, minimum: minimum || [3, 3, 3], color: '0x171717', ...(duration ? { duration } : {}) };
    skills.set(key, {
      ...resolved,
      productionSpec: normalizeProductionSpec(productionSpec, resolved),
    });
  }
  for (const rawTpl of data.templates || []) {
    const { id, name, category = '', rhythm = '', flow = '', voice = 'natural', skill, duration, aspectRatio, media, cover, preview, previewWebm, productionSpec } = rawTpl || {};
    const validDuration = duration === undefined || (Number.isInteger(duration) && duration >= 4 && duration <= 30);
    const validRatio = aspectRatio === undefined || ['9:16', '16:9'].includes(aspectRatio);
    const validMedia = !media || slug.test(media);
    const validFiles = [cover, preview, previewWebm].every(f => f === undefined || (typeof f === 'string' && safeMediaFile.test(f)));
    const validShots = !productionSpec?.shots || (Array.isArray(productionSpec.shots) && productionSpec.shots.length >= 2 && productionSpec.shots.length <= 8);
    if (!skills.has(skill) || !slug.test(id) || !['natural', 'soft', 'crisp'].includes(voice) ||
      [name, category, rhythm, flow].some(x => typeof x !== 'string' || x.length > 120) || !name.trim() ||
      !validDuration || !validRatio || !validMedia || !validFiles || !validShots) throw new Error('Invalid template skill binding');
    const baseSkill = skills.get(skill);
    const merged = {
      ...baseSkill, id, name, category, rhythm, flow, voice, skill,
      ...(duration ? { duration } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(media ? { media } : {}),
      ...(cover ? { customCover: cover } : {}),
      ...(preview ? { customPreview: preview } : {}),
      ...(previewWebm ? { customPreviewWebm: previewWebm } : {}),
    };
    merged.productionSpec = normalizeProductionSpec({ ...baseSkill.productionSpec, ...productionSpec }, merged);
    items.set(id, merged);
  }
  const tutorials = Object.entries(data.tutorials || {});
  if (tutorials.some(([step, file]) => !/^[1-4]$/.test(step) || !/^[a-z0-9][a-z0-9_-]{0,100}\.(mp4|webm)$/i.test(file))) throw new Error('Invalid tutorial file');
  return {
    findTemplate: id => items.get(id),
    listTutorials: base => Object.fromEntries(tutorials.map(([step, file]) => [step, base + '/template-media/' + file])),
    listTemplates(base, query = '') {
      const normalize = value => value.normalize('NFKC').toLowerCase().trim();
      return [...items.values()].filter(item => normalize(query).split(/\s+/).every(term => normalize([item.name, item.category, item.rhythm, item.flow].join(' ')).includes(term)))
        .map(item => {
          const { id, name, category, rhythm, flow, skill, voice, order, duration, aspectRatio, media, customCover, customPreview, customPreviewWebm,
            remix, presenterRemix, aiRemix, attribution, example, productionSpec } = item;
          return {
            id, name, category, rhythm, flow, skill, voice, order,
            ...(duration ? { duration } : {}),
            ...(aspectRatio ? { aspectRatio } : {}),
            ...(presenterRemix ? { presenterRemix } : {}),
            ...(aiRemix ? { aiRemix } : {}),
            wordBudget: productionSpec.wordBudget,
            assetGuidance: productionSpec.assetGuidance,
            shotOutline: buildShotOutline(item),
            ...(remix ? { fixedRemix: { ...describeRemix(remix), ...(example ? { exampleAttribution: example.attribution, exampleVersion: example.version,
              exampleMedia: Object.fromEntries(Object.entries(example.media).map(([slot, file]) => [slot, `${base}/template-media/${file}`])) } : {}) }, attribution } : {}),
            cover: `${base}/template-media/${customCover || (id + '.jpg')}`,
            preview: `${base}/template-media/${customPreview || ((media || id) + '.mp4')}`,
            previewWebm: `${base}/template-media/${customPreviewWebm || ((media || id) + '.webm')}`,
          };
        });
    },
  };
}
const catalogArg = process.env.ANDROID_TEMPLATE_CATALOG;
const catalogPath = catalogArg ? (isAbsolute(catalogArg) ? catalogArg : resolve(__dirname, '..', catalogArg)) : '';
module.exports = { createCatalog, describeRemix, defaultWordBudget, ...createCatalog(catalogPath ? JSON.parse(readFileSync(catalogPath, 'utf8')) : {}) };

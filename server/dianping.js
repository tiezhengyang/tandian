const { createHash } = require('node:crypto');
const config = require('./config');
const { ownerForOpenId } = require('./auth');

const { DIANPING_APP_KEY, DIANPING_APP_SECRET, DIANPING_SESSION, DIANPING_SHOP_ID, DIANPING_DOUYIN_OPEN_ID } = process.env;
const enabled = config.live && [DIANPING_APP_KEY, DIANPING_APP_SECRET, DIANPING_SESSION, DIANPING_SHOP_ID,
  DIANPING_DOUYIN_OPEN_ID].every(Boolean);
const merchantOwner = enabled ? ownerForOpenId(DIANPING_DOUYIN_OPEN_ID) : null;
const maxBytes = 10 * 1024 * 1024;

function available(owner) {
  return enabled && owner === merchantOwner;
}

async function photo(kind, name) {
  const params = { appkey: DIANPING_APP_KEY, session: DIANPING_SESSION, openshopid: DIANPING_SHOP_ID, timestamp: Date.now() };
  const parts = Object.keys(params).sort().map(key => key + params[key]);
  params.sign = createHash('md5').update(DIANPING_APP_SECRET + parts.join('') + DIANPING_APP_SECRET, 'utf8').digest('hex');
  const result = await fetch('https://poiopen.dianping.com/router/poi/getsinglepoi', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
    signal: AbortSignal.timeout(12000), redirect: 'error',
  });
  if (!result.ok) throw new Error('大众点评接口请求失败。');
  const { data, success } = await result.json();
  if (!success || !data || (data.openshopid && data.openshopid !== DIANPING_SHOP_ID)) throw new Error('大众点评门店授权不可用。');
  const source = kind === 'environment' ? (data.headPicVisible === 0 ? null : data.headPic)
    : Array.isArray(data.dishs) && data.dishs.find(item => item.dishName?.trim() === name)?.picUrl;
  if (!source || typeof source !== 'string') return null;
  const url = new URL(source, 'https://poiopen.dianping.com');
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !/^p\d{1,3}\.(?:dpfile\.com|meituan\.net)$/.test(url.hostname)) {
    throw new Error('大众点评返回了无法导入的图片地址。');
  }
  const image = await fetch(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (!image.ok || !/^image\/(?:jpeg|png)(?:;|$)/i.test(image.headers.get('content-type') || '') ||
      Number(image.headers.get('content-length')) > maxBytes || !image.body) {
    throw new Error('大众点评图片格式不可用或超过 10 MB。');
  }
  const partsOfImage = [];
  let length = 0;
  for await (const chunk of image.body) {
    length += chunk.length;
    if (length > maxBytes) throw new Error('大众点评图片超过 10 MB。');
    partsOfImage.push(chunk);
  }
  return Buffer.concat(partsOfImage);
}

module.exports = { available, photo };

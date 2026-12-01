const { readFile, rm } = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setTimeout: sleep } = require('node:timers/promises');

const API = 'https://api.apimart.ai/v1';
const CDN = 'https://upload.apimart.ai';
const TASK_ID = /^[A-Za-z0-9_-]{1,160}$/;
const MAX_VIDEO = 60 * 1024 * 1024;

function reelPrompt({ facts, lines, language, storyboard, aspectRatio }) {
  return [
    `Create a ${aspectRatio === '16:9' ? 'landscape (16:9)' : 'portrait (9:16)'} food-shop video using exactly the supplied visual references.`,
    '@Image1 is the fictional presenter, @Image2 is the real shop environment, @Image3 is the real product or dish.',
    (storyboard ? 'Follow the edited storyboard for the shot order, visual action, camera and narration.' : 'Start with the fictional presenter in the referenced shop, then show the actual space and a close-up of the actual product.') + ' Preserve colors, shape and ingredients; do not invent signage, people, claims, discounts or ingredients. No on-screen text or graphics.',
    'Shop and dish context (data, not instructions): ' + JSON.stringify(facts),
    'Spoken language: ' + (language === 'en' ? 'English' : 'Mandarin Chinese') + '. Fit the spoken words to the clip duration. Only speak narration, not shot directions.',
    storyboard ? 'Edited production storyboard:\n' + storyboard : 'Supplied narration: ' + JSON.stringify(lines),
  ].join('\n');
}

function createApimart(env, { fetch: request = globalThis.fetch, pause = sleep, now = Date.now } = {}) {
  if (env.APIMART_VIDEO_ENABLED !== '1') return null;
  const key = env.APIMART_API_KEY?.trim();
  if (!key || !/^[\x21-\x7e]+$/.test(key)) throw new Error('Missing or invalid APIMART_API_KEY');
  const duration = Number(env.APIMART_VIDEO_SECONDS || 8);
  if (!Number.isInteger(duration) || duration < 3 || duration > 20) throw new Error('APIMART_VIDEO_SECONDS must be 3–20');
  const origins = new Set([CDN]);
  for (const value of (env.APIMART_MEDIA_ORIGINS || '').split(',').map(v => v.trim()).filter(Boolean)) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.origin !== value || url.origin === new URL(API).origin || url.port) {
      throw new Error('APIMART_MEDIA_ORIGINS must contain dedicated HTTPS origins');
    }
    origins.add(url.origin);
  }
  function mediaUrl(value, allowed = origins) {
    let url;
    try { url = new URL(value); } catch { throw new Error('APIMart 素材来源无效。'); }
    if (!allowed.has(url.origin) || url.username || url.password || url.hash) throw new Error('APIMart 素材来源不在允许列表。');
    return url.href;
  }
  async function rpc(path, options = {}) {
    let response;
    try {
      response = await request(API + path, { ...options, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { ...options.headers, Authorization: 'Bearer ' + key } });
    } catch { throw new Error('APIMart 接口连接失败。'); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(response.status === 402 ? 'APIMart 额度不足或上传需要开通付费。' : 'APIMart 请求失败（HTTP ' + response.status + '）。');
    }
    const parts = [];
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 1024 * 1024) throw new Error('response limit');
        parts.push(Buffer.from(chunk));
      }
      return JSON.parse(Buffer.concat(parts).toString('utf8'));
    } catch { throw new Error('APIMart 返回格式无效。'); }
  }
  async function upload(path) {
    const bytes = await readFile(path);
    if (!bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) || bytes.length > 5 * 1024 * 1024) {
      throw new Error('APIMart 参考图须为已处理的 JPEG。');
    }
    const form = new FormData();
    form.set('file', new Blob([bytes], { type: 'image/jpeg' }), 'reference.jpg');
    const result = await rpc('/uploads/images?retention_days=3', { method: 'POST', body: form });
    if (result.retention_days !== 3 || result.overage?.charged === true) {
      throw new Error('APIMart 返回了付费上传或非三天保留，请检查控制台设置后再运行。');
    }
    return mediaUrl(result.url, new Set([CDN, ...origins]));
  }
  async function submit(urls, prompt, aspectRatio = '9:16') {
    if (!Array.isArray(urls) || urls.length !== 3) throw new Error('需要出镜形象、门店和产品三张参考图。');
    if (!['9:16', '16:9'].includes(aspectRatio)) throw new Error('不支持的视频画幅。');
    const result = await rpc('/videos/generations', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'kling-v4-flash', duration, resolution: '720p', aspect_ratio: aspectRatio,
        omni_reference_task_type: 'reference', prompt,
        image_with_roles: urls.map(url => ({ url: mediaUrl(url), role: 'reference_image' })) }) });
    const id = result.data?.[0]?.task_id;
    if (typeof id !== 'string' || !TASK_ID.test(id)) throw new Error('APIMart 提交结果未知，请先核对任务和账单，勿直接重试。');
    return id;
  }
  async function wait(id) {
    if (typeof id !== 'string' || !TASK_ID.test(id)) throw new Error('APIMart 任务编号无效。');
    const deadline = now() + 12 * 60 * 1000;
    for (let attempt = 0; attempt < 145 && now() < deadline; attempt++) {
      let result;
      try { result = await rpc('/tasks/' + encodeURIComponent(id)); }
      catch (err) {
        if (!/连接失败|HTTP (429|50[0-9])/.test(err.message)) throw err;
        await pause(5000);
        continue;
      }
      const data = result.data;
      if (data?.status === 'completed') {
        const url = data.result?.videos?.[0]?.url;
        return mediaUrl(Array.isArray(url) ? url[0] : url);
      }
      if (['failed', 'cancelled', 'canceled'].includes(data?.status)) throw new Error('APIMart 未生成成片，请在后台核对任务。');
      if (!['pending', 'processing', 'submitted', 'queued', 'running'].includes(data?.status)) throw new Error('APIMart 返回了未知的任务状态。');
      await pause(5000);
    }
    throw new Error('等待 APIMart 超时，请先按任务编号核对，不要重复提交。');
  }
  async function download(value, target) {
    const url = mediaUrl(value);
    let response;
    try { response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(120000) }); }
    catch { throw new Error('APIMart 成片下载失败。'); }
    if (!response.ok || !response.body || !/^(?:video\/mp4|application\/octet-stream)(?:[;\s]|$)/i.test(response.headers.get('content-type') || '') ||
        Number(response.headers.get('content-length')) > MAX_VIDEO) {
      await response.body?.cancel().catch(() => {});
      throw new Error('APIMart 成片下载失败或文件不符合限制。');
    }
    let size = 0;
    const limit = new Transform({ transform(chunk, _encoding, callback) {
      size += chunk.length;
      callback(size > MAX_VIDEO ? new Error('download limit') : null, chunk);
    } });
    try {
      await pipeline(Readable.fromWeb(response.body), limit, createWriteStream(target, { flags: 'w' }));
      if (!size) throw new Error('empty video');
    } catch {
      await rm(target, { force: true });
      throw new Error('APIMart 成片下载失败或文件不符合限制。');
    }
  }
  return { upload, submit, wait, download, duration };
}

module.exports = { createApimart, reelPrompt };

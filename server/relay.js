const { writeFile } = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');
const { apimartMediaOrigins } = require('./apimart');

function httpsUrl(value, label) {
  const url = URL.parse(value || '');
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error(label + ' 必须是 HTTPS 地址。');
  }
  return url;
}

function apiBase(value, label) {
  const url = httpsUrl(value, label);
  if (url.search) throw new Error(label + ' 不可包含查询参数。');
  return url.href.replace(/\/+$/, '');
}

async function readBytes(response, limit) {
  if (!response.body || Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel();
    throw new Error('中转站返回空文件或文件超限。');
  }
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('中转站返回文件超限。');
    parts.push(chunk);
  }
  if (!size) throw new Error('中转站没有返回文件内容。');
  return Buffer.concat(parts, size);
}

function createRelay(env, transport = fetch) {
  const chatModel = env.AI_RELAY_CHAT_MODEL;
  const imageModel = env.AI_RELAY_IMAGE_MODEL;
  const editModel = env.AI_RELAY_IMAGE_EDIT_MODEL;
  const speechModel = env.AI_RELAY_TTS_MODEL;
  const avatarModel = env.AI_RELAY_AVATAR_MODEL;
  const voice = env.AI_RELAY_VOICE;
  const dialectVoices = {
    yue: env.AI_RELAY_VOICE_YUE,
    sichuan: env.AI_RELAY_VOICE_SICHUAN,
    dongbei: env.AI_RELAY_VOICE_DONGBEI,
  };
  const compatible = Boolean(chatModel || imageModel || editModel || speechModel);
  const base = compatible ? apiBase(env.AI_RELAY_BASE_URL, 'AI_RELAY_BASE_URL') : '';
  const dashBase = avatarModel ? apiBase(env.AI_RELAY_DASHSCOPE_BASE_URL, 'AI_RELAY_DASHSCOPE_BASE_URL') : '';
  if ((compatible || avatarModel) && !env.AI_RELAY_API_KEY) throw new Error('请配置 AI_RELAY_API_KEY。');
  if (speechModel && !voice) throw new Error('请配置 AI_RELAY_VOICE。');
  if (editModel && !imageModel) throw new Error('启用中转站参考图编辑需要 AI_RELAY_IMAGE_MODEL。');
  const mediaOrigins = new Set([base, dashBase, ...(env.AI_RELAY_MEDIA_ORIGINS || '').split(',')]
    .map(value => value.trim()).filter(Boolean).map(value => httpsUrl(value, 'AI_RELAY_MEDIA_ORIGINS').origin));

  async function request(url, options = {}, timeout = 30000) {
    const response = await transport(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) });
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Error('AI 中转站返回 HTTP ' + response.status + '。');
      error.status = response.status;
      throw error;
    }
    return response;
  }

  async function json(response, limit = 1024 * 1024) {
    return JSON.parse((await readBytes(response, limit)).toString('utf8'));
  }

  async function post(url, payload, timeout, headers = {}) {
    const multipart = payload instanceof FormData;
    return request(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.AI_RELAY_API_KEY,
        ...(multipart ? {} : { 'Content-Type': 'application/json' }), ...headers,
      },
      body: multipart ? payload : JSON.stringify(payload),
    }, timeout);
  }

  async function media(value, limit) {
    const url = httpsUrl(value, '中转站媒体地址');
    if (!mediaOrigins.has(url.origin)) throw new Error('中转站返回了未配置的媒体域名。');
    return readBytes(await request(url, {}, 90000), limit);
  }

  async function chat(messages) {
    const payload = { model: chatModel, messages };
    if (env.AI_RELAY_JSON_MODE === '1') payload.response_format = { type: 'json_object' };
    const result = await json(await post(base + '/chat/completions', payload, 45000));
    const text = result.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new Error('AI 中转站没有返回文案。');
    return text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  }

  async function image(prompt, reference) {
    const limit = 12 * 1024 * 1024;
    let result;
    if (reference) {
      if (!editModel) throw new Error('中转站尚未配置参考图编辑。');
      const payload = new FormData();
      payload.set('model', editModel);
      payload.set('prompt', prompt);
      payload.set('image', new Blob([Buffer.from(reference, 'base64')], { type: 'image/jpeg' }), 'reference.jpg');
      result = await json(await post(base + '/images/edits', payload, 110000), 17 * 1024 * 1024);
    } else {
      result = await json(await post(base + '/images/generations', { model: imageModel, prompt, n: 1 }, 110000),
        17 * 1024 * 1024);
    }
    const output = result.data?.[0];
    if (typeof output?.b64_json === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(output.b64_json)) {
      const bytes = Buffer.from(output.b64_json, 'base64');
      if (bytes.length && bytes.length <= limit) return bytes;
    }
    if (typeof output?.url === 'string') return media(output.url, limit);
    throw new Error('AI 中转站没有返回图片。');
  }

  async function speech(text, target, profile, accent) {
    const selected = accent === 'standard'
      ? ({ crisp: env.AI_RELAY_VOICE_CRISP, soft: env.AI_RELAY_VOICE_SOFT })[profile.id] || voice
      : dialectVoices[accent];
    if (!selected) throw new Error('AI 中转站未配置所选方言音色。');
    const response = await post(base + '/audio/speech', {
      model: speechModel, input: text, voice: selected, response_format: 'wav',
      speed: (100 + profile.cloudRate) / 100,
    }, 60000);
    const bytes = await readBytes(response, 12 * 1024 * 1024);
    if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('AI 中转站没有返回 WAV 音频。');
    }
    await writeFile(target, bytes);
  }

  async function submitAvatar(imageUrl, audioUrl) {
    const response = await post(dashBase + '/services/aigc/image2video/video-synthesis', {
      model: avatarModel, input: { image_url: imageUrl, audio_url: audioUrl }, parameters: { resolution: '720P' },
    }, 30000, { 'X-DashScope-Async': 'enable' });
    const result = await json(response);
    if (typeof result.output?.task_id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,160}$/.test(result.output.task_id)) {
      throw new Error('数字人中转站没有返回可用的任务编号。');
    }
    return result.output.task_id;
  }

  async function avatarTask(id) {
    if (!dashBase) throw new Error('请恢复数字人中转站配置后重试。');
    const response = await request(dashBase + '/tasks/' + encodeURIComponent(id), {
      headers: { Authorization: 'Bearer ' + env.AI_RELAY_API_KEY },
    });
    const { output } = await json(response);
    return output;
  }

  return {
    chatModel, imageModel, editModel, speechModel, avatarModel, dialectVoices,
    chat, image, speech, submitAvatar, avatarTask, media,
  };
}

function createApimartCreative(env, transport = fetch, pause = delay) {
  if (env.APIMART_CREATIVE_ENABLED !== '1') return null;
  if (!env.APIMART_API_KEY) throw new Error('启用 APIMart 文案及生图需要 APIMART_API_KEY。');
  const origins = apimartMediaOrigins(env);
  async function api(path, payload) {
    const response = await transport('https://api.apimart.ai/v1' + path, {
      method: payload ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(45000),
      headers: { Authorization: 'Bearer ' + env.APIMART_API_KEY, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error('APIMart 返回 HTTP ' + response.status + '。'), { status: response.status });
    }
    const result = JSON.parse((await readBytes(response, 1024 * 1024)).toString('utf8'));
    if (result.code != null && result.code !== 200) throw Object.assign(new Error('APIMart 未接受请求。'), { status: result.code });
    return result;
  }
  async function chat(messages) {
    const result = await api('/chat/completions', {
      model: 'deepseek-v4.1-flash', messages, stream: false, thinking: { type: 'disabled' },
      response_format: { type: 'json_object' }, max_tokens: 1024,
    });
    const content = result.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('DeepSeek 未返回文案。');
    return content.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  }
  async function submitImage(kind, prompt, reference) {
    const reply = await api('/images/generations', {
      model: 'gpt-image-2.6-flare', prompt, n: 1, size: kind === 'avatar' ? '3:4' : '1:1',
      resolution: '1k', quality: 'medium', output_format: 'jpeg',
      ...(reference ? { image_urls: ['data:image/jpeg;base64,' + reference] } : {}),
    });
    const id = reply.data?.[0]?.task_id;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(id)) throw new Error('APIMart 生图任务编号无效。');
    return id;
  }
  async function downloadImage(task) {
    const url = httpsUrl(task.result?.images?.[0]?.url?.[0], 'APIMart 成图地址');
    if (!origins.has(url.origin)) throw new Error('APIMart 成图域名尚未配置。');
    const response = await transport(url.href, { redirect: 'error', signal: AbortSignal.timeout(60000) });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error('APIMart 成图下载失败。'), { status: response.status });
    }
    return readBytes(response, 12 * 1024 * 1024);
  }
  async function waitImage(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(id)) throw new Error('APIMart 生图任务编号无效。');
    const deadline = Date.now() + 12 * 60 * 1000;
    for (let attempt = 0; attempt < 145 && Date.now() < deadline; attempt++) {
      try {
        const task = (await api('/tasks/' + encodeURIComponent(id))).data;
        if (task?.status === 'completed') return await downloadImage(task);
        if (['failed', 'cancelled', 'canceled'].includes(task?.status)) throw new Error('APIMart 生图失败。');
        if (!['submitted', 'pending', 'processing', 'queued', 'running'].includes(task?.status)) throw new Error('APIMart 生图任务状态异常。');
      } catch (error) {
        if (!(error instanceof TypeError || error.name === 'TimeoutError' || error.status === 429 || error.status >= 500)) throw error;
      }
      await pause(5000);
    }
    throw Object.assign(new Error('生图任务正在处理中。'), { code: 'APIMART_IMAGE_PENDING' });
  }
  return { chat, submitImage, waitImage };
}

module.exports = { createRelay, createApimartCreative };

const { randomUUID } = require('node:crypto');
const { writeFile } = require('node:fs/promises');
const { pipeline } = require('node:stream/promises');
const { createWriteStream } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const config = require('./config');
const { live, relay } = config;
const { productPrompt } = require('./creative-text');
const {
  listSkills,
  buildDraftSkillMessages,
  buildProductPromptSkillMessages,
} = require('./skills/registry');

const env = process.env;
const languages = [
  { id: 'zh', name: '普通话' }, { id: 'en', name: '英语' },
  ...(live ? [{ id: 'ja', name: '日语' }, { id: 'ko', name: '韩语' }, { id: 'es', name: '西班牙语' }] : []),
];
const languageNames = { zh: '普通话', en: 'English', ja: '日本語', ko: '한국어', es: 'Español' };
const voices = [
  { id: 'natural', name: '自然讲解', rate: -1, pitch: 0, cloudRate: 0 },
  { id: 'crisp', name: '清亮活泼', rate: 1, pitch: 7, cloudRate: 12, speaker: env.VOLC_SPEAKER_CRISP },
  { id: 'soft', name: '温柔舒缓', rate: -2, pitch: -6, cloudRate: -12, speaker: env.VOLC_SPEAKER_SOFT },
];
const cloudVoice = Boolean(env.VOLC_TTS_KEY && env.VOLC_SPEAKER);
const speechReady = Boolean(relay.speechModel || cloudVoice);
const accents = [
  { id: 'standard', name: '标准发音', available: true },
  ...[['yue', '粤语'], ['sichuan', '四川话'], ['dongbei', '东北话']].map(([id, name]) => ({
    id, name, available: Boolean((relay.speechModel && relay.dialectVoices[id]) || cloudVoice),
  })),
];
function validVoice(voice, accent, language = 'zh') {
  return voices.some(item => item.id === voice) &&
    accents.some(item => item.id === accent && item.available) && (language === 'zh' || accent === 'standard');
}
const dash = 'https://' + env.DASHSCOPE_WORKSPACE_ID + '.cn-beijing.maas.aliyuncs.com/api/v1';
const bearer = key => ({ Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' });
const rejected = '内容未通过审核，请检查图片或脚本后再提交。';
let platformToken;
let tokenRequest;

async function request(url, options, ms = 20000) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(ms) });
  if (!response.ok) throw new Error('上游服务返回 HTTP ' + response.status);
  return response;
}

async function moderate(kind, content) {
  if (!live) {
    if (!env.MODERATION_URL || !env.MODERATION_TOKEN) return;
    const response = await request(env.MODERATION_URL, {
      method: 'POST',
      headers: bearer(env.MODERATION_TOKEN),
      body: JSON.stringify({ kind, ...content }),
    }, 60000);
    if ((await response.json()).decision !== 'allow') throw new Error(rejected);
    return;
  }
  if (kind !== 'video') {
    const app_id = env.DOUYIN_APP_ID;
    const payload = kind === 'text'
      ? { app_id, content: [content.text] }
      : { app_id, image_data: content.imageBase64 };
    let result;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await douyinToken();
      const response = await request('https://open.douyin.com/api/apps/v1/censor/' + kind + '/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'access-token': token },
        body: JSON.stringify(payload),
      });
      result = await response.json();
      if (![28001003, 28001008].includes(result.err_no)) break;
      if (platformToken?.token === token) platformToken = undefined;
    }
    const results = kind === 'text' ? result.data : [{ code: result.err_no, predicts: result.predicts }];
    if (result.err_no !== 0 || !Array.isArray(results) || results.length !== 1 ||
        results.some(item => item.code !== 0 || !Array.isArray(item.predicts) || !item.predicts.length ||
          item.predicts.some(prediction => typeof prediction.hit !== 'boolean'))) {
      throw new Error('抖音内容审核服务没有返回可用结论。');
    }
    if (results.some(item => item.predicts.some(prediction => prediction.hit))) throw new Error(rejected);
    return;
  }
  const response = await request(env.MODERATION_URL, {
    method: 'POST',
    headers: bearer(env.MODERATION_TOKEN),
    body: JSON.stringify({ kind, ...content }),
  }, 60000);
  if ((await response.json()).decision !== 'allow') throw new Error(rejected);
}

async function douyinToken() {
  if (platformToken?.until > Date.now()) return platformToken.token;
  if (!tokenRequest) {
    tokenRequest = (async () => {
      const response = await request('https://open.douyin.com/oauth/client_token/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_key: env.DOUYIN_APP_ID, client_secret: env.DOUYIN_APP_SECRET, grant_type: 'client_credential',
        }),
      });
      const { data } = await response.json();
      if (data?.error_code !== 0 || !data.access_token || !Number.isFinite(data.expires_in)) {
        throw new Error('抖音内容审核凭据不可用。');
      }
      platformToken = { token: data.access_token, until: Date.now() + Math.max(0, data.expires_in - 120) * 1000 };
      return platformToken.token;
    })().finally(() => { tokenRequest = undefined; });
  }
  return tokenRequest;
}

function template({ shop, dish, detail }) {
  return [
    '今天为你介绍' + shop + '的' + dish + '。',
    detail ? detail.replace(/[。！？]+$/, '') + '。' : '画面里是本店的门头和菜品实拍。',
    '想了解菜单和到店信息，可以在门店页面查看。',
  ];
}

function catalogTemplate({ shop, dish, detail, address, intro }) {
  return [
    '今天带你看看' + shop + '的' + dish + '。',
    (intro || (address && '门店位于' + address) || '先来看看门店的环境。').slice(0, 35).replace(/[。！？]+$/, '') + '。',
    detail ? detail.replace(/[。！？]+$/, '') + '。' : '这次介绍的产品是' + dish + '。',
  ];
}

const compiledVisualCues = new WeakMap();
const compiledShotDirections = new WeakMap();
function getVisualCue(lines) {
  return (lines && compiledVisualCues.get(lines)) || '';
}
function getShotDirections(lines) {
  return (lines && compiledShotDirections.get(lines)) || [];
}

const videoModels = [{ id: 'standard', name: '标准 · 竖屏探店', providerModel: 'wan2.2-s2v' }];
const previewCheckout = { standard: 1000, promotion: 100, topic: '#流光智能探店' };

function fallbackTemplateLines(facts, { language, idea, productionTemplate, avatarMode, variant }) {
  const shop = facts.shop || '这家店';
  const dish = facts.dish || '今天的主推产品';
  const v = Math.abs(Number(variant) || 0) % 3;
  if (language === 'en') {
    const enOpen = avatarMode === 'none'
      ? [`Step inside ${shop} for ${dish}.`, `Inside ${shop}: featuring ${dish}.`, `A closer look at ${shop}.`]
      : [`Welcome to ${shop}.`, `Come explore ${shop} with me.`, `Today we're visiting ${shop}.`];
    const enEnv = [
      'Let’s take a look around the shop.',
      facts.address ? `Right at ${facts.address}.` : 'Take in the atmosphere inside.',
      'Here is the space inside.',
    ];
    const enProd = [
      `Today we’re featuring ${dish}.`,
      `Here is a closer look at ${dish}.`,
      `Don't miss ${dish} here.`,
    ];
    return [enOpen[v], enEnv[v], enProd[v]].map(line => line.slice(0, 64));
  }
  const hasShots = Boolean(productionTemplate?.shots);
  const rawDetail = hasShots ? '' : (facts.detail || '').replace(/[。！？]+$/u, '').trim();
  const detailLine = rawDetail && !/字幕|推近|慢放|横屏|竖屏/u.test(rawDetail) ? rawDetail + '。' : '';
  const envFallback = (facts.intro || (facts.address && '门店位于' + facts.address) || '').replace(/[。！？]+$/u, '').trim();
  const cat = String(productionTemplate?.category || '');
  const id = String(productionTemplate?.id || '');
  const noAvatar = avatarMode === 'none';
  if (productionTemplate) {
    const openings = noAvatar ? (
      /hotpot|bbq/.test(id) ? [`烟火气满满的${shop}，今天直接看这道${dish}。`, `进${shop}必点的${dish}，近景细节很有食欲。`, `今天镜头对准${shop}的招牌${dish}。`]
      : cat.includes('氛围') ? [`静静逛一逛${shop}，今天看看这份${dish}。`, `自然光里的${shop}，主角是这份${dish}。`, `来${shop}慢下来看一看${dish}。`]
      : cat.includes('动线') ? [`跟着镜头从门头走进${shop}，看看这份${dish}。`, `从门店入口一路逛进${shop}，焦点在这道${dish}。`, `打卡${shop}全店实景，带你看${dish}。`]
      : [`来${shop}必看这一份${dish}，细节很扎实。`, `今天的主角是${shop}的${dish}，先看整份实拍。`, `走进${shop}，近距离看这道招牌${dish}。`]
    ) : (
      cat.includes('氛围') ? [`跟我慢慢逛${shop}，今天一起看${dish}。`, `带你们来${shop}坐坐，重点看看这份${dish}。`, `在${shop}的惬意时光，主角就是这道${dish}。`]
      : cat.includes('动线') ? [`从门头开始带你们逛一遍${shop}，再看${dish}。`, `跟我进${shop}走一圈，今天带大家看${dish}。`, `带你们打卡${shop}，顺着店内动线看${dish}。`]
      : cat.includes('团购') ? [`来${shop}点这一份${dish}，实拍分量很清楚。`, `帮你们探过${shop}了，今天主角是${dish}。`, `到${shop}聚餐必看这份${dish}，细节一次看全。`]
      : [`今天带大家来${shop}，主角就是这份${dish}。`, `进${shop}直奔主题，一起来看这道${dish}。`, `跟我的镜头逛${shop}，重点看招牌${dish}。`]
    );
    const envs = [
      envFallback ? `${envFallback}。` : (cat.includes('动线') ? '从门头往里走环境明亮顺畅，整体空间很协调。' : '店里光线和桌椅布局都很协调，氛围自然。'),
      envFallback ? `${envFallback}。` : '看看真实的门店空间和灯光氛围，干净整洁好出片。',
      envFallback ? `${envFallback}。` : '进店能感受到店里的整体装修调性，环境耐看。',
    ];
    const prods = [
      detailLine || `把镜头拉近看这份${dish}，摆盘与食材细节都很实在。`,
      detailLine || `实拍面前的${dish}，整体色泽和份量一目了然。`,
      detailLine || `最后定格给到${dish}，店内主推款质感很在线。`,
    ];
    const lines = [openings[v], envs[v], prods[v]];
    if (productionTemplate.id === 'signature-dish' && !facts.intro && !facts.address && v === 0) lines[1] = '最后看一眼店面。';
    if (/快|短|直给|利落/.test(idea)) lines[0] = `${shop}，今天看${dish}。`;
    else if (/朋友|聊天|自然/.test(idea)) lines[0] = `一起看看${shop}，今天拍的是${dish}。`;
    if (/特写|近景|细节/.test(idea) && !facts.detail) lines[2] = `我们把镜头拉近，看看这份${dish}。`;
    return lines.map(line => line.slice(0, 64));
  }
  const lines = 'address' in facts ? catalogTemplate({ ...facts, shop, dish, detail: facts.detail }) : template({ ...facts, shop, dish });
  if (idea) {
    if (/环境|氛围|空间|座位/.test(idea)) lines[0] = `先看看${shop}的门店环境，再来看看${dish}。`;
    else if (/快|短|直接|利落/.test(idea)) lines[0] = `${shop}，今天看${dish}。`;
    else if (/轻松|自然|朋友|聊天/.test(idea)) lines[0] = `今天一起逛逛${shop}，看看${dish}。`;
  }
  return lines.map(line => line.slice(0, 64));
}

async function creativeText(runtime, messages) {
  if (runtime.apimartCreative) return runtime.apimartCreative.chat(messages);
  if (runtime.creativeRelay.chatModel) return runtime.creativeRelay.chat(messages);
  const response = await request(dash.replace(/\/api\/v1$/, '/compatible-mode/v1') + '/chat/completions', {
    method: 'POST', headers: bearer(runtime.dashKey),
    body: JSON.stringify({ model: env.SCRIPT_MODEL || 'qwen-plus', response_format: { type: 'json_object' }, messages }),
  });
  const raw = (await response.json()).choices?.[0]?.message?.content;
  return typeof raw === 'string' ? raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim() : raw;
}

async function draft(facts, { language = 'zh', idea = '', productionTemplate, avatarMode = 'custom', variant = 0 } = {}) {
  const runtime = config.providerRuntime;
  if (!runtime.scriptAI) {
    return fallbackTemplateLines(facts, { language, idea, productionTemplate, avatarMode, variant });
  }
  await moderate('text', { text: [...Object.values(facts), idea].join('\n') });
  const shotCount = productionTemplate?.shots?.length || 3;
  const { messages } = buildDraftSkillMessages({
    facts,
    language,
    languageLabel: languageNames[language],
    idea,
    productionTemplate,
    avatarMode,
    variant,
  });
  const text = await creativeText(runtime, messages);
  let parsed;
  try { parsed = JSON.parse(text); } catch { /* Format is validated below. */ }
  const lines = parsed?.lines;
  if (!Array.isArray(lines) || lines.length !== 3 || lines.some(line => typeof line !== 'string' || !line.trim() || line.length > 64)) {
    throw new Error('脚本服务返回格式异常，请重试。');
  }
  const visualCue = typeof parsed?.visualCue === 'string' && parsed.visualCue.trim()
    ? parsed.visualCue.trim().slice(0, 180)
    : '';
  const shotDirections = Array.isArray(parsed?.shotDirections)
    ? parsed.shotDirections.slice(0, shotCount).map(item => typeof item === 'string' ? item.trim().slice(0, 160) : '').filter(Boolean)
    : [];
  await moderate('text', { text: [lines.join('\n'), visualCue, ...shotDirections].filter(Boolean).join('\n') });
  if (visualCue) compiledVisualCues.set(lines, visualCue);
  if (shotDirections.length) compiledShotDirections.set(lines, shotDirections);
  return lines;
}

async function speech(text, target, language = 'zh', gender, voice, accent = 'standard') {
  if (relay.speechModel && (accent === 'standard' || relay.dialectVoices[accent])) {
    return relay.speech(text, target, voice, accent);
  }
  const dialect = accent !== 'standard' ? accent : '';
  const speaker = dialect ? (env.VOLC_SPEAKER_DIALECT || 'zh_female_vv_uranus_bigtts') :
    voice.speaker || (gender === '男' ? env.VOLC_SPEAKER_MALE : env.VOLC_SPEAKER_FEMALE) || env.VOLC_SPEAKER;
  const response = await request('https://openspeech.bytedance.com/api/v3/tts/unidirectional', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': env.VOLC_TTS_KEY,
      'X-Api-Resource-Id': 'seed-tts-2.0',
      'X-Api-Request-Id': randomUUID(),
    },
    body: JSON.stringify({
      req_params: {
        text, speaker,
        audio_params: { format: 'wav', sample_rate: 24000, speech_rate: voice.cloudRate },
        additions: JSON.stringify({ explicit_language: language === 'es' ? 'es-mx' : language, ...(dialect ? { explicit_dialect: dialect } : {}) }),
      },
    }),
  }, 30000);
  const parts = [];
  for (const line of (await response.text()).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (event.code !== 0 && event.code !== 20000000) throw new Error('配音服务未完成合成。');
    if (event.data) parts.push(Buffer.from(event.data, 'base64'));
  }
  if (!parts.length) throw new Error('配音服务没有返回音频。');
  await writeFile(target, Buffer.concat(parts));
}

async function submitAvatar(imageUrl, audioUrl, videoModel = 'standard') {
  const model = videoModels.find(item => item.id === videoModel);
  if (!model) throw new Error('视频模型不可用。');
  if (relay.avatarModel) return 'relay:' + await relay.submitAvatar(imageUrl, audioUrl);
  const response = await request(dash + '/services/aigc/image2video/video-synthesis', {
    method: 'POST',
    headers: { ...bearer(env.DASHSCOPE_API_KEY), 'X-DashScope-Async': 'enable' },
    body: JSON.stringify({
      model: model.providerModel,
      input: { image_url: imageUrl, audio_url: audioUrl },
      parameters: { resolution: '720P' },
    }),
  });
  const result = await response.json();
  if (!result.output?.task_id) throw new Error('数字人服务没有返回任务编号。');
  return result.output.task_id;
}

async function optimizeProductPrompt(description) {
  const baseline = productPrompt(description);
  const runtime = config.providerRuntime;
  if (!runtime.apimartCreative && runtime.creative === 'deployment') return baseline;
  const { messages } = buildProductPromptSkillMessages(description, baseline);
  const content = await creativeText(runtime, messages);
  let prompt;
  try { prompt = JSON.parse(content)?.prompt; } catch { /* Validate model output below. */ }
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 450) throw new Error('产品提示词服务返回格式异常，请重试。');
  return prompt.trim();
}

async function image(kind, prompt, reference, onTaskAccepted) {
  const { apimartCreative, creativeRelay, dashKey } = config.providerRuntime;
  await moderate('text', { text: prompt });
  const portrait = kind === 'avatar';
  const description = portrait
    ? `请按用户描述生成单个虚构出镜形象，主体清晰、面部无遮挡、适合短视频出镜（不得模仿真人或公众人物）：${prompt}`
    : (reference
      ? `保持参考图商品主体与外观，按用户描述生成画面（不添加无关文字）：${prompt}`
      : `${prompt}（画面质感自然，不添加水印或乱码文字）`);
  if (apimartCreative) {
    const taskId = await apimartCreative.submitImage(kind, description, reference);
    onTaskAccepted(taskId);
    return apimartCreative.waitImage(taskId);
  }
  if (creativeRelay.imageModel && (!reference || creativeRelay.editModel)) return creativeRelay.image(description, reference);
  if (!dashKey) throw new Error('所选供应商尚未开通所需生图能力。');
  const content = [{ text: description }];
  if (reference) content.unshift({ image: 'data:image/jpeg;base64,' + reference });
  const response = await request(dash + '/services/aigc/multimodal-generation/generation', {
    method: 'POST',
    headers: bearer(dashKey),
    body: JSON.stringify({
      model: reference ? 'wan2.6-image' : 'wan2.6-t2i',
      input: { messages: [{ role: 'user', content }] },
      parameters: {
        n: 1, size: portrait ? '1104*1472' : '1280*1280', watermark: true,
        ...(reference ? { enable_interleave: false } : { prompt_extend: false }),
      },
    }),
  }, 100000);
  const result = await response.json();
  const output = result.output?.choices?.[0]?.message?.content?.find(item => item.type === 'image');
  if (!output?.image) throw new Error('图片生成未完成，请修改描述后重试。');
  const url = new URL(output.image);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.aliyuncs.com')) throw new Error('图片服务返回了无效地址。');
  const downloaded = await request(url, { redirect: 'error' }, 30000);
  return Buffer.from(await downloaded.arrayBuffer());
}

async function waitAvatar(id, target) {
  const relayed = id.startsWith('relay:');
  if (relayed && !relay.avatarModel) throw new Error('请恢复数字人中转站配置后重试。');
  const deadline = Date.now() + 20 * 60 * 1000;
  while (Date.now() < deadline) {
    let output;
    try {
      if (relayed) output = await relay.avatarTask(id.slice('relay:'.length));
      else {
        const response = await request(dash + '/tasks/' + encodeURIComponent(id), { headers: bearer(env.DASHSCOPE_API_KEY) });
        ({ output } = await response.json());
      }
    } catch (error) {
      if (relayed && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) throw error;
      await delay(15000);
      continue;
    }
    if (relayed && typeof output?.task_status !== 'string') throw new Error('数字人中转站没有返回任务状态。');
    if (output?.task_status === 'SUCCEEDED') {
      if (relayed) return writeFile(target, await relay.media(output.results?.video_url, 32 * 1024 * 1024));
      const url = new URL(output.results.video_url);
      if (url.protocol !== 'https:') throw new Error('数字人返回的视频地址无效。');
      const video = await request(url, { redirect: 'error' }, 90000);
      const len = Number(video.headers.get('content-length') || 0);
      if (Number.isFinite(len) && len > 64 * 1024 * 1024) throw new Error('数字人视频体积超出限制。');
      let received = 0;
      const body = video.body;
      if (!body) throw new Error('数字人视频响应为空。');
      const out = createWriteStream(target);
      try {
        for await (const chunk of body) {
          received += chunk.length;
          if (received > 64 * 1024 * 1024) throw new Error('数字人视频体积超出限制。');
          out.write(chunk);
        }
        await new Promise((res, rej) => { out.end(res); out.on('error', rej); });
      } catch (err) {
        out.destroy();
        throw err;
      }
      return;
    }
    if (['FAILED', 'CANCELED', 'UNKNOWN'].includes(output?.task_status)) throw new Error('数字人任务未完成，请检查口播和形象设置。');
    await delay(15000);
  }
  throw new Error('数字人任务等待超时。');
}

module.exports = { draft, fallbackTemplateLines, getVisualCue, getShotDirections, listSkills, moderate, speech, submitAvatar, waitAvatar, image, optimizeProductPrompt, languages,
  get scriptAI() { return config.providerRuntime.scriptAI; }, get imageAI() { return config.providerRuntime.imageAI; },
  get imageEditAI() { return config.providerRuntime.imageEditAI; },
  videoModels, previewCheckout, voices, accents, validVoice, speechReady };

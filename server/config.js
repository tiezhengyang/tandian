const { resolve } = require('node:path');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { channel } = require('node:diagnostics_channel');
const { createRelay, createApimartCreative } = require('./relay');
const { createApimart } = require('./apimart');
const { createApimartFetch } = require('./apimart-telemetry');

const env = process.env;
const mode = env.APP_MODE || 'preview';
if (!['preview', 'live', 'android'].includes(mode)) throw new Error('APP_MODE must be preview, live or android');
const live = mode === 'live';
const android = mode === 'android';
const upstreamFailures = channel('tandian.apimart.transportFailure');
const apimartFetch = createApimartFetch(globalThis.fetch, () => upstreamFailures.publish());
const relay = createRelay(live ? {} : env);
const dashscope = Boolean(env.DASHSCOPE_API_KEY && env.DASHSCOPE_WORKSPACE_ID);
function buildProviderRuntime({ video = 'deployment', creative = 'deployment' } = {}, keys = {}) {
  const chosen = { ...env };
  if (keys.apimart) chosen.APIMART_API_KEY = keys.apimart;
  if (keys.relay) chosen.AI_RELAY_API_KEY = keys.relay;
  if (keys.dashscope) chosen.DASHSCOPE_API_KEY = keys.dashscope;
  const useVideo = android && (video === 'apimart' || chosen.APIMART_VIDEO_ENABLED === '1');
  const useCreative = android && (creative === 'apimart' ||
    (creative === 'deployment' && chosen.APIMART_CREATIVE_ENABLED === '1'));
  const apimart = useVideo ? createApimart({ ...chosen, APIMART_VIDEO_ENABLED: '1' }, { fetch: apimartFetch }) : null;
  const apimartCreative = useCreative ? createApimartCreative({ ...chosen, APIMART_CREATIVE_ENABLED: '1' }, apimartFetch) : null;
  const useRelay = !live && (creative === 'relay' || creative === 'deployment');
  const creativeRelay = useRelay ? (keys.relay ? createRelay(chosen) : relay) : {};
  const useDash = (creative === 'deployment' || creative === 'dashscope') &&
    Boolean(chosen.DASHSCOPE_API_KEY && chosen.DASHSCOPE_WORKSPACE_ID);
  if (video === 'apimart' && !apimart) throw new Error('当前模式不支持 APIMart 视频。');
  if (creative === 'apimart' && !apimartCreative) throw new Error('当前模式不支持 APIMart 文案与生图。');
  if (creative === 'relay' && (!creativeRelay.chatModel || !creativeRelay.imageModel)) {
    throw new Error('请先配置受信任的中转服务地址及文案、生图模型。');
  }
  if (creative === 'dashscope' && (!useDash || !/^[a-zA-Z0-9-]+$/.test(chosen.DASHSCOPE_WORKSPACE_ID))) {
    throw new Error('请先配置百炼工作空间与 API Key。');
  }
  return {
    creative, apimart, apimartCreative, creativeRelay, dashKey: useDash ? chosen.DASHSCOPE_API_KEY : null,
    scriptAI: Boolean(apimartCreative || creativeRelay.chatModel || useDash),
    imageAI: Boolean(apimartCreative || creativeRelay.imageModel || useDash),
    imageEditAI: Boolean(apimartCreative || creativeRelay.editModel || useDash),
  };
}
const defaultRuntime = buildProviderRuntime();
let currentProviders = () => ({ version: 0, runtime: defaultRuntime });
const dataDir = resolve(env.DATA_DIR || '.runtime');
const port = Number(env.PORT || 8787);
const bind = env.BIND || '127.0.0.1';
const userLimit = Number(env.LIVE_USER_RENDER_LIMIT || 3);
const studioLimit = Number(env.LIVE_STUDIO_RENDER_LIMIT || 20);
const videoJobConcurrency = Number(env.VIDEO_JOB_CONCURRENCY ?? 2);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
if (![userLimit, studioLimit].every(value => Number.isSafeInteger(value) && value > 0)) {
  throw new Error('Live render limits must be positive integers');
}
if (!Number.isInteger(videoJobConcurrency) || videoJobConcurrency < 1 || videoJobConcurrency > 4) {
  throw new Error('VIDEO_JOB_CONCURRENCY must be an integer from 1 to 4');
}
if (mode === 'preview' && bind !== '127.0.0.1') throw new Error('Preview only binds to 127.0.0.1');

const liveKeys = [
  'PUBLIC_BASE_URL', 'DOUYIN_APP_ID', 'DOUYIN_APP_SECRET', 'SESSION_SECRET',
  'DASHSCOPE_API_KEY', 'DASHSCOPE_WORKSPACE_ID', 'VOLC_TTS_KEY', 'VOLC_SPEAKER',
  'CONTENT_PRODUCER_ID', 'MODERATION_URL', 'MODERATION_TOKEN',
];
if (live) {
  const missing = liveKeys.filter(key => !env[key]);
  if (missing.length) throw new Error('Missing live settings: ' + missing.join(', '));
  if (!/^https:\/\/[^/]+$/.test(env.PUBLIC_BASE_URL) ||
      new URL(env.MODERATION_URL).protocol !== 'https:' ||
      env.SESSION_SECRET.length < 32 ||
      !/^[a-zA-Z0-9-]+$/.test(env.DASHSCOPE_WORKSPACE_ID) ||
      !/^[\x21-\x7e]{1,100}$/.test(env.CONTENT_PRODUCER_ID) ||
      (env.AVATAR_IMAGE_PATH && !existsSync(resolve(env.AVATAR_IMAGE_PATH)))) {
    throw new Error('Invalid live URLs, secret, workspace ID, producer ID or avatar path');
  }
}
if (android) {
  const origin = new URL(env.PUBLIC_BASE_URL || 'http://localhost');
  if (origin.protocol !== 'https:' || origin.origin !== env.PUBLIC_BASE_URL ||
      (env.SESSION_SECRET || '').length < 32 || (env.ANDROID_ACCESS_CODE || '').length < 16) {
    throw new Error('Android requires a canonical HTTPS PUBLIC_BASE_URL, SESSION_SECRET and ANDROID_ACCESS_CODE');
  }
}
mkdirSync(dataDir, { recursive: true });
const secretPath = resolve(dataDir, 'session.key');
if (mode === 'preview' && !existsSync(secretPath)) {
  writeFileSync(secretPath, randomBytes(32).toString('hex'), { mode: 0o600 });
}

module.exports = {
  mode, live, android, relay, dashscope, dataDir, bind, port, userLimit, studioLimit, videoJobConcurrency,
  sandboxCommerce: mode === 'preview' || env.ALLOW_SANDBOX_COMMERCE === '1',
  devSms: mode === 'preview' || env.ALLOW_DEV_SMS === '1',
  localSimulatorOrigin: null,
  buildProviderRuntime, defaultRuntime,
  useProviderSettings(read) { currentProviders = read; },
  get providerRuntime() { return currentProviders().runtime; },
  get providerVersion() { return currentProviders().version; },
  get apimart() { return currentProviders().runtime.apimart; },
  get apimartCreative() { return currentProviders().runtime.apimartCreative; },
  get androidStandardRender() { return Boolean(this.apimart || process.platform === 'win32' || relay.speechModel || (env.VOLC_TTS_KEY && env.VOLC_SPEAKER)); },
  androidAvatar: android && Boolean(relay.avatarModel || dashscope),
  androidCloudVoice: android && Boolean(env.VOLC_TTS_KEY && env.VOLC_SPEAKER),
  base: env.PUBLIC_BASE_URL || 'http://127.0.0.1:' + port,
  secret: live || android ? env.SESSION_SECRET : readFileSync(secretPath, 'utf8'),
  ffmpeg: env.FFMPEG || 'ffmpeg',
  ffprobe: env.FFPROBE || 'ffprobe',
  producer: env.CONTENT_PRODUCER_ID || 'shop-reel-local-preview',
};

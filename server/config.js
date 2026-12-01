const { resolve } = require('node:path');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { createRelay } = require('./relay');
const { createApimart } = require('./apimart');

const env = process.env;
const mode = env.APP_MODE || 'preview';
if (!['preview', 'live', 'android'].includes(mode)) throw new Error('APP_MODE must be preview, live or android');
const live = mode === 'live';
const android = mode === 'android';
const apimart = android ? createApimart(env) : null;
const relay = createRelay(live ? {} : env);
const dashscope = Boolean(env.DASHSCOPE_API_KEY && env.DASHSCOPE_WORKSPACE_ID);
const dataDir = resolve(env.DATA_DIR || '.runtime');
const port = Number(env.PORT || 8787);
const bind = env.BIND || '127.0.0.1';
const userLimit = Number(env.LIVE_USER_RENDER_LIMIT || 3);
const studioLimit = Number(env.LIVE_STUDIO_RENDER_LIMIT || 20);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
if (![userLimit, studioLimit].every(value => Number.isSafeInteger(value) && value > 0)) {
  throw new Error('Live render limits must be positive integers');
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
  if (process.platform !== 'win32' && !apimart && !(relay.speechModel || (env.VOLC_TTS_KEY && env.VOLC_SPEAKER))) {
    throw new Error('Android cloud rendering requires relay TTS or VOLC_TTS_KEY and VOLC_SPEAKER');
  }
}
mkdirSync(dataDir, { recursive: true });
const secretPath = resolve(dataDir, 'session.key');
if (mode === 'preview' && !existsSync(secretPath)) {
  writeFileSync(secretPath, randomBytes(32).toString('hex'), { mode: 0o600 });
}

module.exports = {
  mode, live, android, apimart, relay, dashscope, dataDir, bind, port, userLimit, studioLimit,
  androidAvatar: android && Boolean(relay.avatarModel || dashscope),
  androidCloudVoice: android && Boolean(env.VOLC_TTS_KEY && env.VOLC_SPEAKER),
  base: env.PUBLIC_BASE_URL || 'http://127.0.0.1:' + port,
  secret: live || android ? env.SESSION_SECRET : readFileSync(secretPath, 'utf8'),
  ffmpeg: env.FFMPEG || 'ffmpeg',
  ffprobe: env.FFPROBE || 'ffprobe',
  producer: env.CONTENT_PRODUCER_ID || 'shop-reel-local-preview',
};

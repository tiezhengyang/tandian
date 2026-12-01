const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdir, readFile, writeFile, rename, copyFile, stat, rm } = require('node:fs/promises');
const { join } = require('node:path');
const config = require('./config');
const { db, setState } = require('./db');
const { assetUrl } = require('./auth');
const providers = require('./providers');
const { findTemplate } = require('./templates');
const { reelPrompt } = require('./apimart');

const exec = promisify(execFile);
const ff = (args, cwd) => exec(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], {
  cwd, windowsHide: true, timeout: 180000,
});
const jobsDir = join(config.dataDir, 'jobs');
const uploadsDir = join(config.dataDir, 'uploads');
const assetsPath = id => join(uploadsDir, id + '.jpg');
const jobPath = id => join(jobsDir, id);
function frameSize(ratio) { return ratio === '16:9' ? [1280, 720] : [720, 1280]; }
function videoFilter(ratio, color = '0x151515') {
  const size = frameSize(ratio).join(':');
  return `scale=${size}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${size}:(ow-iw)/2:(oh-ih)/2:color=${color},setsar=1`;
}
const videoCodec = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-threads', '2'];
const font = process.platform === 'win32' ? 'Microsoft YaHei' : 'Noto Sans CJK SC';

async function normalizeImage(source, target, inputOptions = []) {
  await ff([...inputOptions, '-i', source, '-frames:v', '1', '-map_metadata', '-1', '-vf', "scale=w='min(1600,iw)':h=-2", target], uploadsDir);
}

async function voice(line, index, cwd, language, gender, profile, accent) {
  const wav = 'voice-' + index + '.wav';
  if (!line) {
    await ff(['-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '0.45', wav], cwd);
    return { wav, duration: 0.45 };
  }
  if (config.live || config.androidCloudVoice || config.relay.speechModel || (accent && accent !== 'standard')) {
    await providers.speech(line, join(cwd, wav), language, gender, profile, accent);
  }
  else {
    const txt = join(cwd, 'voice-' + index + '.txt');
    await writeFile(txt, line, 'utf8');
    const script = await readFile(join(__dirname, 'local-voice.ps1'), 'utf8');
    await exec('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      '& { ' + script + ' } -InputPath $env:SHOP_REEL_VOICE_TEXT -OutputPath $env:SHOP_REEL_VOICE_OUTPUT',
    ], {
      windowsHide: true, timeout: 20000,
      env: {
        ...process.env, SHOP_REEL_VOICE_TEXT: txt, SHOP_REEL_VOICE_OUTPUT: join(cwd, wav),
        SHOP_REEL_VOICE_CULTURE: language === 'en' ? 'en-US' : 'zh-CN',
        SHOP_REEL_VOICE_RATE: String(profile.rate), SHOP_REEL_VOICE_PITCH: String(profile.pitch),
      },
    });
  }
  const result = await exec(config.ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nk=1:nw=1', wav,
  ], { cwd, windowsHide: true, timeout: 15000 });
  const duration = Number(result.stdout.trim());
  if (!Number.isFinite(duration) || duration <= 0 || duration >= 19.5) {
    throw new Error('单段口播太长或音频不可用，请缩短脚本后重试。');
  }
  return { wav, duration };
}

const assHeader = `[Script Info]
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
ScaledBorderAndShadow: yes
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Subtitle,${font},43,&H00FFFFFF,&H000000FF,&H00171717,&H70171717,-1,0,0,0,100,100,0,0,1,3,1,2,65,90,150,1
Style: Mark,${font},54,&H00FFFFFF,&H000000FF,&H00171717,&H70171717,-1,0,0,0,100,100,0,0,1,4,1,7,52,52,92,1
Style: Topic,${font},36,&H00FFFFFF,&H000000FF,&H55171717,&H55171717,-1,0,0,0,100,100,0,0,3,7,0,7,52,52,175,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

function stamp(seconds) {
  const cs = Math.round(seconds * 100);
  const pad = number => String(number).padStart(2, '0');
  return Math.floor(cs / 360000) + ':' + pad(Math.floor(cs / 6000) % 60) +
    ':' + pad(Math.floor(cs / 100) % 60) + '.' + pad(cs % 100);
}

function caption(text) {
  const plain = text.replace(/[{}\\\r\n]/g, ' ');
  if (!/[\u3000-\u9fff\uac00-\ud7af]/u.test(plain)) return (plain.match(/.{1,27}(?=\s|$)|\S{1,27}/gu) || []).map(line => line.trim()).join('\\N');
  return (plain.match(/.{1,14}/gu) || []).join('\\N');
}

function captionsHeader(ratio) {
  return ratio === '16:9' ? assHeader.replace('PlayResX: 720', 'PlayResX: 1280').replace('PlayResY: 1280', 'PlayResY: 720') : assHeader;
}

async function segment(sources, isVideo, track, index, cwd, template, aspectRatio) {
  const minimum = template ? template.minimum[index] : index === 0 ? 3 : 2.4;
  const filter = videoFilter(aspectRatio, template?.color);
  const frameCount = Math.ceil(Math.max(track.duration + 0.45, minimum) * 30);
  const duration = frameCount / 30;
  const output = 'clip-' + index + '.mp4';
  const sourceArgs = sources.flatMap(source =>
    isVideo ? ['-i', source] : ['-loop', '1', '-framerate', '30', '-i', source]);
  const filters = sources.map((_, position) => {
    const frames = Math.floor(frameCount * (position + 1) / sources.length) -
      Math.floor(frameCount * position / sources.length);
    return '[' + position + ':v]' + filter + ',fps=30,' +
      (isVideo ? 'tpad=stop_mode=clone:stop_duration=3,' : '') +
      'trim=end_frame=' + frames + ',setpts=PTS-STARTPTS[v' + position + ']';
  });
  const video = sources.length === 1 ? '[v0]' : '[out]';
  if (sources.length > 1) {
    filters.push(sources.map((_, position) => '[v' + position + ']').join('') +
      'concat=n=' + sources.length + ':v=1:a=0[out]');
  }
  await ff([
    ...sourceArgs, '-i', track.wav, '-filter_complex_threads', '1', '-filter_complex', filters.join(';'),
    '-map', video, '-map', sources.length + ':a:0', '-map_metadata', '-1', '-t', duration.toFixed(3),
    '-af', 'apad', '-ar', '48000', '-ac', '1', '-c:a', 'aac', ...videoCodec, output,
  ], cwd);
  return { output, duration };
}

async function render(job) {
  const data = JSON.parse(job.input);
  const template = findTemplate(data.templateId);
  const profile = providers.voices.find(item => item.id === data.voice) || providers.voices[0];
  const cwd = jobPath(job.id);
  await mkdir(cwd, { recursive: true });
  if (data.provider === 'apimart') return renderApimart(job, data, cwd);
  setState(job.id, 'VOICE');
  const tracks = [];
  for (const [index, line] of data.lines.entries()) {
    tracks.push(await voice(line, index, cwd, data.language, data.avatar?.gender, profile, data.accent));
  }

  let portrait;
  if (data.avatar?.asset) portrait = assetsPath(data.avatar.asset);
  if (data.avatar?.preset) portrait = require('./catalog').presetPath(data.avatar.preset);
  const configured = process.env.AVATAR_IMAGE_PATH || require('./catalog').presetPath('host-lin');
  let avatar;
  if ((config.live || config.androidAvatar || job.provider_id) && data.lines[0]) {
    setState(job.id, 'AVATAR');
    avatar = join(cwd, 'avatar.mp4');
    if (!job.provider_id) {
      await copyFile(portrait || configured, join(cwd, 'portrait.jpg'));
      // Mark the ambiguous interval before submitting, so a crash cannot automatically buy a second render.
      db.prepare("UPDATE jobs SET provider_id='submitting' WHERE id=?").run(job.id);
      job.provider_id = await providers.submitAvatar(
        assetUrl(job.id, 'portrait.jpg', 'provider'), assetUrl(job.id, tracks[0].wav, 'provider'), data.videoModel,
      );
      db.prepare('UPDATE jobs SET provider_id=? WHERE id=?').run(job.provider_id, job.id);
    }
    await providers.waitAvatar(job.provider_id, avatar);
  }

  setState(job.id, 'RENDER');
  let sources;
  if (data.environment) {
    sources = [[avatar || portrait], data.environment.map(assetsPath), data.productPhotos.map(assetsPath)];
  } else {
    const photos = data.photos.map(assetsPath);
    const opening = avatar || photos.shift();
    const middle = Math.ceil(photos.length / 2);
    sources = [[opening], photos.slice(0, middle), photos.slice(middle)];
  }
  let start = 0;
  const clips = [];
  const subtitles = ['Dialogue: 1,0:00:00.00,0:00:03.00,Mark,,0,0,0,,AI 生成'];
  if (data.topic) subtitles.push('Dialogue: 1,0:00:00.00,0:00:03.00,Topic,,0,0,0,,' + caption(data.topic));
  if (data.avatar && !avatar && data.lines[0]) {
    subtitles.push('Dialogue: 1,0:00:03.00,' + stamp(Math.max(3.1, tracks[0].duration + 0.45)) +
      ',Mark,,0,0,0,,AI 形象预览');
  }
  for (const index of template?.order || [0, 1, 2]) {
    const clip = await segment(sources[index], Boolean(avatar && index === 0), tracks[index], index, cwd, template, data.aspectRatio);
    if (data.lines[index]) subtitles.push('Dialogue: 0,' + stamp(start) + ',' + stamp(start + clip.duration) +
      ',Subtitle,,0,0,0,,' + caption(data.lines[index]));
    if (index === 2 && data.generatedProduct) {
      subtitles.push('Dialogue: 1,' + stamp(start) + ',' + stamp(start + clip.duration) +
        ',Mark,,0,0,0,,AI 商品示意');
    }
    start += clip.duration;
    clips.push("file '" + clip.output + "'");
  }
  await writeFile(join(cwd, 'clips.txt'), clips.join('\n'));
  await writeFile(join(cwd, 'captions.ass'), captionsHeader(data.aspectRatio) + subtitles.join('\n') + '\n');
  await ff([
    '-f', 'concat', '-safe', '1', '-i', 'clips.txt', '-vf', 'ass=captions.ass',
    ...videoCodec, '-c:a', 'aac', '-movflags', '+faststart+use_metadata_tags',
    '-metadata', 'AIGC=' + generatedMetadata(job.id), 'output.partial.mp4',
  ], cwd);
  await finishOutput(job, data, cwd);
}

function generatedMetadata(id) {
  return JSON.stringify({ AIGC: {
    Label: '1', ContentProducer: config.producer, ProduceID: id, ReservedCode1: '',
    ContentPropagator: config.producer, PropagateID: id, ReservedCode2: '',
  } });
}

async function renderApimart(job, data, cwd) {
  const api = config.apimart;
  if (!api) throw new Error('APIMart 出片服务未启用。');
  const catalog = require('./catalog');
  const portrait = data.avatar?.preset && catalog.presetPath(data.avatar.preset);
  if (!portrait || !data.environment?.[0] || !data.productPhotos?.[0]) throw new Error('请使用内置 AI 人物，至少选一张环境图和产品图。');
  if (data.environment.length > 1 || data.productPhotos.length > 1) throw new Error('APIMart 出片每次只使用一张门店图和一张产品图，请移除多余素材。');
  if (!data.cloudMediaConsent) throw new Error('请先确认允许把本次选中的素材提交给 APIMart。');
  if (data.paidDuration && api.duration !== data.paidDuration) throw new Error('配置时长已变化，本次不扣费。');
  const providerPrefix = 'apimart:';
  if (job.provider_id && !job.provider_id.startsWith(providerPrefix)) throw new Error('出片任务供应商不匹配，请后台核对。');
  setState(job.id, 'AVATAR');
  if (!job.provider_id) {
    const urls = [];
    for (const source of [portrait, assetsPath(data.environment[0]), assetsPath(data.productPhotos[0])]) {
      // Keep reference dimensions in the model's supported range without cropping off the subject.
      await ff(['-i', source, '-frames:v', '1', '-map_metadata', '-1', '-vf',
        'scale=768:768:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=768:768:(ow-iw)/2:(oh-ih)/2:color=0x202020',
        '-q:v', '3', 'apimart-reference.jpg'], cwd);
      urls.push(await api.upload(join(cwd, 'apimart-reference.jpg')));
      await rm(join(cwd, 'apimart-reference.jpg'), { force: true });
    }
    // Hold the ambiguous paid POST: do not buy another video after a crash or network timeout.
    db.prepare("UPDATE jobs SET provider_id='submitting' WHERE id=?").run(job.id);
    const id = await api.submit(urls, reelPrompt(data), data.aspectRatio);
    job.provider_id = providerPrefix + id;
    db.prepare('UPDATE jobs SET provider_id=? WHERE id=?').run(job.provider_id, job.id);
  }
  const input = join(cwd, 'apimart-source.mp4');
  try {
    await api.download(await api.wait(job.provider_id.slice(providerPrefix.length)), input);
    setState(job.id, 'RENDER');
    await writeFile(join(cwd, 'apimart-label.ass'), captionsHeader(data.aspectRatio) +
      'Dialogue: 1,0:00:00.00,0:00:03.00,Mark,,0,0,0,,AI 生成\n');
    await ff(['-protocol_whitelist', 'file', '-f', 'mov', '-i', 'apimart-source.mp4',
      '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
      '-vf', videoFilter(data.aspectRatio) + ',fps=30,ass=apimart-label.ass', '-t', String(api.duration + 1),
      ...videoCodec, '-c:a', 'aac', '-movflags', '+faststart+use_metadata_tags',
      '-metadata', 'AIGC=' + generatedMetadata(job.id), 'output.partial.mp4'], cwd);
    await finishOutput(job, data, cwd);
  } finally {
    await rm(input, { force: true });
  }
}

async function finishOutput(job, data, cwd) {
  if (data.paidDuration) {
    const { stdout } = await exec(config.ffprobe, ['-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=duration', '-of', 'default=nk=1:nw=1', 'output.partial.mp4'], { cwd, windowsHide: true, timeout: 10000 });
    const seconds = Number(stdout.trim());
    if (!Number.isFinite(seconds) || Math.abs(seconds - data.paidDuration) > 0.25) throw new Error('成片时长不符，本次不扣费。');
  }
  if ((await stat(join(cwd, 'output.partial.mp4'))).size > 30 * 1024 * 1024) {
    throw new Error('成片超过下载大小限制，请缩短脚本后重试。');
  }
  await rename(join(cwd, 'output.partial.mp4'), join(cwd, 'output.mp4'));
  const small = frameSize(data.aspectRatio).map(value => value / 2).join(':');
  await ff(['-i', 'output.mp4', '-frames:v', '1', '-vf', 'scale=' + small, 'poster.jpg'], cwd);
  if (config.mode === 'preview') {
    await ff([
      '-i', 'output.mp4', '-map_metadata', '-1', '-c:v', 'libvpx-vp9', '-crf', '34',
      '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '6', '-threads', '2',
      '-c:a', 'libopus', 'preview.webm',
    ], cwd);
  }
  setState(job.id, 'REVIEW');
  await providers.moderate('video', { url: assetUrl(job.id, 'output.mp4', 'review'), text: data.lines.join('\n') });
  setState(job.id, 'READY');
}

function resume() {
  // Only jobs with a confirmed provider ID can be polled safely after a restart.
  db.exec(`
    UPDATE jobs SET state='FAILED', error='云端提交结果未知，请先核对供应商任务和账单。'
      WHERE state NOT IN ('READY','FAILED','QUEUED') AND provider_id='submitting';
    UPDATE jobs SET state='QUEUED' WHERE state NOT IN ('READY','FAILED','QUEUED');
  `);
}

let busy = false;
async function drain() {
  if (busy) return;
  busy = true;
  try {
    for (;;) {
      const job = db.prepare("SELECT * FROM jobs WHERE state='QUEUED' ORDER BY created LIMIT 1").get();
      if (!job) break;
      try {
        await render(job);
      } catch (error) {
        const message = error.code || error.killed || error.message.length > 160
          ? '合成或服务请求失败，请检查素材和服务配置后重试。' : error.message;
        console.error('Render failed', job.id, error.code || error.name);
        setState(job.id, 'FAILED', message);
      }
    }
  } finally {
    busy = false;
  }
}

module.exports = { normalizeImage, assetsPath, uploadsDir, jobPath, resume, drain };

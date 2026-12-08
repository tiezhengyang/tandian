const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdir, readFile, writeFile, rename, copyFile, stat, lstat, rm } = require('node:fs/promises');
const { join } = require('node:path');
const config = require('./config');
const { db, setState, transaction } = require('./db');
const { assetUrl } = require('./auth');
const providers = require('./providers');
const { findTemplate } = require('./templates');
const { reelPrompt } = require('./apimart');
const { photoMotionFilter } = require('./template-photo-motion');
const { inspectTemplateClip } = require('./template-process');
const { cleanupJobScratch } = require('./cleanup');

const exec = promisify(execFile);
let ffmpegAvailable = Promise.resolve();
function ff(args, cwd, logLevel = 'error') {
  const result = ffmpegAvailable.then(() => exec(config.ffmpeg,
    ['-hide_banner', '-loglevel', logLevel, '-nostdin', '-y', ...args], { cwd, windowsHide: true, timeout: 180000 }));
  // A failed command still releases the slot and rejects for the caller waiting on this result.
  ffmpegAvailable = result.then(() => undefined, () => undefined);
  return result;
}
// Keep fast foreground image normalization independent from 180s video renders.
let imageWorkers = 0;
const imageQueue = [];
function ffImage(args, cwd) {
  return new Promise((resolve, reject) => {
    const run = () => {
      imageWorkers += 1;
      exec(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args],
        { cwd, windowsHide: true, timeout: 30000 })
        .then(resolve, reject)
        .finally(() => {
          imageWorkers -= 1;
          const next = imageQueue.shift();
          if (next) next();
        });
    };
    if (imageWorkers < 4) run();
    else imageQueue.push(run);
  });
}
const jobsDir = join(config.dataDir, 'jobs');
const uploadsDir = join(config.dataDir, 'uploads');
const assetsPath = id => join(uploadsDir, id + '.jpg');
const jobPath = id => join(jobsDir, id);
function frameSize(ratio, shortEdge = 720) {
  const longEdge = shortEdge * 16 / 9;
  return ratio === '16:9' ? [longEdge, shortEdge] : [shortEdge, longEdge];
}
function videoFilter(ratio, color = '0x151515', shortEdge = 720) {
  const size = frameSize(ratio, shortEdge).join(':');
  return `scale=${size}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${size}:(ow-iw)/2:(oh-ih)/2:color=${color},setsar=1`;
}
const videoCodec = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-threads', '2'];
const font = process.platform === 'win32' ? 'Microsoft YaHei' : 'Noto Sans CJK SC';

async function normalizeImage(source, target, inputOptions = []) {
  await ffImage(['-protocol_whitelist', 'file', ...inputOptions, '-i', source, '-frames:v', '1', '-map_metadata', '-1', '-vf', "scale=w='min(1600,iw)':h=-2", target], uploadsDir);
}

async function synthesizeLocalVoice(line, wav, cwd, language, profile) {
  if (process.platform === 'win32') {
    const txt = join(cwd, wav.replace(/\.wav$/, '.txt'));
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
    return;
  }
  if (process.platform === 'darwin') {
    try {
      const rate = Math.max(80, Math.min(300, Math.round(200 * Math.pow(1.1, profile.rate || 0))));
      await exec('say', ['-v', language === 'en' ? 'Samantha' : 'Ting-Ting', '-r', String(rate),
        '-o', wav, '--data-format=LEI16@24000', line], { cwd, windowsHide: true, timeout: 20000 });
      return;
    } catch { /* use the portable fallback below */ }
  }
  for (const bin of ['espeak-ng', 'espeak']) {
    try {
      const wordsPerMin = Math.max(80, Math.min(250, Math.round(175 * Math.pow(1.1, profile.rate || 0))));
      await exec(bin, ['-v', language === 'en' ? 'en' : 'zh', '-s', String(wordsPerMin), '-w', wav, line],
        { cwd, windowsHide: true, timeout: 20000 });
      return;
    } catch { /* try the next available engine */ }
  }
  const pace = (language === 'en' ? 13 : 4.2) * Math.pow(1.1, profile.rate || 0);
  const seconds = Math.min(19, Math.max(0.6, Array.from(line).length / pace));
  await ff(['-f', 'lavfi', '-i', `sine=frequency=180:sample_rate=24000:duration=${seconds.toFixed(3)}`, '-ac', '1', wav], cwd);
}

async function voice(line, index, cwd, language, gender, profile, accent, localOnly = false) {
  const wav = 'voice-' + index + '.wav';
  if (!line) {
    await ff(['-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '0.45', wav], cwd);
    return { wav, duration: 0.45 };
  }
  if (!localOnly && (config.live || config.androidCloudVoice || config.relay.speechModel || (accent && accent !== 'standard'))) {
    await providers.speech(line, join(cwd, wav), language, gender, profile, accent);
  }
  else {
    await synthesizeLocalVoice(line, wav, cwd, language, profile);
  }
  const result = await exec(config.ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nk=1:nw=1', wav,
  ], { cwd, windowsHide: true, timeout: 15000 });
  const duration = Number(result.stdout.trim());
  if (!Number.isFinite(duration) || duration <= 0 || duration >= (localOnly ? 30 : 19.5)) {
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

function caption(text, ratio = '9:16') {
  const plain = text.replace(/[{}\\\r\n]/g, ' ');
  const wide = ratio === '16:9';
  if (!/[\u3000-\u9fff\uac00-\ud7af]/u.test(plain)) {
    const enMax = wide ? 46 : 27;
    const enRe = new RegExp(`.{1,${enMax}}(?=\\s|$)|\\S{1,${enMax}}`, 'gu');
    return (plain.match(enRe) || []).map(line => line.trim()).join('\\N');
  }
  const zhMax = wide ? 24 : 14;
  return (plain.match(new RegExp(`.{1,${zhMax}}`, 'gu')) || []).join('\\N');
}

function captionsHeader(ratio) {
  if (ratio !== '16:9') return assHeader;
  return assHeader
    .replace('PlayResX: 720', 'PlayResX: 1280')
    .replace('PlayResY: 1280', 'PlayResY: 720')
    .replace(`Style: Subtitle,${font},43,`, `Style: Subtitle,${font},34,`)
    .replace(',65,90,150,1', ',72,72,64,1')
    .replace(`Style: Mark,${font},54,`, `Style: Mark,${font},32,`)
    .replace(',52,52,92,1', ',48,48,40,1')
    .replace(`Style: Topic,${font},36,`, `Style: Topic,${font},28,`)
    .replace(',52,52,175,1', ',48,48,96,1');
}

async function segment(sources, isVideo, track, index, cwd, template, aspectRatio) {
  const minimum = template ? template.minimum[index] : index === 0 ? 3 : 2.4;
  const filter = videoFilter(aspectRatio, template?.color);
  const trackDuration = track?.duration ?? 0;
  const frameCount = Math.ceil(Math.max(trackDuration + 0.45, minimum) * 30);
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
  const audioArgs = track?.wav
    ? ['-i', track.wav]
    : ['-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=mono'];
  await ff(['-protocol_whitelist', 'file',
    ...sourceArgs, ...audioArgs, '-filter_complex_threads', '1', '-filter_complex', filters.join(';'),
    '-map', video, '-map', sources.length + ':a:0', '-map_metadata', '-1', '-t', duration.toFixed(3),
    '-af', 'apad', '-ar', '48000', '-ac', '1', '-c:a', 'aac', ...videoCodec, output,
  ], cwd);
  return { output, duration };
}

function assertJobActive(id) {
  const row = db.prepare("SELECT state, deleted_at FROM jobs WHERE id=?").get(id);
  if (!row || row.deleted_at !== null || ['READY', 'FAILED'].includes(row.state)) {
    const err = new Error('任务已被终止或删除。');
    err.cancelled = true;
    throw err;
  }
}

async function render(job) {
  assertJobActive(job.id);
  const data = JSON.parse(job.input);
  const template = findTemplate(data.templateId);
  const profile = providers.voices.find(item => item.id === data.voice) || providers.voices[0];
  const cwd = jobPath(job.id);
  await mkdir(cwd, { recursive: true });
  if (data.provider === 'template-preview') return renderTemplatePreview(job, data, cwd, profile);
  if (data.provider === 'template') return renderFixedTemplate(job, data, cwd);
  if (data.provider === 'apimart') return renderApimart(job, data, cwd);
  setState(job.id, 'VOICE');
  const tracks = [];
  for (const [index, line] of data.lines.entries()) {
    tracks.push(await voice(line, index, cwd, data.language, data.avatar?.gender, profile, data.accent));
  }

  const noAvatar = data.avatarMode === 'none' || !data.avatar;
  let portrait;
  if (!noAvatar && data.avatar?.asset) portrait = assetsPath(data.avatar.asset);
  if (!noAvatar && data.avatar?.preset) portrait = require('./catalog').presetPath(data.avatar.preset);
  const configured = process.env.AVATAR_IMAGE_PATH || require('./catalog').presetPath('host-lin');
  let avatar;
  if (!noAvatar && (config.live || config.androidAvatar || job.provider_id) && data.lines[0]) {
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
    const envFiles = data.environment.map(assetsPath);
    const prodFiles = data.productPhotos.map(assetsPath);
    sources = [noAvatar ? envFiles : [avatar || portrait], envFiles, prodFiles];
  } else {
    const photos = data.photos.map(assetsPath);
    const opening = avatar || photos.shift();
    const middle = Math.ceil(photos.length / 2);
    sources = [[opening], photos.slice(0, middle), photos.slice(middle)];
  }
  let start = 0;
  const clips = [];
  const subtitles = ['Dialogue: 1,0:00:00.00,0:00:03.00,Mark,,0,0,0,,AI 生成'];
  if (data.topic) subtitles.push('Dialogue: 1,0:00:00.00,0:00:03.00,Topic,,0,0,0,,' + caption(data.topic, data.aspectRatio));
  if (data.avatar && !avatar && data.lines[0]) {
    subtitles.push('Dialogue: 1,0:00:03.00,' + stamp(Math.max(3.1, tracks[0].duration + 0.45)) +
      ',Mark,,0,0,0,,AI 形象预览');
  }
  for (const index of template?.order || [0, 1, 2]) {
    const clip = await segment(sources[index], Boolean(avatar && index === 0), tracks[index], index, cwd, template, data.aspectRatio);
    if (data.lines[index]) subtitles.push('Dialogue: 0,' + stamp(start) + ',' + stamp(start + clip.duration) +
      ',Subtitle,,0,0,0,,' + caption(data.lines[index], data.aspectRatio));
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

async function renderFixedTemplate(job, data, cwd) {
  const plan = data.remix;
  const presenterAudio = plan?.audioSource === 'process';
  if (plan?.version !== 1 || plan.fps !== 30 || !Number.isSafeInteger(plan.frames) || plan.frames <= 0 ||
      plan.frames / plan.fps !== data.providerDuration || plan.aspectRatio !== '9:16' || data.aspectRatio !== plan.aspectRatio ||
      (presenterAudio ? plan.audioFile !== undefined || plan.shots?.[0]?.slot !== 'process' :
        plan.audioSource !== undefined || typeof plan.audioFile !== 'string' || !/^[a-z0-9][a-z0-9_-]*\.m4a$/.test(plan.audioFile)) ||
      !Array.isArray(plan.shots) || !plan.shots.length || plan.shots.at(-1)?.endFrame !== plan.frames) {
    throw new Error('固定模板的时间线或配乐配置无效。');
  }
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const assets = { environment: data.environment?.[0], interior: data.interior?.[0], product: data.productPhotos?.[0], process: data.processClip };
  const inputs = [];
  const filters = [];
  const labels = [];
  let generatedPresenter = false;
  if (data.topic) labels.push('Dialogue: 1,0:00:00.00,0:00:03.00,Topic,,0,0,0,,' + caption(data.topic));
  let startFrame = 0;
  // Crop in display coordinates before scaling so wide photos don't allocate enormous intermediate frames.
  const pixelAspect = 'if(gt(sar,0),sar,1)';
  const crop = `crop=w='min(iw,ih*9/16/(${pixelAspect}))':h='min(ih,iw*16/9*(${pixelAspect}))'`;
  const cover = `${crop},scale=1080:1920,setsar=1`;
  for (const [index, shot] of plan.shots.entries()) {
    if (!Number.isInteger(shot?.endFrame) || shot.endFrame <= startFrame || shot.endFrame > plan.frames ||
        !Object.hasOwn(assets, shot.slot) || !['hold', 'push-in', 'pull-out'].includes(shot.motion)) {
      throw new Error('固定模板的镜头配置无效。');
    }
    const id = assets[shot.slot];
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('请补齐固定模板要求的实拍素材。');
    const frames = shot.endFrame - startFrame;
    let filter;
    if (shot.slot === 'process') {
      if (shot.motion !== 'hold') throw new Error('过程镜头须保留实拍视频的原始动作。');
      const source = join(uploadsDir, id + '.mp4');
      const { video: stream, audioOffset, generated } = await inspectTemplateClip(source, presenterAudio ? data.providerDuration : frames / plan.fps, presenterAudio);
      if (presenterAudio) {
        generatedPresenter = generated;
        filters.push(`[${index}:a:0]asetpts=PTS-STARTPTS+(${audioOffset})/TB,aresample=48000:first_pts=0,apad,atrim=duration=${data.providerDuration}[voice]`);
      }
      inputs.push('-protocol_whitelist', 'file', '-f', 'mov', '-i', source);
      const rates = [stream.r_frame_rate, stream.avg_frame_rate].map(value => {
        const [num, den] = String(value).split('/').map(Number);
        return num / den;
      });
      const lowRate = [24, 25].some(rate => rates.every(value => Math.abs(value - rate) < 0.08));
      if (lowRate) {
        // Interpolate at the cropped source resolution, capped at the delivery dimensions.
        // Two cloned tail frames provide lookahead only; the source duration was checked above.
        filter = `setpts=PTS-STARTPTS,trim=duration=${(frames + 3) / plan.fps},${crop},` +
          "scale=w='max(32,min(iw,1080))':h='trunc(ow*16/9/2)*2',setsar=1,format=yuv420p,tpad=stop_mode=clone:stop=2," +
          `minterpolate=fps=${plan.fps}:mi_mode=mci:mc_mode=obmc:me=ds:search_param=16,trim=end_frame=${frames},scale=1080:1920`;
      } else {
        filter = `setpts=PTS-STARTPTS,fps=${plan.fps},trim=end_frame=${frames},${cover}`;
      }
    } else {
      inputs.push('-f', 'image2', '-c:v', 'mjpeg', '-i', assetsPath(id));
      filter = `${cover},${photoMotionFilter(shot.motion, frames, plan.fps)}`;
    }
    filters.push(`[${index}:v:0]${filter},format=yuv420p,setsar=1,setpts=PTS-STARTPTS[v${index}]`);
    if (data.generatedProduct && shot.slot === 'product') labels.push('Dialogue: 1,' + stamp(startFrame / plan.fps) + ',' +
      stamp(shot.endFrame / plan.fps) + ',Mark,,0,0,0,,AI 商品示意');
    startFrame = shot.endFrame;
  }
  setState(job.id, 'RENDER');
  if (labels.length) await writeFile(join(cwd, 'template.ass'), captionsHeader(plan.aspectRatio) + labels.join('\n') + '\n');
  const overlays = labels.length ? ',ass=template.ass' : '';
  filters.push(plan.shots.map((_, i) => `[v${i}]`).join('') + `concat=n=${plan.shots.length}:v=1:a=0${overlays}[out]`);
  const credit = { method: 'template-edit', templateId: data.templateId, version: plan.version, jobId: job.id,
    ...(plan.outputCredits ? { credits: plan.outputCredits } : {}) };
  if (!presenterAudio) {
    const music = join(__dirname, 'template-media', plan.audioFile);
    if (!(await lstat(music)).isFile()) throw new Error('固定模板配乐不可用。');
    inputs.push('-protocol_whitelist', 'file', '-f', 'mov', '-i', music);
  }
  await ff([...inputs, '-filter_complex_threads', '1',
    '-filter_complex', filters.join(';'), '-map', '[out]', '-map', presenterAudio ? '[voice]' : `${plan.shots.length}:a:0`, '-t', String(data.providerDuration),
    '-map_metadata', '-1', '-map_chapters', '-1', ...videoCodec, '-r', String(plan.fps), '-c:a', presenterAudio ? 'aac' : 'copy', '-movflags', '+faststart+use_metadata_tags',
    '-metadata', 'comment=' + JSON.stringify(credit), ...(data.generatedProduct || generatedPresenter ? ['-metadata', 'AIGC=' + generatedMetadata(job.id)] : []),
    'output.partial.mp4'], cwd);
  await finishOutput(job, data, cwd);
}

async function renderTemplatePreview(job, data, cwd, profile) {
  if (config.mode !== 'preview' && !(data.provider === 'template-preview' && !config.apimart)) {
    throw new Error('本地试剪仅用于预览服务。');
  }
  const { duration, shots, order } = data.templateGeneration;
  const scene = assetsPath(data.environment[0]), product = assetsPath(data.productPhotos[0]);
  const sources = { presenter: data.avatar?.preset ? require('./catalog').presetPath(data.avatar.preset) : data.avatar?.asset && assetsPath(data.avatar.asset),
    environment: scene, interior: scene, product, process: product };
  setState(job.id, 'VOICE');
  const copy = data.templateCopy || order.map(i => data.lines[i]).filter(Boolean).join(data.language === 'en' ? ' ' : '');
  const track = await voice(copy, 0, cwd, data.language, data.avatar?.gender, profile, 'standard', true);
  setState(job.id, 'RENDER');
  const inputs = shots.flatMap(shot => ['-i', sources[shot.role]]);
  const inset = shots.findIndex(shot => shot.withPresenter);
  if (inset >= 0) inputs.push('-i', sources.presenter);
  const filters = shots.map((shot, i) => {
    const base = `[${i}:v:0]${videoFilter(data.aspectRatio)}`;
    const composite = i === inset ? `${base}[scene];[${shots.length}:v:0]scale=220:-2[face];[scene][face]overlay=24:H-h-24` : base;
    const frames = Math.max(1, Math.round(shot.end * 30) - Math.round(shot.start * 30));
    const motion = i === inset ? 'hold' : (i % 2 === 1 ? 'pull-out' : 'push-in');
    return `${composite},${photoMotionFilter(motion, frames)},setpts=PTS-STARTPTS[v${i}]`;
  });
  const isPreview = config.mode === 'preview';
  filters.push(shots.map((_, i) => `[v${i}]`).join('') + `concat=n=${shots.length}:v=1:a=0${isPreview ? ',ass=preview-label.ass' : ''}[out]`);
  if (isPreview) {
    await writeFile(join(cwd, 'preview-label.ass'), captionsHeader(data.aspectRatio) +
      `Dialogue: 1,0:00:00.00,${stamp(duration)},Mark,,0,0,0,,本地试剪\n`);
  }
  const tempo = Math.min(2.0, Math.max(1, track.duration / Math.max(1, duration - 0.15)));
  await ff([...inputs, '-i', track.wav,
    '-filter_complex_threads', '1', '-filter_complex', filters.join(';'), '-map', '[out]', '-map', `${shots.length + (inset >= 0 ? 1 : 0)}:a:0`,
    '-af', `atempo=${tempo.toFixed(3)},apad`, '-t', String(duration), '-map_metadata', '-1',
    ...videoCodec, '-c:a', 'aac', '-movflags', '+faststart', 'output.partial.mp4'], cwd);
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
  const noAvatar = data.avatarMode === 'none';
  const portrait = !noAvatar && (data.avatar?.preset ? catalog.presetPath(data.avatar.preset) :
    data.avatar?.asset && assetsPath(data.avatar.asset));
  if ((!noAvatar && !portrait) || !data.environment?.[0] || !data.productPhotos?.[0]) throw new Error('请确认出镜设置，并至少选一张环境图和产品图。');
  if (data.environment.length > 1 || data.productPhotos.length > 1) throw new Error('APIMart 出片每次只使用一张门店图和一张产品图，请移除多余素材。');
  if (!data.cloudMediaConsent) throw new Error('请先确认允许把本次选中的素材提交给 APIMart。');
  // Already accepted legacy jobs may have no stored model or duration.
  const duration = data.providerDuration ?? data.paidDuration ?? (job.provider_id ? null : api.duration);
  const model = data.providerModel || (!job.provider_id ? api.model : null);
  const providerPrefix = 'apimart:';
  if (job.provider_id && !job.provider_id.startsWith(providerPrefix)) throw new Error('出片任务供应商不匹配，请后台核对。');
  setState(job.id, 'AVATAR');
  if (!job.provider_id) {
    if (data.templateDraft) {
      if (data.templateDraft === 'writing') throw new Error('上次口播生成结果待核对，请勿重复提交。');
      if (data.templateDraft === 'pending') {
        const persist = db.prepare('UPDATE jobs SET input=? WHERE id=?');
        data.templateDraft = 'writing';
        persist.run(JSON.stringify(data), job.id);
        const plan = data.templateGeneration;
        const lines = await providers.draft(data.facts, {
          language: data.language, productionTemplate: plan,
          avatarMode: noAvatar ? 'none' : (data.avatarMode || 'custom'),
        });
        const cue = providers.getVisualCue(lines);
        if (cue) data.visualCue = cue;
        const dirs = providers.getShotDirections(lines);
        if (dirs.length) data.shotDirections = dirs;
        data.templateCopy = plan.order.map(i => lines[i]).filter(Boolean).join(data.language === 'en' ? ' ' : '');
        if (!data.templateCopy) throw new Error('文案服务未返回可用的口播。');
        data.lines = lines;
        data.templateDraft = 'ready';
        persist.run(JSON.stringify(data), job.id);
      }
    }
    const urls = [];
    const refSources = [...(portrait ? [portrait] : []), assetsPath(data.environment[0]), assetsPath(data.productPhotos[0])];
    for (const source of refSources) {
      // Preserve real portrait/landscape aspect ratios cleanly inside 768px without injecting gray letterbox bars.
      await ffImage(['-i', source, '-frames:v', '1', '-map_metadata', '-1', '-vf',
        'scale=768:768:force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-q:v', '3', 'apimart-reference.jpg'], cwd);
      urls.push(await api.upload(join(cwd, 'apimart-reference.jpg')));
      await rm(join(cwd, 'apimart-reference.jpg'), { force: true });
    }
    // Hold the ambiguous paid POST: do not buy another video after a crash or network timeout.
    db.prepare("UPDATE jobs SET provider_id='submitting' WHERE id=?").run(job.id);
    const id = await api.submit(urls, reelPrompt({ ...data, noAvatar }), data.aspectRatio, duration);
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
      '-vf', videoFilter(data.aspectRatio, undefined, model === 'magi-2' ? 1080 : 720) + ',fps=30,ass=apimart-label.ass',
      '-t', String(data.templateGeneration ? duration : (duration ?? 30) + 1),
      ...videoCodec, '-c:a', 'aac', '-movflags', '+faststart+use_metadata_tags',
      '-metadata', 'AIGC=' + generatedMetadata(job.id), 'output.partial.mp4'], cwd);
    await finishOutput(job, data, cwd);
  } finally {
    await rm(input, { force: true });
  }
}

async function finishOutput(job, data, cwd) {
  const partial = 'output.partial.mp4';
  if ((await stat(join(cwd, partial))).size > 30 * 1024 * 1024) {
    throw new Error('成片超过下载大小限制，请缩短脚本后重试。');
  }
  const { stdout } = await exec(config.ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,duration,nb_frames',
    '-of', 'json', partial], { cwd, windowsHide: true, timeout: 10000 });
  const { streams } = JSON.parse(stdout);
  const video = streams.find(stream => stream.codec_type === 'video');
  if (!video) throw new Error('成片缺少画面，本次未交付。');
  if (data.paidDuration || data.templateGeneration) {
    const seconds = Number(video.duration);
    if (!Number.isFinite(seconds) || Math.abs(seconds - (data.paidDuration ?? data.templateGeneration.duration)) > 0.25) throw new Error('成片时长不符，本次不扣费。');
  }
  const audio = streams.find(stream => stream.codec_type === 'audio');
  if (!audio) throw new Error('成片缺少音轨，本次未交付。');
  if (data.provider === 'template' && (Number(video.nb_frames) !== data.remix.frames ||
      !(Math.abs(Number(audio.duration) - data.providerDuration) <= 1 / data.remix.fps))) {
    throw new Error('固定模板的镜头或配乐时长不符，请检查素材后重试。');
  }
  const { stderr } = await ff(['-i', partial, '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-'], cwd, 'info');
  const peakDb = Number(/max_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(stderr)?.[1]);
  if (!Number.isFinite(peakDb) || peakDb <= -60) throw new Error('成片音轨静音或音量过低，本次未交付。');
  await rename(join(cwd, partial), join(cwd, 'output.mp4'));
  const small = frameSize(data.aspectRatio).map(value => value / 2).join(':');
  await ff(['-i', 'output.mp4', '-frames:v', '1', '-vf', 'scale=' + small, 'poster.jpg'], cwd);
  if (config.mode === 'preview') {
    await ff([
      '-i', 'output.mp4', '-map_metadata', '-1', '-c:v', 'libvpx-vp9', '-crf', '34',
      '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '6', '-threads', '2',
      '-c:a', 'libopus', 'preview.webm',
    ], cwd);
  }
  assertJobActive(job.id);
  setState(job.id, 'REVIEW');
  await providers.moderate('video', { url: assetUrl(job.id, 'output.mp4', 'review'), text: (data.lines || []).join('\n') });
  assertJobActive(job.id);
  setState(job.id, 'READY');
  await cleanupJobScratch(cwd, { keepOutputs: true }).catch(() => {});
}

const APIMART_MAX_WAIT_MS = 45 * 60 * 1000;
const APIMART_MAX_REQUEUES = 3;
const apimartRequeues = new Map();
const apimartPendingSince = new Map();

function resume() {
  // Only jobs with a confirmed provider ID can be polled safely after a restart.
  transaction(() => {
    db.exec(`
      UPDATE jobs SET state='FAILED', error='云端提交结果未知，请先核对供应商任务和账单。'
        WHERE state NOT IN ('READY','FAILED') AND provider_id='submitting';
      UPDATE jobs SET state='QUEUED' WHERE state NOT IN ('READY','FAILED','QUEUED');
    `);
    const updateInput = db.prepare('UPDATE jobs SET input=? WHERE id=?');
    for (const row of db.prepare("SELECT id, input FROM jobs WHERE state='QUEUED' AND input LIKE '%\"templateDraft\":\"writing\"%'").all()) {
      try {
        const parsed = JSON.parse(row.input);
        if (parsed.templateDraft === 'writing') {
          parsed.templateDraft = 'pending';
          updateInput.run(JSON.stringify(parsed), row.id);
        }
      } catch {}
    }
  });
}

const claimNextJob = db.prepare(`UPDATE jobs SET state='PREPARING', updated=?
  WHERE id=(SELECT id FROM jobs WHERE state='QUEUED' ORDER BY created,id LIMIT 1) AND state='QUEUED'
  RETURNING *`);
let activeWorkers = 0;

async function runWorker(firstJob) {
  try {
    for (let job = firstJob; job; job = claimNextJob.get(Date.now())) {
      try {
        await render(job);
        apimartRequeues.delete(job.id);
        apimartPendingSince.delete(job.id);
      } catch (error) {
        if (error.code === 'APIMART_TASK_PENDING' && job.provider_id?.startsWith('apimart:')) {
          const count = (apimartRequeues.get(job.id) || 0) + 1;
          const startedAt = apimartPendingSince.get(job.id) ?? Date.now();
          apimartPendingSince.set(job.id, startedAt);
          const elapsed = Date.now() - startedAt;
          if (count <= APIMART_MAX_REQUEUES && elapsed < APIMART_MAX_WAIT_MS) {
            apimartRequeues.set(job.id, count);
            // Release this worker up to a bounded TTL so transient upstream stalls do not hang user points forever.
            setTimeout(() => {
              const retry = db.prepare("UPDATE jobs SET state='QUEUED' WHERE id=? AND provider_id=? AND state='AVATAR'")
                .run(job.id, job.provider_id);
              if (retry.changes) return drain().catch(err => console.error('Queue:', err.name));
            }, 60000).unref();
            continue;
          }
          apimartRequeues.delete(job.id);
          apimartPendingSince.delete(job.id);
          setState(job.id, 'FAILED', '云端出片超时，系统已自动释放本次冻结积分，请稍后重试。');
          await cleanupJobScratch(jobPath(job.id), { keepOutputs: false })
            .catch(cleanupError => console.error('Render cleanup failed', job.id, cleanupError.code || cleanupError.name));
          continue;
        }
        apimartRequeues.delete(job.id);
        apimartPendingSince.delete(job.id);
        if (error?.cancelled) {
          await cleanupJobScratch(jobPath(job.id), { keepOutputs: false }).catch(() => {});
          continue;
        }
        const message = typeof error?.message === 'string' && !error.code && !error.killed && error.message.length <= 160
          ? error.message : '合成或服务请求失败，请检查素材和服务配置后重试。';
        console.error('Render failed', job.id, error?.code || error?.name);
        setState(job.id, 'FAILED', message);
        const keepRejectedOutput = message === '内容未通过审核，请检查图片或脚本后再提交。';
        await cleanupJobScratch(jobPath(job.id), { keepOutputs: keepRejectedOutput })
          .catch(cleanupError => console.error('Render cleanup failed', job.id, cleanupError.code || cleanupError.name));
      }
    }
  } finally {
    activeWorkers -= 1;
  }
}

async function drain() {
  const workers = [];
  while (activeWorkers < config.videoJobConcurrency) {
    const job = claimNextJob.get(Date.now());
    if (!job) break;
    activeWorkers += 1;
    workers.push(runWorker(job));
  }
  await Promise.all(workers);
}

module.exports = { normalizeImage, assetsPath, uploadsDir, jobsDir, jobPath, resume, drain };

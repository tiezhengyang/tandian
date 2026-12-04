const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { ffprobe } = require('./config');

const exec = promisify(execFile);

async function inspectTemplateClip(file, seconds, originalAudio = false) {
  const videoError = '实拍视频须至少 ' + seconds + ' 秒，使用可解码 MP4，最长边不超过 4096 像素。';
  let info;
  try {
    const { stdout } = await exec(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
      '-show_entries', 'stream=codec_type,width,height,duration,start_time,r_frame_rate,avg_frame_rate:stream_disposition=attached_pic:format_tags=AIGC',
      '-of', 'json', file], { timeout: 10000, windowsHide: true });
    info = JSON.parse(stdout);
  } catch { throw new Error(videoError); }
  const video = info.streams?.find(stream => stream.codec_type === 'video');
  if (!video || video.disposition?.attached_pic || !(video.width > 0 && video.width <= 4096 && video.height > 0 && video.height <= 4096) ||
      !(Number(video.duration) >= seconds)) throw new Error(videoError);
  let audioOffset = 0;
  if (originalAudio) {
    const audio = info.streams.find(stream => stream.codec_type === 'audio');
    audioOffset = Number(audio?.start_time ?? 0) - Number(video.start_time ?? 0);
    // AAC packets and phone camera tracks need not end on the same frame.
    if (!audio || !Number.isFinite(audioOffset) || !(audioOffset + Number(audio.duration) >= seconds - 1 / 30)) {
      throw new Error('请上传带有完整 ' + seconds + ' 秒原声音轨的出镜讲解视频。');
    }
  }
  return { video, audioOffset, generated: Boolean(info.format?.tags?.AIGC) };
}

module.exports = { inspectTemplateClip };

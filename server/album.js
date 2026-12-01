const { execFile } = require('node:child_process');
const { open } = require('node:fs/promises');
const { promisify } = require('node:util');
const exec = promisify(execFile);


// Android album uploads arrive as client-resized JPEGs named material.jpg, so
// cropping is decided purely from pixels. Default-on and conservative: only
// environment/product slots are considered, only high-confidence, clearly
// bounded content boxes are cropped, and anything ambiguous keeps the full image.
const enabled = () => process.env.ALBUM_AUTO_CROP !== '0';
const width = 192;
const maxDecodePixels = '20000000';
const timeoutMs = 15000;
const maxBuffer = 6 * 1024 * 1024;

async function inputOptions(source) {
  const file = await open(source, 'r');
  try {
    const header = Buffer.alloc(8);
    const { bytesRead } = await file.read(header, 0, 8, 0);
    const format = bytesRead >= 3 && header.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'mjpeg' :
      bytesRead === 8 && header.equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'png_pipe' : '';
    if (!format) throw new Error('Unsupported album image');
    return ['-protocol_whitelist', 'file', '-f', format, '-max_pixels', maxDecodePixels, '-threads', '1'];
  } finally { await file.close(); }
}
async function frame(command, source, input, args) {
  const { stdout } = await exec(command,
    ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-filter_threads', '1', ...input,
      '-i', source, '-frames:v', '1', '-map_metadata', '-1', '-threads', '1', ...args],
    { encoding: 'buffer', timeout: timeoutMs, maxBuffer, windowsHide: true });
  return stdout;
}

// Decode once at a capped size and read the first frame as RGB24.
async function decode(source, command, input) {
  const raw = await frame(command, source, input, ['-vf', 'scale=' + width + ':-2',
    '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
  const height = raw.length / (width * 3);
  if (!Number.isInteger(height) || !height || height > 4 * width) throw new Error('decode');
  return { pixels: raw, width, height };
}

function runs(size, active) {
  const ranges = [];
  let start = -1;
  for (let i = 0; i <= size; i++) {
    if (i < size && active(i)) { if (start < 0) start = i; }
    else if (start >= 0) { ranges.push([start, i]); start = -1; }
  }
  return ranges;
}

// Require a phone-like frame, near-monochrome chrome, two separated status
// marks, a centered gesture bar and a single inset panel. Don't infer a crop
// from texture alone: ordinary portraits and ambiguous screenshots stay intact.
function phonePanel({ pixels, width, height }) {
  if (height < width * 1.45 || height > width * 3) return null;
  const [r, g, b] = pixels;
  if (Math.max(r, g, b) - Math.min(r, g, b) > 16 || (g > 45 && g < 218)) return null;
  const mask = new Uint8Array(width * height);
  const rows = new Uint16Array(height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * width + x, rgb = 3 * at;
    if (Math.max(Math.abs(r - pixels[rgb]), Math.abs(g - pixels[rgb + 1]), Math.abs(b - pixels[rgb + 2])) > 32) {
      mask[at] = 1;
      rows[y]++;
    }
  }
  const panels = runs(height, y => rows[y] > width * 0.42).filter(([a, b]) => b - a >= height * 0.045);
  if (panels.length !== 1) return null;
  const [[top, bottom]] = panels;
  if (top < height * 0.065 || bottom > height * 0.93 || bottom - top < height * 0.37) return null;
  const lineAt = y => mask.subarray(y * width, (y + 1) * width);
  let status = false, navigation = false;
  for (let y = Math.ceil(height * 0.013); y < Math.min(top, height * 0.09); y++) {
    if (rows[y] < width * 0.035 || rows[y] > width * 0.34) continue;
    const line = lineAt(y);
    if (line.subarray(0, width * 0.26).some(Boolean) && line.subarray(width * 0.74).some(Boolean) &&
        !line.subarray(width * 0.33, width * 0.67).some(Boolean)) status = true;
  }
  for (let y = Math.ceil(height * 0.93); y < height; y++) {
    if (rows[y] < width * 0.08 || rows[y] > width * 0.36) continue;
    const line = lineAt(y);
    const bars = runs(width, x => line[x]);
    if (bars.length === 1 && Math.abs((bars[0][0] + bars[0][1]) / width - 1) < 0.08) navigation = true;
  }
  if (!status || !navigation) return null;
  const columns = runs(width, x => {
    let count = 0;
    for (let y = top; y < bottom; y++) count += mask[y * width + x];
    return count > (bottom - top) * 0.52;
  }).filter(([a, b]) => b - a >= width * 0.04);
  if (columns.length !== 1) return null;
  const [[left, right]] = columns;
  if (left < 2 || right > width - 2 || right - left < width * 0.56 || Math.abs(left + right - width) > width * 0.1) return null;
  let outside = 0;
  for (let y = top; y < bottom; y++) for (let x = 0; x < width; x++) {
    if (x < left - 2 || x >= right + 2) outside += mask[y * width + x];
  }
  if (outside > (bottom - top) * width * 0.025) return null;
  return { left: Math.round(left * 100 / width), top: Math.round(top * 100 / height),
    right: Math.round(right * 100 / width), bottom: Math.round(bottom * 100 / height) };
}

async function detectCrop(source, command = process.env.FFMPEG || 'ffmpeg', input) {
  if (!enabled()) return null;
  let decoded;
  try { decoded = await decode(source, command, input || await inputOptions(source)); } catch { return null; }
  return phonePanel(decoded);
}

function cropFilter(box) {
  return 'crop=trunc(iw*' + (box.right - box.left) + '/100):trunc(ih*' + (box.bottom - box.top) + '/100):' +
    'trunc(iw*' + box.left + '/100):trunc(ih*' + box.top + '/100)';
}

async function normalizeAlbumImage(source, target, normalizeImage, command = process.env.FFMPEG || 'ffmpeg') {
  const input = await inputOptions(source);
  const box = await detectCrop(source, command, input);
  if (box) {
    try {
      await frame(command, source, input, ['-vf', cropFilter(box) + ",scale=w='min(1600,iw)':h=-2", '-q:v', '3', '-f', 'image2', target]);
      return { cropped: true, box };
    } catch { /* Fall back to the bounded normalization of the original. */ }
  }
  await normalizeImage(source, target, input);
  return { cropped: false, box: null };
}

module.exports = { normalizeAlbumImage, detectCrop };

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdtemp, readFile, rm, copyFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');


const exec = promisify(execFile);
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';
const GUIDE = join(__dirname, '..', 'miniprogram', 'assets', 'guide-1.jpg');
const normalize = (source, target) => copyFile(source, target);

// Real-FFmpeg regression for the album auto-crop path:
//   normalizeAlbumImage(source, target, normalizeImage, ffmpegConfig)
// with ffmpegConfig = 'ffmpeg' (truthy) must run the real detect/crop pipeline
// and return { cropped, box }; with a plain copyFile normalizer a normal JPEG
// must come through with its size unchanged.

// Build a fake Android screenshot: light UI shell, a couple of dark header
// chips, a thin dark bottom bar, and one large colorful textured content
// image (testsrc2) embedded as the "material" content area.
async function buildFakeMaterial(dir, file, width, height, nav = true) {
  const out = join(dir, file);
  await exec(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0xf2f0ec:s=' + width + 'x' + height + ':d=1:r=1',
    '-f', 'lavfi', '-i', 'testsrc2=size=' + Math.round(width * 0.72) + 'x' + Math.round(height * 0.62) + ':rate=1',
    '-filter_complex_threads', '1', '-filter_complex',
    '[0:v][1:v]overlay=' + Math.round(width * 0.14) + ':' + Math.round(height * 0.16) + ',' +
    'drawbox=x=iw*0.06:y=ih*0.03:w=iw*0.1:h=ih*0.014:color=0x22262b:t=fill,' +
    'drawbox=x=iw*0.84:y=ih*0.03:w=iw*0.1:h=ih*0.014:color=0x22262b:t=fill' +
    (nav ? ',drawbox=x=iw*0.38:y=ih*0.96:w=iw*0.24:h=ih*0.008:color=0x2a2e33:t=fill' : ''),
    '-frames:v', '1', '-threads', '1', '-q:v', '2', out,
  ]);
  return out;
}

async function probeSize(file) {
  const { stdout } = await exec(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=width,height', '-of', 'csv=p=0:s=x', file]);
  const [width, height] = stdout.trim().split('x').map(Number);
  return { width, height };
}

test('normalizeAlbumImage: fake screenshot is cropped by real FFmpeg', { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'album-crop-'));
  try {
    const source = await buildFakeMaterial(dir, 'material.jpg', 1080, 1920);
    const target = join(dir, 'out.jpg');
    const { normalizeAlbumImage } = require('../server/album');
    const result = await normalizeAlbumImage(source, target, normalize, FFMPEG);

    assert.equal(typeof result.cropped, 'boolean');
    assert.equal(result.cropped, true, 'fake screenshot should be cropped');
    assert.ok(result.box, 'cropped result must carry the crop box');
    for (const key of ['left', 'top', 'right', 'bottom']) {
      assert.equal(typeof result.box[key], 'number', 'box.' + key);
      assert.ok(result.box[key] >= 0 && result.box[key] <= 100, 'box.' + key + ' in [0,100]');
    }
    assert.ok(result.box.right - result.box.left >= 30 && result.box.bottom - result.box.top >= 30,
      'box must be a substantial region');
    assert.ok(await stat(target), 'target asset must exist');
    const size = await probeSize(target);
    assert.ok(size, 'target must be a decodable image');
    // Cropped content is smaller than the full 1080x1920 frame.
    assert.ok(size.width < 1080 && size.height < 1920, 'cropped output must be smaller than the source frame');
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('normalizeAlbumImage: normal photo keeps full size (copyFile normalizer)', { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'album-keep-'));
  try {
    const target = join(dir, 'out.jpg');
    const { normalizeAlbumImage } = require('../server/album');
    const before = await stat(GUIDE);
    const result = await normalizeAlbumImage(GUIDE, target, normalize, FFMPEG);

    assert.equal(result.cropped, false, 'a normal photo must not be cropped');
    assert.equal(result.box, null);
    const after = await stat(target);
    assert.equal(after.size, before.size, 'copyFile normalizer must keep the byte size unchanged');
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('an inset image without enough phone UI clues is not auto-cropped', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'album-ambiguous-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = await buildFakeMaterial(dir, 'material.jpg', 540, 960, false);
  const target = join(dir, 'out.jpg');
  const { normalizeAlbumImage } = require('../server/album');
  assert.deepEqual(await normalizeAlbumImage(source, target, normalize, FFMPEG), { cropped: false, box: null });
  assert.deepEqual(await readFile(target), await readFile(source));
});

async function stat(file) {
  const { stat } = require('node:fs/promises');
  return stat(file).catch(() => null);
}

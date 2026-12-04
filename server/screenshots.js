const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { readFile, writeFile, rm } = require('node:fs/promises');
const { resolve } = require('node:path');
const { ffmpeg, base } = require('./config');
const { sign, verify } = require('./auth');
const { uploadsDir } = require('./render');

const ttlSeconds = 600;
const temp = new Map();
const active = new Set();
const kinds = ['environment', 'product', 'avatar'];
const formatError = '请选择 JPG 或 PNG 格式的系统截图。';

function frame(args, input) {
  return new Promise((resolveFrame, reject) => {
    const child = execFile(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', input ? 'pipe:0' : args.shift(),
      '-frames:v', '1', '-threads', '1', ...args, 'pipe:1'], {
      encoding: 'buffer', timeout: 15000, maxBuffer: 6 * 1024 * 1024, windowsHide: true,
    }, (error, stdout) => error ? reject(error) : resolveFrame(stdout));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const detectRegions = require('../preview/screenshot-regions');

function validBox(box) {
  return box && ['left', 'right', 'top', 'bottom'].every(key => Number.isInteger(box[key]) && box[key] >= 0 && box[key] <= 100) &&
    box.right - box.left >= 8 && box.bottom - box.top >= 8;
}

function current(id, owner) {
  const entry = temp.get(id);
  if (!entry || (owner && entry.owner !== owner) || entry.until <= Date.now()) return null;
  return entry;
}

function register(app, upload, savePhoto, isBanned) {
  const error = (res, status, message) => res.status(status).json({ message });
  app.post('/api/studio/screenshots', upload.single('image'), async (req, res) => {
    if (!req.file) return error(res, 400, formatError);
    const { kind } = req.query;
    const source = req.file.path;
    try {
      if (!kinds.includes(kind)) return error(res, 400, '请选择截图要导入的素材类型。');
      if (active.has(req.owner) || active.size >= 4) return error(res, 429, '正在识别截图，请稍后再试。');
      active.add(req.owner);
      try {
        const header = await readFile(source);
        if (header.subarray(0, 3).toString('hex') !== 'ffd8ff' &&
            header.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return error(res, 415, formatError);
        const jpeg = await frame([source, '-vf', "scale='min(iw,1280)':'min(ih,3200)':force_original_aspect_ratio=decrease", '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2pipe']);
        const width = 192;
        const raw = await frame(['-vf', 'scale=' + width + ':-2', '-pix_fmt', 'rgb24', '-f', 'rawvideo'], jpeg);
        const height = raw.length / (width * 3);
        if (!Number.isInteger(height) || !height || !jpeg.length) return error(res, 422, '截图无法读取，请重新选择。');
        const found = detectRegions(raw, width, height).filter(validBox);
        const id = randomUUID();
        while (temp.size >= 24) temp.delete(temp.keys().next().value);
        temp.set(id, { owner: req.owner, kind, jpeg, crops: new Map(), until: Date.now() + ttlSeconds * 1000 });
        setTimeout(() => temp.delete(id), ttlSeconds * 1000).unref();
        return res.status(201).json({
          id, width, height, detected: Boolean(found.length),
          regions: found.length ? found : [{ left: 4, top: 9, right: 96, bottom: 90 }],
          imageUrl: base + '/screenshot-media/' + id + '?token=' + sign('screenshot', id, ttlSeconds),
        });
      } catch {
        return error(res, 422, '截图无法识别，请换一张 JPG 或 PNG 截图。');
      } finally {
        active.delete(req.owner);
      }
    } finally {
      await rm(source, { force: true });
    }
  });
  app.get('/screenshot-media/:id', (req, res) => {
    const { id } = req.params;
    const entry = verify(req.query.token, 'screenshot') === id && current(id);
    if (!entry || isBanned(entry.owner)) return error(res, 404, '截图预览已结束。');
    res.set('Cache-Control', 'private, no-store');
    res.type('jpg').send(entry.jpeg);
  });
  app.delete('/api/studio/screenshots/:id', (req, res) => {
    if (current(req.params.id, req.owner)) temp.delete(req.params.id);
    res.sendStatus(204);
  });
  app.post('/api/studio/screenshots/:id/import', async (req, res) => {
    const entry = current(req.params.id, req.owner);
    if (!entry) return error(res, 404, '截图已失效，请重新选择。');
    const { box, authorized } = req.body || {};
    if (!validBox(box)) return error(res, 400, '选区太小或超出截图范围。');
    if (entry.kind === 'avatar' && authorized !== true) return error(res, 400, '请确认已获得本人肖像授权。');
    const { left, top, right, bottom } = box;
    const key = [left, top, right, bottom].join(',');
    if (entry.crops.has(key)) return res.json(entry.crops.get(key));
    if (entry.processing) return error(res, 429, '正在保存这张截图的图片，请稍后再试。');
    entry.processing = true;
    try {
      const filter = 'crop=iw*' + (right - left) + '/100:ih*' + (bottom - top) + '/100:iw*' + left + '/100:ih*' + top + '/100';
      let jpeg;
      try {
        jpeg = await frame(['-vf', filter, '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2pipe'], entry.jpeg);
      } catch {
        return error(res, 422, '无法裁剪这张截图，请调整选区后重试。');
      }
      const path = resolve(uploadsDir, randomUUID() + '.image');
      await writeFile(path, jpeg, { flag: 'wx' });
      return await savePhoto(req, res, entry.kind, path, photo => entry.crops.set(key, photo));
    } finally {
      entry.processing = false;
    }
  });
}

module.exports = { register, detectRegions };

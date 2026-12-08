const multer = require('multer');
const { randomUUID, createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { open, readFile, rename, rm } = require('node:fs/promises');
const { join } = require('node:path');
const config = require('./config');
const media = require('./render');
const providers = require('./providers');
const { findTemplate, describeRemix } = require('./templates');
const { inspectTemplateClip } = require('./template-process');
const { generationPaused } = require('./admin-controls');

const megabyte = 1024 * 1024;
const upload = multer({ dest: media.uploadsDir,
  limits: { files: 4, fields: 1, parts: 6, fileSize: 32 * megabyte, fieldSize: 4096 } });

async function header(path) {
  const file = await open(path);
  try {
    const bytes = Buffer.alloc(12);
    const read = await file.read(bytes);
    return bytes.subarray(0, read.bytesRead);
  } finally { await file.close(); }
}

function registerTemplateReels(app, { lookup, replyToVideoRequest, queueVideo, parseFacts, controls }) {
  app.post('/api/template-reels', upload.array('image', 4), async (req, res) => {
    const files = req.files || [];
    const created = [];
    let accepted = false;
    const fail = (code, message) => res.status(code).json({ message });
    try {
      const key = req.get('Idempotency-Key');
      let input;
      try { input = JSON.parse(req.body.manifest); } catch { return fail(400, '无效的模板请求。'); }
      const template = findTemplate(input?.templateId);
      if (!template?.remix) return fail(400, '请选择可用的固定模板。');
      const { remix } = template;
      const { slots, processSeconds } = describeRemix(remix);
      const hasInterior = slots.some(slot => slot.id === 'interior');
      const photoSlots = hasInterior ? ['environment', 'interior', 'product'] : ['environment', 'product'];
      if (files.length !== photoSlots.length + 1 || input.processClip !== true || input.environmentCount !== 1 || input.productCount !== 1 ||
          (hasInterior ? input.interiorCount !== 1 : input.interiorCount !== undefined) ||
          (input.aspectRatio && input.aspectRatio !== remix.aspectRatio) || input.walletQuoteFen != null) {
        return fail(400, '请按模板选择' + slots.map(slot => slot.label).join('、') + '。');
      }
      const facts = parseFacts({ shop: input.shop || '我的作品', dish: input.dish || template.name, detail: '' });
      if (!facts) return fail(400, '店名和产品名请各填 20 字以内。');
      const generatedProduct = input.generatedProduct === true;
      const hash = createHash('sha256').update(JSON.stringify([template.id, facts, generatedProduct]));
      // The first coffee release stored this fingerprint before generated-product labeling was available.
      const legacyHash = template.id === 'coffee-counter-v1' && !generatedProduct
        ? createHash('sha256').update(JSON.stringify([template.id, facts])) : null;
      for (const [i, file] of files.entries()) {
        const bytes = await header(file.path);
        if (i < photoSlots.length) {
          if (file.size > 2 * megabyte) return fail(413, '每张图片最大 2 MB。');
          const jpeg = bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
          const png = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
          if (!jpeg && !png) return fail(415, '模板照片需要 JPG 或 PNG。');
        } else if (bytes.toString('ascii', 4, 8) !== 'ftyp') return fail(415, '制作视频需要 MP4。');
        const digest = createHash('sha256');
        for await (const chunk of createReadStream(file.path)) digest.update(chunk);
        const bytesHash = digest.digest();
        hash.update(bytesHash);
        legacyHash?.update(bytesHash);
      }
      const fingerprint = hash.digest('hex');
      const legacyFingerprint = legacyHash?.digest('hex');
      function replay() {
        const row = lookup.get(req.owner, key);
        if (!row) return false;
        const stored = JSON.parse(row.input);
        const matchesLegacy = legacyFingerprint && stored.templateId === template.id && !Object.hasOwn(stored, 'generatedProduct') &&
          stored.fingerprint === legacyFingerprint;
        if (stored.fingerprint !== fingerprint && !matchesLegacy) fail(409, '此请求编号已用于其他素材。');
        else replyToVideoRequest(res, row);
        return true;
      }
      if (replay()) return;
      if (!controls.enabled('generation')) return fail(503, generationPaused);
      const processFile = files[photoSlots.length];
      try { await inspectTemplateClip(processFile.path, processSeconds, remix.audioSource === 'process'); }
      catch (error) { return fail(422, error.message); }
      const photoIds = {};
      const imgModActive = Boolean(config.live || (process.env.MODERATION_URL && process.env.MODERATION_TOKEN));
      for (const [i, slot] of photoSlots.entries()) {
        photoIds[slot] = randomUUID();
        const target = media.assetsPath(photoIds[slot]);
        created.push(target);
        try { await media.normalizeImage(files[i].path, target); }
        catch { return fail(422, '照片无法解码，请重新选择。'); }
        if (imgModActive) {
          await providers.moderate('image', { imageBase64: (await readFile(target)).toString('base64'), mime: 'image/jpeg' });
        }
      }
      const processClip = randomUUID();
      const processPath = join(media.uploadsDir, processClip + '.mp4');
      await rename(processFile.path, processPath);
      created.push(processPath);
      if (replay()) return;
      queueVideo(res, req.owner, key, JSON.stringify({ mode: config.mode, provider: 'template', templateId: template.id,
        templateName: template.name, remix, providerDuration: remix.frames / remix.fps, aspectRatio: remix.aspectRatio,
        facts, lines: [], avatarMode: 'none', generatedProduct, environment: [photoIds.environment],
        ...(hasInterior ? { interior: [photoIds.interior] } : {}), productPhotos: [photoIds.product], processClip, fingerprint }));
      accepted = res.statusCode === 202;
    } finally {
      const cleanup = [...files.map(file => file.path), ...(accepted ? [] : created)];
      await Promise.all(cleanup.map(path => rm(path, { force: true })));
    }
  });
}

module.exports = { registerTemplateReels };

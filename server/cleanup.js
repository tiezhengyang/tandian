const { readdir, rm, stat } = require('node:fs/promises');
const { join } = require('node:path');

const SCRATCH_PREFIXES = ['clip-', 'voice-'];
const SCRATCH_NAMES = new Set([
  'avatar.mp4',
  'portrait.jpg',
  'clips.txt',
  'preview-label.ass',
  'apimart-label.ass',
  'apimart-reference.jpg',
  'apimart-source.mp4',
  'output.partial.mp4',
]);

function isScratchFile(name) {
  return SCRATCH_NAMES.has(name) || SCRATCH_PREFIXES.some(prefix => name.startsWith(prefix));
}

/**
 * Remove intermediate FFmpeg/TTS/reference scratch files inside a finished job directory.
 * Keeps `output.mp4`, `preview.webm`, and `poster.jpg` intact unless `keepOutputs` is false.
 */
async function cleanupJobScratch(jobDir, { keepOutputs = true } = {}) {
  let entries;
  try {
    entries = await readdir(jobDir);
  } catch (error) {
    if (error?.code === 'ENOENT') return 0;
    throw error;
  }
  let removed = 0;
  for (const name of entries) {
    if (!isScratchFile(name) && keepOutputs) continue;
    if (keepOutputs === false || isScratchFile(name)) {
      await rm(join(jobDir, name), { force: true }).catch(() => {});
      removed += 1;
    }
  }
  return removed;
}

/**
 * Periodic garbage collector for expired deleted jobs, unreferenced archived assets,
 * and orphaned multer upload scratch files.
 */
async function runMediaCleanup({ db, jobsDir, uploadsDir, retentionMs = 7 * 86400 * 1000, now = Date.now() }) {
  const cutoff = now - retentionMs;
  const stats = { deletedJobsRemoved: 0, archivedAssetsRemoved: 0, orphanUploadsRemoved: 0 };

  // 1. Remove disk directories of soft-deleted jobs past retention window (scan disk to avoid LIMIT starvation).
  const jobDeletedStmt = db.prepare('SELECT deleted_at FROM jobs WHERE id = ?');
  let jobEntries = [];
  try {
    jobEntries = await readdir(jobsDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  for (const entry of jobEntries) {
    if (!entry.isDirectory()) continue;
    const row = jobDeletedStmt.get(entry.name);
    if (row?.deleted_at != null && row.deleted_at < cutoff) {
      await rm(join(jobsDir, entry.name), { recursive: true, force: true }).catch(() => {});
      stats.deletedJobsRemoved += 1;
    }
  }

  // 2. Collect all asset/processClip IDs referenced by active (non-deleted, non-failed) jobs.
  const activeInputs = db.prepare("SELECT input FROM jobs WHERE deleted_at IS NULL AND state != 'FAILED'").all();
  const referenced = new Set();
  const activeProcessClips = new Set();
  for (const row of activeInputs) {
    try {
      const parsed = JSON.parse(row.input);
      for (const id of [
        ...(parsed.environment || []),
        ...(parsed.productPhotos || []),
        ...(parsed.photos || []),
        ...(parsed.interior || []),
      ]) {
        if (id) referenced.add(id);
      }
      if (parsed.avatar?.asset) referenced.add(parsed.avatar.asset);
      if (parsed.processClip) activeProcessClips.add(parsed.processClip);
    } catch {}
  }

  // 3. Clean expired archived/untracked .jpg assets and orphaned temp uploads (> 24h) in uploadsDir.
  const assetStmt = db.prepare('SELECT kind, created FROM assets WHERE id = ?');
  const tempCutoff = now - Math.min(retentionMs, 24 * 3600 * 1000);
  let uploadFiles = [];
  try {
    uploadFiles = await readdir(uploadsDir);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  for (const name of uploadFiles) {
    const fullPath = join(uploadsDir, name);
    if (name.endsWith('.jpg') && !name.endsWith('.image')) {
      const id = name.slice(0, -4);
      if (referenced.has(id)) continue;
      const asset = assetStmt.get(id);
      if (asset) {
        if (asset.kind === 'archived' && asset.created < cutoff) {
          await rm(fullPath, { force: true }).catch(() => {});
          stats.archivedAssetsRemoved += 1;
        }
        continue;
      }
      try {
        const info = await stat(fullPath);
        if (info.isFile() && info.mtimeMs < cutoff) {
          await rm(fullPath, { force: true }).catch(() => {});
          stats.archivedAssetsRemoved += 1;
        }
      } catch {}
      continue;
    }
    if (name.endsWith('.mp4') && activeProcessClips.has(name.slice(0, -4))) continue;
    try {
      const info = await stat(fullPath);
      if (info.isFile() && info.mtimeMs < tempCutoff) {
        await rm(fullPath, { force: true });
        stats.orphanUploadsRemoved += 1;
      }
    } catch {}
  }

  return stats;
}

module.exports = { cleanupJobScratch, runMediaCleanup };

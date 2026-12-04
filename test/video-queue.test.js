const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { copyFile, mkdir, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

test('a waiting cloud task leaves room for another owner and survives restart without resubmission', { timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-video-queue-'));
  const settings = {
    APP_MODE: 'android', DATA_DIR: dir, SESSION_SECRET: 'temporary-session-only-for-queue-test',
    PUBLIC_BASE_URL: 'https://queue-test.invalid', ANDROID_ACCESS_CODE: 'temporary-queue-code',
    APIMART_VIDEO_ENABLED: '1', APIMART_API_KEY: 'mock-no-network', APIMART_VIDEO_SECONDS: '4', VIDEO_JOB_CONCURRENCY: '2',
  };
  Object.assign(process.env, settings);
  const config = require('../server/config');
  const { db } = require('../server/db');
  const media = require('../server/render');
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const clip = join(dir, 'source.mp4');
  execFileSync(config.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=320x560:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000', '-t', '4', '-c:v', 'libx264',
    '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
  await mkdir(media.uploadsDir);
  await copyFile('miniprogram/assets/guide-1.jpg', media.assetsPath('environment'));
  await copyFile('miniprogram/assets/guide-2.jpg', media.assetsPath('product'));

  const firstPoll = Promise.withResolvers();
  const firstResult = Promise.withResolvers();
  const retryScheduled = Promise.withResolvers();
  const originalTimer = global.setTimeout;
  t.mock.method(global, 'setTimeout', (callback, ms, ...args) => {
    if (ms !== 60000) return originalTimer(callback, ms, ...args);
    retryScheduled.resolve(callback);
    return { unref() {} };
  });
  const polled = [];
  t.mock.method(config.apimart, 'upload', async () => 'https://queue-test.invalid/reference.jpg');
  const submit = t.mock.method(config.apimart, 'submit', async () => 'new-task');
  t.mock.method(config.apimart, 'wait', async id => {
    polled.push(id);
    if (id === 'old-task' && polled.length === 1) {
      firstPoll.resolve();
      await firstResult.promise;
      throw Object.assign(new Error('still processing'), { code: 'APIMART_TASK_PENDING' });
    }
    return 'https://queue-test.invalid/clip.mp4';
  });
  t.mock.method(config.apimart, 'download', async (_url, destination) => copyFile(clip, destination));

  const input = JSON.stringify({ provider: 'apimart', facts: { shop: 'Shop', dish: 'Dish' }, lines: ['Welcome', '', ''],
    environment: ['environment'], productPhotos: ['product'], avatar: { preset: 'host-lin' }, cloudMediaConsent: true });
  const insert = db.prepare('INSERT INTO jobs (id,owner,request,input,state,created,updated,provider_id) VALUES (?,?,?,?,?,?,?,?)');
  insert.run('first', 'alice', 'first', input, 'AVATAR', 1, 1, 'apimart:old-task');
  insert.run('second', 'bob', 'second', input, 'QUEUED', 2, 2, null);
  insert.run('unknown', 'alice', 'unknown', input, 'AVATAR', 3, 3, 'submitting');
  const read = db.prepare('SELECT state,provider_id,error FROM jobs WHERE id=?');
  async function finished(id) {
    for (let attempt = 0; attempt < 85; attempt++) {
      const row = read.get(id);
      if (['READY', 'FAILED'].includes(row.state)) return row;
      await delay(100);
    }
    throw new Error('Job did not finish: ' + id);
  }

  media.resume();
  assert.equal(read.get('unknown').state, 'FAILED');
  const drain = media.drain();
  try {
    await firstPoll.promise;
    const second = await finished('second');
    assert.equal(second.state, 'READY', second.error);
    assert.equal(second.provider_id, 'apimart:new-task');
    assert.equal(read.get('first').state, 'AVATAR');
    assert.equal(submit.mock.callCount(), 1);
    assert.deepEqual(polled, ['old-task', 'new-task']);
  } finally {
    firstResult.resolve();
    await drain;
  }
  const retry = await retryScheduled.promise;
  assert.equal(read.get('first').state, 'AVATAR');
  assert.equal(read.get('first').provider_id, 'apimart:old-task');
  await retry();
  const first = await finished('first');
  assert.equal(first.state, 'READY', first.error);
  assert.equal(first.provider_id, 'apimart:old-task');
  assert.deepEqual(polled, ['old-task', 'new-task', 'old-task']);
  assert.equal(submit.mock.callCount(), 1);
  const legacySize = execFileSync(config.ffprobe, ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height', '-of', 'csv=p=0', join(media.jobPath('first'), 'output.mp4')], { encoding: 'utf8' });
  assert.equal(legacySize.trim(), '720,1280');
});

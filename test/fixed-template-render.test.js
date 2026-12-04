const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdtemp, mkdir, rm, access, readFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');

test('fixed template cuts merchant stills and real process footage at the exact frames and preserves its music', { timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-template-'));
  Object.assign(process.env, { APP_MODE: 'android', DATA_DIR: dir, SESSION_SECRET: 'isolated-test-session-for-local-templates',
    PUBLIC_BASE_URL: 'https://template-test.invalid', ANDROID_ACCESS_CODE: 'local-template-test',
    APIMART_VIDEO_ENABLED: '0', APIMART_CREATIVE_ENABLED: '0' });
  const config = require('../server/config');
  const { db } = require('../server/db');
  const media = require('../server/render');
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); });
  const requests = t.mock.method(global, 'fetch', () => { throw new Error('Unexpected upstream request'); });
  const ff = args => execFileSync(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args]);
  const probe = path => JSON.parse(execFileSync(config.ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path]));
  const audioHash = path => ff(['-i', path, '-map', '0:a:0', '-c:a', 'copy', '-f', 'hash', '-']).toString().trim();
  await mkdir(media.uploadsDir);
  const environment = randomUUID(), product = randomUUID(), processClip = randomUUID(), shortClip = randomUUID();
  for (const [id, color] of [[environment, 'red'], [product, 'blue']]) {
    ff(['-f', 'lavfi', '-i', `color=c=${color}:s=320x240`, '-frames:v', '1', media.assetsPath(id)]);
  }
  // Two unmistakable scenes in the merchant's video prove motion survives the replacement.
  const clip = join(media.uploadsDir, processClip + '.mp4');
  const landscape = join(dir, 'camera.mp4');
  ff(['-f', 'lavfi', '-i', 'color=c=lime:s=320x240:r=30:d=1.6', '-f', 'lavfi', '-i', 'color=c=magenta:s=320x240:r=30:d=1.6',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0,drawbox=x=0:y=0:w=iw:h=ih/3:color=yellow:t=fill[v]',
    '-map', '[v]', '-c:v', 'libx264', '-threads', '1', landscape]);
  ff(['-display_rotation:v:0', '90', '-i', landscape, '-c', 'copy', clip]);
  ff(['-i', clip, '-t', '2', '-c:v', 'libx264', '-threads', '1', join(media.uploadsDir, shortClip + '.mp4')]);
  const remix = require('../server/templates').findTemplate('coffee-counter-v1').remix;
  const base = { provider: 'template', templateId: 'coffee-counter-v1', providerDuration: 8, aspectRatio: '9:16',
    environment: [environment], productPhotos: [product], processClip, remix };
  const insert = db.prepare("INSERT INTO jobs (id,owner,request,input,state,created,updated) VALUES (?,'local',?,?,'QUEUED',1,1)");
  const get = db.prepare('SELECT state,error,provider_id FROM jobs WHERE id=?');
  for (const [name, input] of [['valid', base], ['generated', { ...base, generatedProduct: true }], ['short', { ...base, processClip: shortClip }],
    ['unsafe-media', { ...base, remix: { ...remix, audioFile: '../outside.m4a' } }],
    ['missing-slot', { ...base, processClip: undefined }]]) {
    insert.run(name, name, JSON.stringify(input));
  }
  await media.drain();
  const job = get.get('valid');
  assert.equal(job.state, 'READY', job.error);
  assert.equal(job.provider_id, null);
  assert.equal(requests.mock.callCount(), 0);
  for (const [name, error] of [['short', /3\.2 秒/], ['unsafe-media', /时间线或配乐配置无效/], ['missing-slot', /实拍素材/]]) {
    assert.equal(get.get(name).state, 'FAILED');
    assert.match(get.get(name).error, error);
    await assert.rejects(access(join(media.jobPath(name), 'output.mp4')));
  }
  const output = join(media.jobPath('valid'), 'output.mp4');
  const info = probe(output);
  const video = info.streams.find(s => s.codec_type === 'video');
  assert.deepEqual([video.width, video.height, video.codec_name, video.nb_frames, video.r_frame_rate], [1080, 1920, 'h264', '240', '30/1']);
  assert.equal(Number(video.duration), 8);
  assert.equal(info.format.tags.AIGC, undefined);
  assert.deepEqual(JSON.parse(info.format.tags.comment), { method: 'template-edit', templateId: 'coffee-counter-v1', version: 1, jobId: 'valid' });
  await assert.rejects(access(join(media.jobPath('valid'), 'template.ass')));
  assert.equal(get.get('generated').state, 'READY', get.get('generated').error);
  const marked = probe(join(media.jobPath('generated'), 'output.mp4'));
  assert.equal(JSON.parse(marked.format.tags.AIGC).AIGC.ProduceID, 'generated');
  const captions = await readFile(join(media.jobPath('generated'), 'template.ass'), 'utf8');
  assert.deepEqual(captions.split('\n').filter(line => line.startsWith('Dialogue:')),
    ['Dialogue: 1,0:00:05.60,0:00:08.00,Mark,,0,0,0,,AI 商品示意']);
  assert.equal(audioHash(output), audioHash(resolve('server/template-media', remix.audioFile)));
  // The top band of the process input moves to the side once the camera rotation has been honored.
  const pixels = ff(['-i', output, '-vf', 'crop=80:80:(iw-80)/2:ih/12,scale=1:1', '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
  assert.equal(pixels.length, 240 * 3);
  for (let frame = 0; frame < 240; frame++) {
    const expected = frame < 72 ? [255, 0, 0] : frame < 120 ? [0, 255, 0] : frame < 168 ? [255, 0, 255] : [0, 0, 255];
    const rgb = pixels.subarray(frame * 3, frame * 3 + 3);
    assert.ok(expected.every((target, i) => Math.abs(rgb[i] - target) < 25), `frame ${frame}: ${Array.from(rgb)}`);
  }

  await t.test('restaurant preserves the four frame ranges, action, soundtrack and conditional credits', async () => {
    const plan = require('../server/templates').findTemplate('restaurant-visit-v1').remix;
    const entryId = randomUUID(), interiorId = randomUUID(), actionId = randomUUID();
    // Symmetric markers let us measure the center and zoom of both moving photos after encoding.
    for (const [id, color, marker] of [[entryId, 'red', 'white'], [interiorId, 'yellow', 'black']]) {
      const marks = [[160, 470], [360, 470], [260, 320], [260, 620]].map(([x, y]) =>
        `drawbox=x=${x}:y=${y}:w=20:h=20:color=${marker}:t=fill`).join(',');
      ff(['-f', 'lavfi', '-i', `color=c=${color}:s=540x960`, '-vf', marks, '-frames:v', '1', media.assetsPath(id)]);
    }
    ff(['-f', 'lavfi', '-i', 'color=c=lime:s=320x240:r=30:d=2.7', '-f', 'lavfi', '-i', 'color=c=magenta:s=320x240:r=30:d=2.7',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-c:v', 'libx264', '-threads', '1', join(media.uploadsDir, actionId + '.mp4')]);
    const input = { ...base, templateId: 'restaurant-visit-v1', remix: plan, providerDuration: 15,
      environment: [entryId], interior: [interiorId], processClip: actionId };
    insert.run('restaurant', 'restaurant', JSON.stringify(input));
    insert.run('no-interior', 'no-interior', JSON.stringify({ ...input, interior: [] }));
    await media.drain();
    assert.equal(get.get('no-interior').state, 'FAILED');
    assert.match(get.get('no-interior').error, /实拍素材/);
    assert.equal(get.get('restaurant').state, 'READY', get.get('restaurant').error);
    assert.equal(requests.mock.callCount(), 0);
    const output = join(media.jobPath('restaurant'), 'output.mp4');
    const info = probe(output);
    assert.equal(Number(info.format.duration), 15);
    assert.equal(info.format.tags.AIGC, undefined);
    assert.ok(plan.outputCredits);
    assert.equal(JSON.parse(info.format.tags.comment).credits, plan.outputCredits);
    assert.equal(audioHash(output), audioHash(resolve('server/template-media', plan.audioFile)));
    const pixels = ff(['-i', output, '-vf', 'crop=80:80,scale=1:1', '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
    assert.equal(pixels.length, 450 * 3);
    const segments = [[105, [255, 0, 0]], [210, [255, 255, 0]], [291, [0, 255, 0]], [372, [255, 0, 255]], [450, [0, 0, 255]]];
    for (let frame = 0; frame < 450; frame++) {
      const [, expected] = segments.find(([end]) => frame < end);
      const rgb = pixels.subarray(frame * 3, frame * 3 + 3);
      assert.ok(expected.every((target, i) => Math.abs(rgb[i] - target) < 25), `frame ${frame}: ${Array.from(rgb)}`);
    }

    for (const [length, filter] of [[1080, 'crop=1080:2:0:960,scale=1080:1'], [1920, 'crop=2:1920:540:0,scale=1:1920']]) {
      const samples = ff(['-i', output, '-vf', filter, '-frames:v', '210', '-an', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']);
      function centroid(line, start, end) {
        let mass = 0, moment = 0;
        for (let i = start; i < end; i++) {
          const weight = Math.max(0, Math.abs(line[i] - line[0]) - 4);
          moment += i * weight;
          mass += weight;
        }
        assert.ok(mass > 0, 'missing registration marker');
        return moment / mass;
      }
      for (const [start, factor] of [[0, 1.08], [105, 1 / 1.08]]) {
        let firstSpan, lastSpan, previousCenter;
        for (let frame = start; frame < start + 105; frame++) {
          const line = samples.subarray(frame * length, (frame + 1) * length);
          const a = centroid(line, 0, length / 2), b = centroid(line, length / 2, length);
          const center = (a + b) / 2;
          if (previousCenter !== undefined) assert.ok(Math.abs(center - previousCenter) < 0.25, `center jumped at frame ${frame}: ${previousCenter} to ${center}`);
          previousCenter = center;
          lastSpan = b - a;
          if (frame === start) firstSpan = lastSpan;
        }
        assert.ok(Math.abs(lastSpan / firstSpan - factor) < 0.003, `zoom factor ${lastSpan / firstSpan}, expected ${factor}`);
      }
    }
  });

  await t.test('presenter audio remains synchronized and runs through both photo cutaways', async () => {
    const id = randomUUID(), source = join(media.uploadsDir, id + '.mp4');
    // Three tones distinguish the spoken section from both photo cutaways.
    ff(['-f', 'lavfi', '-i', 'color=c=lime:s=160x240:r=30:d=15',
      '-f', 'lavfi', '-i', 'sine=frequency=350:duration=8',
      '-f', 'lavfi', '-i', 'sine=frequency=550:duration=3',
      '-f', 'lavfi', '-i', 'sine=frequency=750:duration=4',
      '-filter_complex', '[1:a][2:a][3:a]concat=n=3:v=0:a=1[a]', '-map', '0:v', '-map', '[a]',
      '-c:v', 'libx264', '-threads', '1', '-c:a', 'aac', source]);
    const plan = require('../server/templates').findTemplate('food-host-guide-v1').remix;
    insert.run('host', 'host', JSON.stringify({ ...base, templateId: 'food-host-guide-v1', remix: plan, processClip: id, providerDuration: 15 }));
    await media.drain();
    assert.equal(get.get('host').state, 'READY', get.get('host').error);
    const output = join(media.jobPath('host'), 'output.mp4');
    const audio = ff(['-i', output, '-vn', '-ar', '8000', '-ac', '1', '-f', 's16le', '-']);
    for (const [start, hz] of [[7, 350], [9, 550], [14, 750]]) {
      let crossings = 0;
      for (let i = start * 8000 + 1; i < start * 8000 + 7900; i++) {
        if (audio.readInt16LE((i - 1) * 2) <= 0 && audio.readInt16LE(i * 2) > 0) crossings++;
      }
      assert.ok(Math.abs(crossings * 8000 / 7900 - hz) < 3, `wrong audio at ${start}s`);
    }
    assert.equal(probe(output).streams.find(s => s.codec_type === 'video').nb_frames, '450');
  });

  await t.test('the process slot interpolates moving 24/25 fps footage and preserves native 30 fps frame timing', async () => {
    for (const rate of [24, 25, 30]) {
      const id = randomUUID();
      // The 30 fps file intentionally holds each frame twice. Its source cadence should survive the edit.
      ff(['-f', 'lavfi', '-i', `testsrc2=s=180x320:r=${rate === 30 ? 15 : rate}`,
        '-vf', `fps=${rate}`, '-t', '3.4', '-c:v', 'libx264', '-threads', '1', join(media.uploadsDir, id + '.mp4')]);
      insert.run('phone-' + rate, 'phone-' + rate, JSON.stringify({ ...base, processClip: id }));
    }
    await media.drain();
    for (const rate of [24, 25, 30]) {
      const jobId = 'phone-' + rate;
      assert.equal(get.get(jobId).state, 'READY', get.get(jobId).error);
      const pixels = ff(['-i', join(media.jobPath(jobId), 'output.mp4'), '-fps_mode', 'passthrough', '-vf', 'trim=start_frame=72:end_frame=168,setpts=PTS-STARTPTS,scale=64:100',
        '-an', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']);
      const area = 64 * 100;
      assert.equal(pixels.length, area * 96);
      let repeats = 0;
      for (let frame = 2; frame < 94; frame++) {
        const offset = area * frame;
        let difference = 0;
        for (let i = 0; i < area; i++) difference += Math.abs(pixels[offset + i] - pixels[offset + i - area]);
        if (difference / area < 0.22) repeats++;
      }
      assert.ok(rate === 30 ? repeats >= 38 : repeats <= 1, `${rate} fps source produced ${repeats} near-repeats`);
    }
  });
});

// The form check intercepts every API write. A separate opt-in check renders one job on an isolated preview.
const test = require('node:test');
const assert = require('node:assert/strict');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright-core');

test('presenter studio uses current shop, photos, presenter and copy, and keeps source-voice editing available', { timeout:90000 }, async t => {
  const origin = process.env.STELLAR_HOST_PREVIEW_URL || 'http://127.0.0.1:8791';
  assert.match(origin, /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1280,height:800}, serviceWorkers:'block'});
  const tab = await context.newPage();
  const uploads = [], aiUploads = [], unexpected = [];
  await context.addInitScript(() => {
    if (!localStorage.getItem('stellar-android-workspace-v1')) localStorage.setItem('stellar-android-workspace-v1', JSON.stringify({
      settings:{ templateId:'food-host-guide-v1' }, store:{name:'档案中的店',address:'档案地址',intro:'档案介绍'},
      activeStoreId:'qa-store', storePresets:[{id:'qa-store',name:'档案中的店',address:'档案地址',intro:'档案介绍',environmentIds:[]}],
      products:[{id:'qa-product',storeId:'qa-store',name:'档案菜品',detail:'档案卖点',photos:[]}],
      draft:{productId:'qa-product',storyboard:'开场｜口播「旧店历史草稿」'},
    }));
  });
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === origin) {
      if (req.method() === 'GET' || req.method() === 'HEAD') return route.continue();
      if (req.method() === 'POST' && url.pathname === '/api/session') return route.fulfill({json:{mode:'preview',token:'isolated-form-check'}});
      if (req.method() === 'POST' && url.pathname === '/api/android/reels') {
        const form = await new Response(req.postDataBuffer(), {headers:{'Content-Type':req.headers()['content-type']}}).formData();
        aiUploads.push({manifest:JSON.parse(form.get('manifest')), photos:await Promise.all(form.getAll('image').map(async photo =>
          Buffer.from(await photo.arrayBuffer()).toString('base64')))});
        return route.fulfill({status:503,json:{message:'已核对本次制作资料。'}});
      }
      if (req.method() === 'POST' && url.pathname === '/api/template-reels') {
        const form = await new Response(req.postDataBuffer(), {headers:{'Content-Type':req.headers()['content-type']}}).formData();
        uploads.push({manifest:JSON.parse(form.get('manifest')), files:form.getAll('image').map(file => file.name),
          key:req.headers()['idempotency-key']});
        return route.fulfill({status:503,json:{message:'已检查表单；本次验收不创建作品。'}});
      }
    }
    unexpected.push([req.method(), url.pathname]);
    return route.abort();
  });
  await tab.goto(origin + '/sim');
  const page = await (await tab.locator('#phone-frame').elementHandle()).contentFrame();
  const host = await page.evaluate(async () => {
    const catalog = await window.StellarAndroid.request('/studio');
    return catalog.templates.find(item => item.id === 'food-host-guide-v1');
  });
  assert.ok(host, 'The local catalog is missing food-host-guide-v1.');
  assert.deepEqual([host.fixedRemix.audioSource, host.fixedRemix.duration, host.fixedRemix.processSeconds], ['process',15,15]);
  await page.locator('#resume-draft').click();
  await page.locator('#quick-studio').waitFor({state:'visible'});
  assert.equal(await page.locator('#quick-generate').innerText(),'生成本地试剪');
  assert.equal(await page.locator('#quick-copy-input').inputValue(),'');
  assert.equal(await page.locator('#fixed-remix').isVisible(), false);
  await page.locator('#nav-templates').click();
  await page.getByRole('button',{name:'使用模板 · ' + host.name}).click();
  assert.equal(await page.locator('#quick-studio').isVisible(), true);
  await page.locator('#nav-templates').click();
  await page.getByRole('button',{name:'播放 · 咖啡吧台三镜复刻'}).click();
  await page.waitForFunction(() => document.getElementById('template-preview').currentTime > 0.1);
  assert.equal(await page.locator('#template-preview').evaluate(clip => clip.muted), true);
  await page.locator('#close-template').click();
  await page.getByRole('button',{name:'播放 · ' + host.name}).click();
  await page.waitForFunction(() => {
    const clip = document.getElementById('template-preview');
    return !clip.muted && clip.currentTime > 0.25 && clip.webkitAudioDecodedByteCount > 0;
  });
  await page.locator('#use-preview').click();
  await page.locator('#quick-studio').waitFor({state:'visible'});
  assert.match(await page.locator('#quick-template-meta').innerText(), /15 秒 · 9:16.*0–8 秒人物讲解.*8–11 秒门店环境.*11–15 秒产品展示/);
  assert.equal(await page.locator('[data-quick-ratio="16:9"]').isVisible(), false);
  assert.equal(await page.locator('[data-avatar-choice="none"]').count(), 0);
  const root = resolve(__dirname,'../..');
  if (await page.locator('#quick-shop-name').evaluate(input => input.closest('.studio-card').classList.contains('is-collapsed'))) {
    await page.locator('[data-collapse-card="quick-info-card"]').click();
  }
  await page.locator('#quick-shop-name').fill('本次门店');
  await page.locator('#quick-dish-name').fill('本次产品');
  const detail = '小火慢烤，保留原味。'.repeat(10);
  await page.locator('#quick-idea').fill(detail);
  const referencePhotos = [1,2].map(i => join(root,`miniprogram/assets/guide-${i}.jpg`));
  await page.locator('#environment-files').setInputFiles(referencePhotos);
  await page.waitForFunction(() => document.querySelector('#quick-env-photo')?.options.length === 3 && !document.querySelector('#quick-generate').disabled);
  await page.locator('#product-files').setInputFiles(referencePhotos[1]);
  await page.waitForFunction(() => document.querySelector('#quick-prod-strip img') && !document.querySelector('#quick-generate').disabled);
  await page.locator('#quick-generate').click();
  assert.match(await page.locator('#message').innerText(), /选定.*环境照/);
  await page.locator('#quick-env-photo').selectOption({index:2});
  await page.locator('#quick-generate').click();
  assert.match(await page.locator('#message').innerText(), /选择出镜人物/);
  const avatars = page.locator('#quick-avatar-list button[role="radio"]');
  await avatars.nth(0).click();
  await page.locator('#quick-copy-input').fill('这是第一位讲解人的稿。');
  await avatars.nth(1).click();
  assert.equal(await page.locator('#quick-copy-input').inputValue(),'');
  await page.locator('#quick-rewrite-script').click();
  await page.waitForFunction(() => document.getElementById('quick-copy-input').value.length > 0);
  const rewrite = await page.locator('#quick-copy-input').inputValue();
  assert.ok(rewrite.includes('本次门店') && rewrite.includes('本次产品'));
  await page.locator('#quick-shop-name').fill('第二家店');
  assert.equal(await page.locator('#quick-copy-input').inputValue(),'');
  await page.locator('#quick-generate').click();
  await page.getByText('已核对本次制作资料。').waitFor({state:'visible'});
  assert.equal(aiUploads.length,1);
  const first = aiUploads[0];
  assert.deepEqual([first.manifest.templateId,first.manifest.shop,first.manifest.dish,first.manifest.detail,first.manifest.aspectRatio],
    [host.id,'第二家店','本次产品',detail,'9:16']);
  assert.ok(!first.manifest.address && !first.manifest.intro);
  const archives = await page.evaluate(async () => {
    const catalog = await window.StellarAndroid.request('/studio');
    return [catalog.store,catalog.products.find(p => p.id === 'qa-product')];
  });
  assert.deepEqual(archives[0],{name:'档案中的店',address:'档案地址',intro:'档案介绍'});
  assert.deepEqual([archives[1].name,archives[1].detail],['档案菜品','档案卖点']);
  assert.ok(first.manifest.preset && !first.manifest.presenterCopy && !first.manifest.storyboard);
  assert.equal(first.photos.length,2);
  assert.equal(first.photos[0],first.photos[1],'the selected second environment photo must match the uploaded product photo');
  await page.locator('#quick-env-photo').selectOption({index:1});
  await page.locator('#quick-copy-input').fill('今天在第二家店，看看本次产品。');
  await page.locator('#quick-generate').click();
  await page.getByText('已核对本次制作资料。').waitFor({state:'visible'});
  assert.equal(aiUploads.length,2);
  assert.equal(aiUploads[1].manifest.presenterCopy,'今天在第二家店，看看本次产品。');
  assert.notEqual(aiUploads[1].photos[0],first.photos[0]);
  assert.equal(aiUploads[1].photos[1],first.photos[1]);
  await page.locator('#quick-use-footage').click();
  const rows = page.locator('#fixed-slots input');
  assert.deepEqual(await rows.evaluateAll(inputs => inputs.map(input => input.id)), ['fixed-process','fixed-environment','fixed-product']);
  assert.match(await page.locator('#fixed-description').innerText(), /讲解原声/);
  assert.match(await page.locator('#fixed-process').locator('xpath=ancestor::label').innerText(), /画面 0–8 秒[\s\S]*15 秒[\s\S]*人声/);
  assert.match(await page.locator('#fixed-environment').locator('xpath=ancestor::label').innerText(), /画面 8–11 秒/);
  assert.match(await page.locator('#fixed-product').locator('xpath=ancestor::label').innerText(), /画面 11–15 秒/);
  assert.equal(await page.locator('#fixed-submit').isDisabled(), true);
  if (host.fixedRemix.exampleMedia) {
    const credit = host.fixedRemix.exampleAttribution;
    assert.ok((await page.locator('#fixed-example-credit').innerText()).includes(credit.author));
    assert.equal(await page.locator('#fixed-example-credit a').first().getAttribute('href'), credit.source);
    assert.ok(Object.values(host.fixedRemix.exampleMedia).every(url => new URL(url,origin).origin === origin));
    await page.locator('#fixed-use-examples').click();
  } else {
    for (const [kind,file] of [['process',join(root,'server/template-media/food-host-guide-v1.mp4')],
      ['environment',join(root,'miniprogram/assets/guide-1.jpg')], ['product',join(root,'miniprogram/assets/guide-2.jpg')]]) {
      await page.waitForFunction(id => !document.getElementById(id).disabled,'fixed-' + kind);
      await page.locator('#fixed-' + kind).setInputFiles(file);
      await page.waitForFunction(id => document.getElementById(id).closest('.fixed-slot').querySelector('img,video').getAttribute('src'),'fixed-' + kind);
    }
  }
  await page.waitForFunction(() => !document.getElementById('fixed-submit').disabled);
  await page.locator('#fixed-submit').click();
  await page.getByText('已检查表单；本次验收不创建作品。').waitFor({state:'visible'});
  assert.equal(uploads.length,1);
  const {key, manifest, files} = uploads[0];
  assert.match(key, /^[a-f0-9-]{36}$/);
  assert.deepEqual([manifest.templateId,manifest.environmentCount,manifest.productCount,manifest.processClip,manifest.avatarMode],
    ['food-host-guide-v1',1,1,true,'none']);
  assert.deepEqual(files,['environment.jpg','product.jpg','process.mp4']);
  await page.locator('#fixed-back-to-studio').click();
  assert.equal(await page.locator('#quick-studio').isVisible(), true);
  await page.goto(page.url());
  await page.locator('#resume-draft').click();
  assert.equal(await page.locator('#quick-copy-input').inputValue(),'今天在第二家店，看看本次产品。');

  const others = await page.evaluate(async () => (await window.StellarAndroid.request('/studio')).templates
    .filter(item => !item.presenterRemix).map(item => ({id:item.id,name:item.name,plan:item.aiRemix,fixed:Boolean(item.fixedRemix)})));
  for (const template of others) {
    await page.locator('#nav-templates').click();
    await page.getByRole('button',{name:'使用模板 · ' + template.name,exact:true}).click();
    assert.equal(await page.locator('#quick-studio').isVisible(), true);
    assert.equal(await page.locator('#quick-use-footage').isVisible(), template.fixed);
    await page.locator('[data-avatar-choice="none"]').click();
    assert.equal(await page.locator('#quick-copy-input').inputValue(),'');
    if (template.plan) {
      const meta = await page.locator('#quick-template-meta').innerText();
      assert.ok(meta.includes(template.plan.duration + ' 秒 · ' + template.plan.aspectRatio));
      for (const shot of template.plan.shots) assert.ok(meta.includes(`${shot.start}–${shot.end} 秒`));
    }
    const before = aiUploads.length;
    await page.locator('#quick-generate').click();
    await page.getByText('已核对本次制作资料。').waitFor({state:'visible'});
    assert.equal(aiUploads.length,before + 1);
    const {manifest,photos} = aiUploads.at(-1);
    assert.equal(manifest.templateId, template.id);
    assert.equal(manifest.avatarMode,'none');
    assert.equal(manifest.shop,'第二家店');
    assert.equal(manifest.dish,'本次产品');
    assert.ok(!manifest.templateCopy && !manifest.storyboard);
    assert.deepEqual(photos,aiUploads[1].photos);
  }
  await page.locator('#nav-templates').click();
  await page.getByRole('button',{name:'使用模板 · ' + host.name}).click();
  await page.locator('#quick-upload-portrait').click();
  await page.locator('#sheet-host-file').setInputFiles(referencePhotos[0]);
  await page.locator('#hosts-use-selected').click();
  await page.locator('#quick-consent-field').waitFor({state:'visible'});
  await page.locator('#quick-generate').click();
  assert.match(await page.locator('#message').innerText(), /肖像授权/);
  await page.locator('#quick-portrait-consent').check();
  const beforePortrait = aiUploads.length;
  await page.locator('#quick-generate').click();
  await page.getByText('已核对本次制作资料。').waitFor({state:'visible'});
  assert.equal(aiUploads.length,beforePortrait + 1);
  assert.equal(aiUploads.at(-1).manifest.portraitConsent,true);
  assert.ok(!aiUploads.at(-1).manifest.preset);
  assert.equal(aiUploads.at(-1).photos.length,3);
  assert.deepEqual(unexpected,[]);
});

const renderOrigin = process.env.STELLAR_TEMPLATE_RENDER_URL;
test('empty copy produces a local file that reopens and plays from Works', {skip:!renderOrigin, timeout:120000}, async t => {
  const url = new URL(renderOrigin);
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal(url.protocol,'http:');
  assert.ok(url.port && !['8790','8791'].includes(url.port), 'Use a dedicated development server');
  const health = await (await fetch(url.origin + '/api/health')).json();
  assert.equal(health.mode,'preview');
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:412,height:915},serviceWorkers:'block'});
  let submits = 0;
  await page.route('**/*', route => {
    const req = route.request(), target = new URL(req.url());
    if (target.origin !== url.origin) return route.abort();
    if (req.method() === 'POST' && target.pathname === '/api/android/reels') submits++;
    return route.continue();
  });
  await page.goto(url.origin);
  await page.getByRole('button',{name:'使用模板 · 博主出镜讲解'}).click();
  await page.locator('#quick-shop-name').fill('试剪小店');
  await page.locator('#quick-dish-name').fill('烤豆花');
  await page.locator('#quick-idea').fill('小火慢烤');
  const photos = resolve(__dirname,'../../miniprogram/assets');
  await page.locator('#environment-files').setInputFiles(join(photos,'guide-1.jpg'));
  await page.waitForFunction(() => document.querySelector('#quick-env-strip img') && !document.querySelector('#quick-generate').disabled);
  await page.locator('#product-files').setInputFiles(join(photos,'guide-2.jpg'));
  await page.waitForFunction(() => document.querySelector('#quick-prod-strip img') && !document.querySelector('#quick-generate').disabled);
  await page.locator('#quick-avatar-list [role="radio"]').first().click();
  assert.equal(await page.locator('#quick-copy-input').inputValue(),'');
  await page.getByRole('button',{name:'生成本地试剪'}).click();
  await page.locator('#result:not([hidden])').waitFor({timeout:75000});
  const job = await page.evaluate(async () => (await window.StellarAndroid.request('/jobs'))[0]);
  assert.equal(job.generationKind,'presenter-preview');
  assert.equal(job.state,'READY');
  assert.ok(job.templateCopy.includes('试剪小店') && job.templateCopy.includes('烤豆花'),job.templateCopy);
  assert.equal(submits,1);
  await page.locator('#job-history').click();
  const work = page.locator('.work-card').filter({hasText:'试剪小店'});
  assert.match(await work.innerText(),/本地试剪 · 已完成/);
  await work.click();
  await page.locator('#result:not([hidden])').waitFor();
  assert.match(await page.locator('#status').innerText(), /本地试剪/);
  const player = page.locator('#player');
  await player.evaluate(video => video.play());
  await page.waitForFunction(() => document.getElementById('player').ended,{},{timeout:25000});
  const media = await player.evaluate(video => ({width:video.videoWidth,height:video.videoHeight,duration:video.duration,
    decoded:video.getVideoPlaybackQuality().totalVideoFrames}));
  assert.equal(media.width / media.height,9 / 16);
  assert.equal(media.duration,15);
  assert.ok(media.decoded > 300);
  t.diagnostic(JSON.stringify({id:job.id,copy:job.templateCopy,...media}));
});

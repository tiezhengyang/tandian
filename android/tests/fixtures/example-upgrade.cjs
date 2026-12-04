const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');

function savedDraft(page, seedLegacy = false) {
  return page.evaluate(seed => new Promise((resolve, reject) => {
    const open = indexedDB.open('stellar-fixed-remix', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('drafts', seed ? 'readwrite' : 'readonly');
      const store = tx.objectStore('drafts');
      const request = store.get('restaurant-visit-v1');
      let result;
      request.onsuccess = () => {
        const draft = request.result;
        if (seed) {
          draft.process = {label:'示例素材', file:new Blob(['older bundled example'], {type:'video/mp4'})};
          store.put(draft, 'restaurant-visit-v1');
        }
        result = {key:draft.key, interiorBytes:draft.interior.file.size, processBytes:draft.process.file.size,
          version:draft.process.exampleVersion, userFile:draft.process.file instanceof File};
      };
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), seedLegacy);
}

async function verifyExampleUpgrade(page, template, processFile) {
  const selector = '**/restaurant-visit-example-process.mp4*';
  const legacy = await savedDraft(page, true);
  let attempts = 0;
  await page.route(selector, async route => {
    attempts++;
    return route.fulfill({ status:503, body:'Offline test' });
  });
  await page.reload();
  await page.locator('#nav-create').click();
  await page.locator('#quick-use-footage').click();
  await page.waitForFunction(() => document.getElementById('fixed-example-status').textContent.includes('已保留草稿'));
  assert.ok(attempts > 0);
  assert.equal(await page.locator('#fixed-submit').isDisabled(), true);
  assert.deepEqual(await savedDraft(page), legacy);
  await page.unroute(selector);
  await page.locator('#fixed-use-examples').click();
  await page.waitForFunction(() => !document.getElementById('fixed-submit').disabled);
  const updated = await savedDraft(page);
  assert.equal(updated.version, template.fixedRemix.exampleVersion);
  assert.equal(updated.interiorBytes, legacy.interiorBytes);
  assert.notEqual(updated.key, legacy.key);
  assert.ok(updated.processBytes > legacy.processBytes);

  // Same display label as a legacy example, but chosen by the user in the system picker.
  const video = page.locator('#fixed-process').locator('xpath=ancestor::div[contains(@class,"fixed-slot")]').locator('video');
  const originalPreview = await video.getAttribute('src');
  await page.locator('#fixed-process').setInputFiles({ name:'示例素材', mimeType:'video/mp4', buffer:await readFile(processFile) });
  await page.waitForFunction(before => document.getElementById('fixed-process').closest('.fixed-slot').querySelector('video').src !== before &&
    !document.getElementById('fixed-submit').disabled, originalPreview);
  const custom = await savedDraft(page);
  assert.ok(custom.userFile && !custom.version);
  let fetched = 0;
  const track = req => { if (new URL(req.url()).pathname.endsWith('/restaurant-visit-example-process.mp4')) fetched++; };
  page.on('request', track);
  await page.reload();
  await page.locator('#nav-create').click();
  await page.locator('#quick-use-footage').click();
  await page.waitForFunction(() => !document.getElementById('fixed-submit').disabled);
  page.off('request', track);
  assert.equal(fetched, 0);
  assert.deepEqual(await savedDraft(page), custom);
}
module.exports = { verifyExampleUpgrade };

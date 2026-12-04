// Start npm run dev:phone, then run node --test android/tests/check_wallet_ui.cjs
// with playwright-core and its Chromium install available to this test runner.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

test('reading recharge terms and cancelling place no order; confirming pays the displayed quote once', async t => {
  const preview = 'http://127.0.0.1:' + (process.env.DEV_PHONE_PORT || 8790);
  const quote = { enabled: true, amountFen: 199, termsVersion: 'stellar-recharge-v1' };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === preview && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
  });
  await context.addInitScript(quote => {
    const endpoint = 'https://wallet.example.invalid';
    localStorage.setItem('stellar-android-endpoint-v1', endpoint);
    localStorage.setItem('stellar-android-auth-v1', 'wallet-ui-test');
    const calls = window.walletTestCalls = { orders: [], payments: [] };
    window.StellarNative = {
      setBackend() { return true; },
      payAlipay(orderId, orderStr) { calls.payments.push([orderId, orderStr]); return true; },
    };
    const fetchAsset = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.origin !== endpoint) return fetchAsset(input, init);
      let data;
      if (url.pathname === '/api/android/capabilities') data = { alipayRecharge: quote };
      else if (url.pathname === '/api/android/alipay/wallet') data = { balanceFen: 1000, heldFen: 0, spentFen: 0 };
      else if (url.pathname === '/api/android/alipay/orders' && init?.method === 'POST') {
        calls.orders.push(JSON.parse(init.body));
        data = { orderId: 'mock-order-001', orderStr: 'mock-sdk-order', amountFen: quote.amountFen };
      } else throw new Error('Unexpected wallet request: ' + url.pathname);
      return Promise.resolve(Response.json(data));
    };
  }, quote);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const click = id => page.locator('#' + id).click();
  const agree = page.locator('#account-agree');
  const confirm = page.locator('#terms-confirm-recharge');
  const calls = () => page.evaluate(() => window.walletTestCalls);
  const none = { orders: [], payments: [] };

  await page.goto(preview, { waitUntil: 'domcontentloaded' });
  await click('account-open');
  await page.locator('#account-recharge:enabled').waitFor({ state: 'attached' });
  for (const [sheet, terms] of [
    [null, 'account-jump-terms'], ['open-vip-sheet', 'vip-open-terms'], ['open-credits-sheet', 'wallet-open-terms'],
  ]) {
    if (sheet) await click(sheet);
    await click(terms);
    await agree.check();
    await confirm.click();
    assert.deepEqual(await calls(), none, terms + ' must only record acceptance');
    if (sheet) await click('wallet-sheet-close');
  }

  await click('nav-templates');
  await click('account-open');
  await click('open-credits-sheet');
  const amount = page.locator('#account-payment-amount');
  await amount.waitFor({ state: 'visible' });
  assert.match(await amount.textContent(), /¥1\.99/);
  await click('account-recharge');
  await agree.check();
  await click('terms-dialog-close');
  assert.deepEqual(await calls(), none, 'cancelling consent must leave the wallet untouched');

  await click('account-recharge');
  assert.equal(await agree.isChecked(), false);
  assert.equal(await confirm.isDisabled(), true);
  assert.match(await confirm.textContent(), /¥1\.99/);
  await agree.check();
  await confirm.click();
  await page.waitForFunction(() => window.walletTestCalls.payments.length > 0);
  assert.deepEqual(await calls(), {
    orders: [{ amountFen: quote.amountFen, termsVersion: quote.termsVersion }],
    payments: [['mock-order-001', 'mock-sdk-order']],
  });
});

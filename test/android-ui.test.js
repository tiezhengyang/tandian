const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const exec = promisify(execFile);

// Verify the Android bundle produced by the same asset builder used for the APK.
const python = process.env.PYTHON || 'python';
const ROOT = __dirname;
async function prepareAssets(dir, origin = '') {
  const script = `import sys, pathlib; sys.path.insert(0, str(pathlib.Path(r'${ROOT.replace(/\\/g, '/')}').parent / 'android')); import build; build.prepare_assets(pathlib.Path(r'${dir.replace(/\\/g, '/')}'))`;
  await exec(python, ['-c', script], { cwd: ROOT, env: { ...process.env, STELLAR_ANDROID_BACKEND_URL: origin } });
}

test('Android activation uses the HTTPS service origin supplied at build time', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-android-origin-'));
  try {
    for (const invalid of ['http://studio.example', 'https://studio.example/api', 'https://user@studio.example']) {
      await assert.rejects(prepareAssets(dir, invalid), /STELLAR_ANDROID_BACKEND_URL/);
    }
    await prepareAssets(dir, 'https://studio.example:8443/');
    const page = await readFile(join(dir, 'assets', 'studio', 'index.html'), 'utf8');
    assert.match(page, /name="stellar-service-origin" content="https:\/\/studio\.example:8443"/);
    assert.match(page, /id="auth-service-code"[^>]+type="password"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const REQUIRED_IDS = [
  'nav-templates', 'nav-create', 'nav-history', 'back',
  'tutorial-dialog', 'tutorial-title', 'close-tutorial', 'tutorial-video', 'tutorial-status',
  'material-grid', 'material-empty',
  'templates', 'templates-title', 'template-list',
  'blank-project', 'template-dialog', 'template-preview-title', 'template-preview',
  'close-template', 'use-preview', 'steps', 'active-template', 'store', 'store-form',
  'environment-count', 'environment-film', 'environment-files', 'camera-files',
  'camera', 'album', 'dianping-store', 'save-store', 'products', 'new-product',
  'product-list', 'product-form', 'product-film', 'product-files', 'dianping-dish',
  'product-prompt', 'generate-product', 'save-product', 'avatars', 'host-library-title',
  'host-library', 'host-filters', 'host-list', 'save-avatar', 'language', 'voice',
  'accent', 'accent-note', 'portrait-authorized', 'portrait-file', 'upload-portrait',
  'avatar-prompt', 'generate-avatar', 'save-host', 'continue-host', 'copy', 'idea',
  'script-mode', 'use-original', 'draft', 'lines', 'save-copy', 'continue-copy',
  'make', 'render-form', 'render-summary', 'review-lines', 'video-model',
  'checkout-price', 'add-topic', 'checkout-topic', 'approved', 'render-error',
  'checkout-ready', 'checkout-link', 'save-make', 'render', 'checkout', 'order-amount',
  'order-topic', 'cancel-checkout', 'confirm-checkout', 'history', 'history-list',
  'job', 'job-title', 'status', 'result', 'player', 'poster', 'playback-note',
  'download', 'edit', 'publish', 'copy-topic', 'next', 'waiting', 'message',
  'screenshot-file', 'screenshot-editor', 'screenshot-title', 'screenshot-close',
  'screenshot-picture', 'screenshot-image', 'screenshot-box', 'screenshot-hint',
  'screenshot-options', 'screenshot-adjust', 'screenshot-auth-row',
  'screenshot-authorized', 'screenshot-status', 'screenshot-import',
];

test('Android bundle keeps the mobile template, creation, work and account controls reachable', { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-android-ui-'));
  try {
    await prepareAssets(dir);
    const page = await readFile(join(dir, 'assets', 'studio', 'index.html'), 'utf8');
    const css = await readFile(join(dir, 'assets', 'studio', 'mobile.css'), 'utf8');
    assert.doesNotMatch(page, /name="stellar-service-origin"/);

    // Body class gates the Android-specific stylesheet and layout.
    assert.match(page, /<body class="android-client"/);
    // Android stylesheet is linked from the Android build only.
    assert.match(page, /<link rel="stylesheet" href="\/mobile\.css">/);
    // Shared stylesheet and script order stay intact (screenshot-regions, android-client, studio).
    assert.match(page, /<link rel="stylesheet" href="\/style\.css">/);
    const scriptOrder = [...page.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(match => match[1]);
    assert.deepEqual(scriptOrder, ['/fixed-remix.js', '/screenshot-regions.js', '/android-client.js', '/studio.js']);
    // No Google Fonts (offline WebView) and no viewport-fit=cover / system-bar hiding.
    assert.ok(!page.includes('fonts.google'));
    assert.ok(!page.includes('viewport-fit=cover'));

    // Every original DOM id used by studio.js / android-client.js survives.
    for (const id of REQUIRED_IDS) {
      assert.ok(new RegExp('<[a-z]+[^>]*\\bid="' + id + '"').test(page), 'missing id: ' + id);
    }

    // Steps 1–4 each expose a 视频教程 button; the old 示例图 guide module is gone.
    for (const step of ['1', '2', '3', '4']) {
      assert.match(page, new RegExp('data-tutorial="' + step + '"[^>]*>视频教程<'));
    }
    assert.doesNotMatch(page, /id="guide"/);
    assert.match(page, /<dialog id="tutorial-dialog" aria-labelledby="tutorial-title">/);
    assert.match(page, /<video id="tutorial-video" controls playsinline preload="metadata"><\/video>/);
    // Step 5 reviews the exact 出片素材; × excludes an image from this video only.
    assert.match(page, /<div id="material-grid" class="material-grid"><\/div>/);
    assert.match(page, /<p id="material-empty" class="hint" hidden>/);
    assert.match(page, /出片素材/);

    // Bottom navigation: ids unchanged, moved into a bottom nav with icons + labels.
    const bottomNav = page.match(/<nav id="app-nav"[^>]*>[\s\S]*?<\/nav>/)?.[0];
    assert.ok(bottomNav, 'missing bottom nav');
    for (const id of ['nav-templates', 'nav-create', 'nav-history', 'account-open']) {
      assert.ok(bottomNav.includes('id="' + id + '"'), 'nav button outside bottom nav: ' + id);
    }
    assert.deepEqual([...bottomNav.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map(match => match[1]),
      ['nav-templates', 'nav-create', 'nav-history', 'account-open']);
    assert.match(bottomNav, /aria-label="底部导航"/);
    for (const label of ['模板', '制作', '作品', '我的']) {
      assert.ok(bottomNav.includes(label), 'nav label missing: ' + label);
    }
    assert.match(bottomNav, /<svg/);

    // Samples lead the home screen, with photo and draft entry points.
    assert.match(page, /<div class="template-grid" id="template-list"><\/div>/);
    assert.match(page, /id="templates-title">探店视频模板/);
    assert.match(page, /id="resume-draft"[^>]*hidden>继续上次制作/);
    assert.match(page, /id="blank-project"[^>]*>从照片开始/);
    assert.doesNotMatch(page, /desk-label/);
    assert.match(css, /\.template-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
    assert.match(css, /\.template-card:first-child\s*\{[^}]*grid-column:\s*1 \/ -1/);

    // Create workspace: streamlined presenter strip with none-card, inline all/saved tabs & pure editable copy.
    assert.match(page, /<div id="quick-avatar-list" class="quick-avatar-list"/);
    assert.match(page, /data-host-scope="all"/);
    assert.match(page, /data-host-scope="saved"/);
    assert.match(page, /id="template-fav-filter"/);
    assert.doesNotMatch(page, /id="fav-preview"/);
    assert.match(page, /<textarea id="quick-copy-input"/);
    assert.match(page, /id="quick-pick-preset"/);
    assert.match(page, /<dialog id="quick-preset-dialog"/);
    assert.doesNotMatch(page, /id="quick-avatar-dialog"/);
    assert.doesNotMatch(page, /id="quick-avatar-modes"/);
    assert.doesNotMatch(page, /id="studio-advanced"/);
    assert.match(page, /<nav id="steps" class="overview" aria-label="制作步骤">/);
    assert.match(page, /<progress id="draft-progress" max="4"/);
    assert.match(page, /id="draft-primary"[^>]*disabled/);
    assert.match(page, /id="studio-stage" hidden/);

    assert.match(page, /id="job-history"[\s\S]*id="job-delete"/);
    // History: clear empty state.
    assert.match(page, /<div class="work-grid" id="history-list">/);
    assert.match(page, /id="history-empty"[^>]*hidden/);
    for (const state of ['all', 'processing', 'ready', 'failed']) assert.match(page, new RegExp('data-work-filter="' + state + '"'));

    // CSP allows only self (mobile.css is served from the app bundle).
    assert.match(page, /Content-Security-Policy" content="default-src 'self';/);

    assert.match(page, /<meta name="color-scheme" content="light dark">/);
    assert.match(css, /html\[data-theme="dark"\]\s+\.android-client/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

    assert.match(css, /\.android-client\s+\.app-nav\s*\{[^}]*position:\s*fixed/);
    assert.match(css, /min-height:\s*48px/);
    assert.match(css, /font-size:\s*16px/);
    assert.match(css, /@media\s*\(max-width:\s*340px\)/);
    assert.match(css, /\.android-client\s+#templates\s*\{[^}]*max-width:\s*none/);
    // No Android safe-area math in CSS (native insets handle it).
    assert.ok(!css.includes('viewport-fit'));
    assert.ok(!css.includes('env(safe-area'));
    assert.doesNotMatch(page, /data-screenshot="(?:environment|product)"/);
    assert.match(page, /data-screenshot="avatar"/);
    for (const id of ['camera-files', 'product-camera-files']) assert.match(page, new RegExp(`id="${id}"[^>]*capture="environment"`));
    assert.match(page, /id="product-prompt"[^>]*长沙老字号小炒黄牛肉/);
    assert.match(page, /id="studio-storyboard"/);
    assert.match(page, /id="draft"[^>]*>生成口播文案/);
    assert.match(page, /id="output-ratio"[\s\S]*?<option value="9:16" selected>[^<]+<\/option>\s*<option value="16:9">/);
    const top = page.match(/<header class="top">[\s\S]*?<\/header>/)?.[0] || '';
    assert.doesNotMatch(top, /id="account-open"/);
    assert.match(page, /id="template-search-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="template-search"/);
    assert.match(page, /<form[^>]*id="template-search"[^>]*role="search"[^>]*hidden/);
    assert.match(page, /<input[^>]*id="template-search-input"[^>]*type="search"/);
    assert.match(page, /id="template-search-status"[^>]*role="status"/);
    assert.ok(!top.includes('连接设置'), 'technical setup should not be a public header action');
    const wallet = page.match(/<section id="android-account"[\s\S]*?(?=<dialog id="android-auth-dialog"|<p id="message")/)?.[0] || '';
    for (const text of ['会员充值', '余额充值', '账户与充值', '我的创作资产', '其他服务', '支付宝', '服务条款', '星造娱乐传媒(深圳)有限公司']) {
      assert.ok(wallet.includes(text), `wallet is missing ${text}`);
    }
    assert.doesNotMatch(wallet, /预充值|内测设置|充值 ¥99|data-pack=/);
    assert.match(wallet, /id="account-payment-amount"[^>]*hidden/);
    assert.match(wallet, /<button[^>]*id="account-recharge"[^>]*disabled[^>]*>充值<\/button>/);
    assert.match(wallet, /<input[^>]*id="account-agree"[^>]*type="checkbox"/);
    assert.match(wallet, /id="account-recharge"[\s\S]*充值须知[\s\S]*<footer[^>]*id="account-payment-footer"[\s\S]*版权所有[\s\S]*?<\/footer>/);
    assert.match(page, /<footer[^>]*id="app-footer"[^>]*>\s*<p>[^<]*版权所有<\/p>\s*<\/footer>/);
    assert.doesNotMatch(page, /id="footer-(?:recharge|notice)"/);
    assert.match(bottomNav, /id="home-wallet-balance"/);
    // Generation page: price, live balance and in-flight reservation slots for the wallet refresh.
    assert.match(page, /<span id="checkout-label">生成费用<\/span><output id="checkout-price" aria-live="polite">待开通<\/output>/);
    assert.match(page, /<div id="make-billing" class="make-billing" aria-label="钱包" aria-live="polite" hidden>/);
    assert.match(page, /<output id="make-balance">暂不可查<\/output>/);
    assert.match(page, /<output id="make-held">¥0.00<\/output>/);
    assert.match(page, /id="make-service-note"/);
    assert.match(wallet, /id="account-service-state" role="status">待开通/);
    assert.match(wallet, /data-account-jump="store"[\s\S]*data-account-jump="saved-templates"/);
    assert.doesNotMatch(wallet, /我的产品库/);
    assert.match(wallet, /<dialog id="android-store-sheet"[\s\S]*id="stores-sheet-add"[\s\S]*id="account-stores-list"[\s\S]*id="store-editor-view"[\s\S]*id="sheet-store-form"[\s\S]*id="products-sheet-add"[\s\S]*id="account-products-list"[\s\S]*id="sheet-store-delete"[\s\S]*id="products-editor-view"[\s\S]*id="sheet-product-store-badge"[\s\S]*id="sheet-product-delete"/);
    assert.match(wallet, /<dialog id="android-hosts-sheet"[\s\S]*data-host-creator-tab="upload"[\s\S]*data-host-creator-tab="ai"[\s\S]*id="account-hosts-grid"/);
    assert.match(wallet, /<dialog id="android-host-edit-dialog"[\s\S]*id="host-edit-name"[\s\S]*id="host-edit-desc"/);
    assert.doesNotMatch(wallet, /id="sheet-filter-style"/);
    assert.match(css, /\.android-client \.make-billing\s*\{/);
    assert.match(css, /#android-account\s*\{[^}]*background:\s*(?:transparent|var\(--ground\))/);
    assert.match(css, /--body-text:\s*1rem/);
    assert.match(css, /--primary-height:\s*52px/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const exec = promisify(execFile);

// Android-only UI redesign: build.py (prepare_assets) must transform the shared
// preview/index.html into the native "operator console" layout at package time
// without touching the source preview files or the business JS.
const python = process.env.PYTHON || 'python';
const ROOT = __dirname;
async function prepareAssets(dir) {
  const script = `import sys, pathlib; sys.path.insert(0, str(pathlib.Path(r'${ROOT.replace(/\\/g, '/')}').parent / 'android')); import build; build.prepare_assets(pathlib.Path(r'${dir.replace(/\\/g, '/')}'))`;
  await exec(python, ['-c', script], { cwd: ROOT });
}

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

test('android packaging transforms the shared page into the operator-console UI', { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stellar-android-ui-'));
  try {
    await prepareAssets(dir);
    const page = await readFile(join(dir, 'assets', 'studio', 'index.html'), 'utf8');
    const css = await readFile(join(dir, 'assets', 'studio', 'mobile.css'), 'utf8');

    // Body class gates the Android-specific stylesheet and layout.
    assert.match(page, /<body class="android-client"/);
    // Android stylesheet is linked from the Android build only.
    assert.match(page, /<link rel="stylesheet" href="\/mobile\.css">/);
    // Shared stylesheet and script order stay intact (screenshot-regions, android-client, studio).
    assert.match(page, /<link rel="stylesheet" href="\/style\.css">/);
    const scriptOrder = [...page.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(match => match[1]);
    assert.deepEqual(scriptOrder, ['/screenshot-regions.js', '/android-client.js', '/studio.js']);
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

    // The shared renderer still creates the real cards; Android stacks them in two columns.
    assert.match(page, /<div class="template-grid" id="template-list"><\/div>/);
    assert.match(page, /01 \/ 模板库/);
    assert.match(css, /\.template-grid\s*\{[^}]*column-count:2/);
    assert.match(css, /\.template-card\s*\{[^}]*break-inside:avoid/);

    // Create workspace: clear step list.
    assert.match(page, /<nav id="steps" class="overview" aria-label="制作步骤">/);

    // History: clear empty state.
    assert.match(page, /<div class="work-grid" id="history-list">/);
    assert.match(css, /\.work-grid:not\(:has\(\.work-card\)\)/);

    // CSP allows only self (mobile.css is served from the app bundle).
    assert.match(page, /Content-Security-Policy" content="default-src 'self';/);

    assert.match(page, /<meta name="color-scheme" content="dark">/);
    assert.match(css, /--aurora-cyan:/);
    assert.match(css, /--aurora-violet:/);
    assert.match(css, /--aurora-rose:/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

    assert.match(css, /\.android-client\s+\.app-nav\s*\{[^}]*position:fixed/);
    assert.match(css, /min-height:48px/);
    assert.match(css, /font-size:16px/);
    assert.match(css, /@media\s*\(max-width:340px\)/);
    assert.match(css, /\.android-client\s+#templates\s*\{[^}]*max-width:none/);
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
    assert.match(top, /id="template-search-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="template-search"/);
    assert.match(page, /<form[^>]*id="template-search"[^>]*role="search"[^>]*hidden/);
    assert.match(page, /<input[^>]*id="template-search-input"[^>]*type="search"/);
    assert.match(page, /id="template-search-status"[^>]*role="status"/);
    assert.ok(!top.includes('连接设置'), 'technical setup should not be a public header action');
    const wallet = page.match(/<dialog id="android-account"[\s\S]*?<\/dialog>/)?.[0] || '';
    for (const text of ['账户与充值', '¥1', '/ 张', '15 秒', '¥9.9', '30 秒', '¥19.9', '1 分钟', '¥39.9', '暂未开放', '支付宝', '服务条款', '星造娱乐传媒(深圳)有限公司']) {
      assert.ok(wallet.includes(text), `wallet is missing ${text}`);
    }
    assert.doesNotMatch(wallet, /预充值|内测设置|充值 ¥99/);
    assert.match(wallet, /<button[^>]*id="account-recharge"[^>]*disabled[^>]*>充值<\/button>/);
    assert.match(wallet, /<input[^>]*id="account-agree"[^>]*type="checkbox"/);
    assert.match(wallet, /<footer[^>]*id="account-payment-footer"[\s\S]*id="account-recharge"[\s\S]*充值须知[\s\S]*版权所有[\s\S]*?<\/footer>/);
    assert.match(page, /<footer[^>]*id="app-footer"[^>]*>\s*<p>[^<]*版权所有<\/p>\s*<\/footer>/);
    assert.doesNotMatch(page, /id="footer-(?:recharge|notice)"/);
    assert.match(bottomNav, /id="home-wallet-balance"/);
    // Generation page: price, live balance and in-flight reservation slots for the wallet refresh.
    assert.match(page, /<div class="split checkout-price"><span>本条视频 · 15 秒<\/span><output id="checkout-price" aria-live="polite">¥9.90<\/output><\/div>/);
    assert.match(page, /<div class="make-billing" aria-label="钱包" aria-live="polite">/);
    assert.match(page, /<output id="make-balance">暂不可查<\/output>/);
    assert.match(page, /<output id="make-held">¥0.00<\/output>/);
    assert.match(page, /<p class="hint make-durations">15 秒可下单；30 秒（¥19.9\/条）与 1 分钟（¥39.9\/条）暂未开放，不可下单。<\/p>/);
    assert.match(css, /\.android-client \.make-billing\s*\{/);
    assert.match(css, /#android-account\s*\{[^}]*background:var\(--aurora-background\)/);
    assert.match(css, /--body-text:\s*1rem/);
    assert.match(css, /--primary-height:\s*56px/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
try { process.loadEnvFile?.(join(ROOT, '.env')); } catch {}
if (!process.env.ANDROID_TEMPLATE_CATALOG) {
  process.env.ANDROID_TEMPLATE_CATALOG = join(ROOT, 'server', 'catalog-launch.json');
}
const CATALOG_PATH = resolve(ROOT, process.env.ANDROID_TEMPLATE_CATALOG);
const PORT = Number(process.env.DEV_PHONE_PORT || 8790);
const PREVIEW_DIR = join(ROOT, '.runtime', PORT === 8790 ? 'android-web-preview' : 'android-web-preview-' + PORT);
const STUDIO_DIR = join(PREVIEW_DIR, 'assets', 'studio');
const HOST = '127.0.0.1';
const ORIGIN = `http://${HOST}:${PORT}`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

let lastBuiltMtime = 0;
let buildInProgress;

async function latestSourceMtime(dir) {
  let max = 0;
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'src' || entry.name === 'tests' || entry.name === '__pycache__') continue;
      max = Math.max(max, await latestSourceMtime(full));
    } else {
      const info = await stat(full);
      if (info.mtimeMs > max) max = info.mtimeMs;
    }
  }
  return max;
}

function rebuildAssets(force = false) {
  buildInProgress ||= buildAssetsIfChanged(force).finally(() => { buildInProgress = undefined; });
  return buildInProgress;
}

async function buildAssetsIfChanged(force) {
  const sourceMtime = Math.max(
    await latestSourceMtime(join(ROOT, 'android')),
    await latestSourceMtime(join(ROOT, 'preview')),
    (await stat(join(ROOT, 'server', 'templates.js'))).mtimeMs,
    (await stat(CATALOG_PATH).catch(() => ({ mtimeMs: 0 }))).mtimeMs,
    await latestSourceMtime(join(ROOT, 'server', 'template-media')),
  );
  if (!force && lastBuiltMtime && sourceMtime <= lastBuiltMtime) return false;
  await rm(PREVIEW_DIR, { recursive: true, force: true });
  await mkdir(PREVIEW_DIR, { recursive: true });
  const pyRoot = ROOT.replace(/\\/g, '/');
  const pyOut = PREVIEW_DIR.replace(/\\/g, '/');
  const pyScript = `import sys, pathlib; sys.path.insert(0, str(pathlib.Path(r'${pyRoot}') / 'android')); import build; build.prepare_assets(pathlib.Path(r'${pyOut}'))`;
  execFileSync('python', ['-c', pyScript], { cwd: ROOT, stdio: 'inherit' });
  lastBuiltMtime = Math.max(sourceMtime, Date.now());
  return true;
}

const SIM_INSET_CSS = `
/* Dev simulator edge-to-edge system bar insets */
.android-client {
  --sim-top-inset: 36px;
  --sim-bottom-inset: 22px;
}
@media (orientation: landscape) and (max-height: 540px) {
  .android-client {
    --sim-top-inset: 14px;
    --sim-bottom-inset: 14px;
  }
}
.android-client .shell {
  padding-top: 34px !important;
  padding-bottom: 110px !important;
}
.android-client .app-nav {
  bottom: 13px !important;
}
.android-client::after {
  height: 74px !important;
}
.android-client #android-auth-dialog {
  padding-bottom: 30px !important;
}
.android-client,
.android-client * {
  -webkit-user-drag: none;
}
.android-client button,
.android-client a,
.android-client label {
  -webkit-user-select: none;
  user-select: none;
}
html.sim-grabbing,
html.sim-grabbing * {
  user-select: none !important;
  -webkit-user-select: none !important;
}
`;

const SIM_TOUCH_JS = `
(() => {
  if (window.__stellarSimTouchInstalled) return;
  window.__stellarSimTouchInstalled = true;
  let active = false;
  let dragging = false;
  let startY = 0;
  let startScrollY = 0;
  let lastY = 0;
  let lastTime = 0;
  let velocity = 0;
  let momentumId = 0;
  let suppressClick = false;

  const isNativeInteractive = target => Boolean(
    target.closest('input, textarea, select, [role="slider"], #app-nav, .promo-track, .quick-avatar-list, .template-categories')
  );

  window.addEventListener('click', event => {
    if (suppressClick) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);

  window.addEventListener('pointerdown', event => {
    if (event.button !== 0 || isNativeInteractive(event.target)) return;
    cancelAnimationFrame(momentumId);
    active = true;
    dragging = false;
    startY = lastY = event.clientY;
    startScrollY = window.scrollY;
    lastTime = performance.now();
    velocity = 0;
  });

  window.addEventListener('pointermove', event => {
    if (!active) return;
    const now = performance.now();
    const dy = event.clientY - startY;
    if (!dragging && Math.abs(dy) > 6) {
      dragging = true;
      document.documentElement.classList.add('sim-grabbing');
    }
    if (!dragging) return;
    const dt = Math.max(8, now - lastTime);
    const step = lastY - event.clientY;
    velocity = step / dt;
    lastY = event.clientY;
    lastTime = now;
    window.scrollTo(0, startScrollY - dy);
  });

  const end = () => {
    if (!active) return;
    active = false;
    document.documentElement.classList.remove('sim-grabbing');
    if (!dragging) return;
    dragging = false;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 60);

    let v = Math.max(-2.6, Math.min(2.6, velocity)) * 16;
    const coast = () => {
      if (Math.abs(v) < 0.4) return;
      window.scrollBy(0, v);
      v *= 0.92;
      momentumId = requestAnimationFrame(coast);
    };
    if (Math.abs(v) > 1.2) momentumId = requestAnimationFrame(coast);
  };

  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);

  const syncFullscreenBar = () => {
    try {
      const dlg = document.getElementById('template-dialog');
      const lb = document.getElementById('android-image-lightbox');
      const active = Boolean((dlg?.open && dlg.classList.contains('is-fullscreen')) || lb?.open);
      window.parent?.postMessage({ type: 'stellar-sim-dark-fullscreen', active }, '*');
    } catch {}
  };
  const fsObserver = new MutationObserver(syncFullscreenBar);
  const playLandscapeSample = vid => {
    const selected = new URL(vid.poster, location.href).pathname.split('/').pop().match(/^([a-z0-9-]+)[.]jpg$/i);
    const current = vid.getAttribute('src');
    if (!selected || !current || current.startsWith('/__dev/sample-16x9.mp4')) return;
    vid.dataset.origSrc = current;
    vid.src = '/__dev/sample-16x9.mp4?template=' + encodeURIComponent(selected[1]);
    vid.play().catch(() => {});
  };
  const attachFsObserver = () => {
    const dlg = document.getElementById('template-dialog');
    if (dlg) fsObserver.observe(dlg, { attributes: true, attributeFilter: ['open', 'class'] });
    const lb = document.getElementById('android-image-lightbox');
    if (lb) fsObserver.observe(lb, { attributes: true, attributeFilter: ['open'] });
    syncFullscreenBar();
    const vid = document.getElementById('template-preview');
    if (vid && !vid.dataset.simHooked) {
      vid.dataset.simHooked = '1';
      vid.addEventListener('loadstart', () => {
        if (window.__stellarSimVideoMode !== '16:9') return;
        playLandscapeSample(vid);
      });
    }
  };
  window.addEventListener('message', event => {
    if (event.data?.type !== 'stellar-sim-video-mode') return;
    window.__stellarSimVideoMode = event.data.mode === '16:9' ? '16:9' : '9:16';
    const vid = document.getElementById('template-preview');
    const dlg = document.getElementById('template-dialog');
    if (!vid || !dlg?.open) return;
    if (window.__stellarSimVideoMode === '16:9') {
      playLandscapeSample(vid);
    } else if (vid.dataset.origSrc) {
      vid.src = vid.dataset.origSrc;
      delete vid.dataset.origSrc;
      vid.play().catch(() => {});
    }
  });
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', attachFsObserver, { once: true });
  } else {
    attachFsObserver();
  }
})();
`;

const SIM_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>流光智能探店 · 模拟手机开发调试台</title>
  <style>
    * { box-sizing: border-box; }
    :root {
      --bg: #ece7df;
      --panel: rgba(255, 255, 255, 0.86);
      --ink: #181513;
      --muted: #665e57;
      --accent: #d93e22;
    }
    body {
      margin: 0;
      min-height: 100vh;
      background:
        radial-gradient(60% 55% at 15% 15%, rgba(255, 212, 196, 0.48), transparent 65%),
        radial-gradient(50% 50% at 85% 20%, rgba(208, 224, 246, 0.5), transparent 65%),
        var(--bg);
      color: var(--ink);
      font: 14px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 18px 24px;
      overflow-x: hidden;
    }
    .workbench {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 36px;
      max-width: 1100px;
    }
    .phone-stage {
      display: grid;
      place-items: center;
      transform-origin: center center;
      transition: transform .2s ease;
    }
    .phone-chassis {
      position: relative;
      background: linear-gradient(145deg, #272523 0%, #141312 52%, #201e1d 100%);
      padding: 10px;
      border-radius: 46px;
      box-shadow:
        0 34px 76px -18px rgba(24, 21, 19, 0.42),
        0 0 0 1px rgba(255, 255, 255, 0.16) inset,
        0 0 0 2px rgba(0, 0, 0, 0.35);
    }
    .phone-btn {
      position: absolute;
      width: 3px;
      border-radius: 2px;
      background: #2f2c29;
      pointer-events: none;
    }
    .phone-btn.vol-up { right: -3px; top: 158px; height: 52px; }
    .phone-btn.vol-dn { right: -3px; top: 222px; height: 52px; }
    .phone-btn.power { right: -3px; top: 298px; height: 38px; background: #413834; }
    .phone-screen-wrap {
      position: relative;
      width: 390px;
      height: 844px;
      border-radius: 36px;
      overflow: hidden;
      background: #f7f5f2;
      transition: width .22s ease, height .22s ease, background-color .2s ease;
      box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.08);
    }
    .phone-screen-wrap.is-dark { background: #101012; color: #f5f2ee; }
    .phone-statusbar {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      z-index: 20;
      height: 32px;
      padding: 0 22px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      background: linear-gradient(180deg, rgba(247, 245, 242, 0.72) 0%, rgba(247, 245, 242, 0) 100%);
      color: #181513;
      pointer-events: none;
      user-select: none;
    }
    .phone-screen-wrap.is-dark .phone-statusbar,
    .phone-screen-wrap.is-dark-overlay .phone-statusbar {
      background: linear-gradient(180deg, rgba(16, 16, 18, 0.72) 0%, rgba(16, 16, 18, 0) 100%);
      color: #f5f2ee;
    }
    .phone-screen-wrap.is-landscape-mode .phone-statusbar {
      display: none;
    }
    .phone-camera {
      position: absolute;
      left: 50%;
      top: 8px;
      transform: translateX(-50%);
      width: 14px;
      height: 14px;
      border-radius: 999px;
      background: #0d0d0d;
      box-shadow: inset 0 0 0 2px #262524, 0 0 0 1px rgba(255, 255, 255, 0.08);
    }
    .phone-status-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
    }
    .battery-pill {
      display: inline-flex;
      align-items: center;
      width: 22px;
      height: 11px;
      padding: 1.5px;
      border-radius: 3px;
      border: 1.4px solid currentColor;
    }
    .battery-pill::after {
      content: "";
      display: block;
      width: 82%;
      height: 100%;
      border-radius: 1px;
      background: currentColor;
    }
    #phone-frame {
      width: 100%;
      height: 100%;
      border: 0;
      display: block;
      background: transparent;
    }
    .phone-homebar-wrap {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 20;
      height: 11px;
      display: grid;
      place-items: center;
      pointer-events: none;
      background: transparent;
    }
    .phone-homebar {
      width: 120px;
      height: 4px;
      border-radius: 999px;
      background: rgba(24, 21, 19, 0.3);
    }
    .phone-screen-wrap.is-dark .phone-homebar {
      background: rgba(255, 255, 255, 0.34);
    }

    .devtools {
      flex: 0 0 316px;
      width: 316px;
      background: var(--panel);
      backdrop-filter: blur(22px) saturate(160%);
      border: 1px solid rgba(255, 255, 255, 0.9);
      border-radius: 24px;
      padding: 20px;
      box-shadow: 0 18px 44px -14px rgba(24, 21, 19, 0.14);
      display: grid;
      gap: 15px;
    }
    .dev-head h1 { margin: 0 0 2px; font-size: 17px; font-weight: 750; }
    .dev-head p { margin: 0; font-size: 12.5px; color: var(--muted); }
    .dev-group { display: grid; gap: 7px; }
    .dev-label { font-size: 12px; font-weight: 700; color: var(--muted); }
    .dev-seg {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 4px;
      padding: 3px;
      border-radius: 12px;
      background: rgba(24, 21, 19, 0.055);
    }
    .dev-seg.is-two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .dev-seg.is-four { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .dev-seg button, .dev-action-btn {
      cursor: pointer;
      font: inherit;
      border: 0;
      border-radius: 9px;
      min-height: 34px;
      padding: 0 8px;
      background: transparent;
      color: var(--muted);
      font-size: 12.5px;
      font-weight: 600;
      transition: background-color .15s ease, color .15s ease, box-shadow .15s ease;
    }
    .dev-seg button[aria-pressed="true"] {
      background: #ffffff;
      color: var(--ink);
      box-shadow: 0 2px 6px rgba(24, 21, 19, 0.1);
    }
    .dev-actions { display: grid; gap: 8px; }
    .dev-action-btn {
      min-height: 40px;
      border-radius: 12px;
      background: rgba(24, 21, 19, 0.055);
      color: var(--ink);
      text-align: center;
    }
    .dev-action-btn:hover { background: rgba(24, 21, 19, 0.1); }
    .dev-action-btn.is-primary {
      background: linear-gradient(135deg, #e5492b, #c53118);
      color: #ffffff;
    }
    .dev-status {
      margin: 0;
      min-height: 18px;
      font-size: 12px;
      color: var(--muted);
    }
    .dev-raw-link {
      font-size: 12px;
      color: var(--accent);
      font-weight: 600;
      text-decoration: none;
      text-align: center;
    }
    @media (max-width: 820px) {
      body { padding: 12px; }
      .workbench { flex-direction: column; gap: 20px; }
      .devtools { width: min(100%, 412px); }
    }
  </style>
</head>
<body>
  <main class="workbench">
    <div id="phone-stage" class="phone-stage">
      <section class="phone-chassis" aria-label="Android 模拟真机预览框">
        <span class="phone-btn vol-up" aria-hidden="true"></span>
        <span class="phone-btn vol-dn" aria-hidden="true"></span>
        <span class="phone-btn power" aria-hidden="true"></span>
        <div id="phone-screen" class="phone-screen-wrap">
          <header class="phone-statusbar">
            <span id="sim-clock">23:15</span>
            <span class="phone-camera" aria-hidden="true"></span>
            <span class="phone-status-right"><span>5G</span><span class="battery-pill" aria-hidden="true"></span></span>
          </header>
          <iframe id="phone-frame" src="/?theme=light&sim=1" title="流光智能探店真机预览"></iframe>
          <div class="phone-homebar-wrap" aria-hidden="true"><span class="phone-homebar"></span></div>
        </div>
      </section>
    </div>

    <aside class="devtools" aria-label="开发调试面板">
      <div class="dev-head">
        <h1>模拟手机调试台</h1>
        <p>全面屏真机比例 · 鼠标拖拽滑动 · 自动热构建</p>
      </div>

      <div class="dev-group">
        <span class="dev-label">屏幕尺寸与方向</span>
        <div class="dev-seg" role="group" aria-label="手机尺寸">
          <button type="button" data-size="360x780" aria-pressed="false">360×780</button>
          <button type="button" data-size="390x844" aria-pressed="true">390×844</button>
          <button type="button" data-size="412x915" aria-pressed="false">412×915</button>
        </div>
        <div class="dev-seg is-two" role="group" aria-label="屏幕方向">
          <button type="button" data-orient="portrait" aria-pressed="true">竖屏查看</button>
          <button type="button" data-orient="landscape" aria-pressed="false">横屏查看</button>
        </div>
      </div>

      <div class="dev-group">
        <span class="dev-label">内部视频画幅</span>
        <div class="dev-seg is-two" role="group" aria-label="内部视频画幅">
          <button type="button" data-video-mode="9:16" aria-pressed="true">9:16 竖版视频</button>
          <button type="button" data-video-mode="16:9" aria-pressed="false">16:9 横版视频</button>
        </div>
      </div>

      <div class="dev-group">
        <span class="dev-label">显示比例与主题</span>
        <div class="dev-seg is-two" role="group" aria-label="视图缩放">
          <button type="button" data-scale="fit" aria-pressed="true">适应屏幕</button>
          <button type="button" data-scale="real" aria-pressed="false">1:1 原尺寸</button>
        </div>
        <div class="dev-seg is-two" role="group" aria-label="日夜间主题">
          <button type="button" data-theme="light" aria-pressed="true">浅色日间</button>
          <button type="button" data-theme="dark" aria-pressed="false">深色暗夜</button>
        </div>
      </div>

      <div class="dev-group">
        <span class="dev-label">直达页面</span>
        <div class="dev-seg is-four" role="group" aria-label="快捷切页">
          <button type="button" data-jump="templates">模板</button>
          <button type="button" data-jump="create">制作</button>
          <button type="button" data-jump="history">作品</button>
          <button type="button" data-jump="account">我的</button>
        </div>
      </div>

      <div class="dev-actions">
        <button type="button" id="btn-hot-reload" class="dev-action-btn is-primary">重新打包并刷新</button>
        <button type="button" id="btn-reset-state" class="dev-action-btn">清空登录与演示缓存</button>
        <button type="button" id="btn-sim-back" class="dev-action-btn">模拟安卓物理返回键</button>
      </div>

      <p id="dev-status" class="dev-status" role="status"></p>
      <a class="dev-raw-link" href="/?theme=light" target="_blank" rel="noopener">新标签裸屏打开 /?theme=light ›</a>
      <a class="dev-raw-link" href="/admin" target="_blank" rel="noopener">打开运营管理后台 /admin ›</a>
    </aside>
  </main>

  <script>
    const stage = document.getElementById('phone-stage');
    const screenWrap = document.getElementById('phone-screen');
    const frame = document.getElementById('phone-frame');
    const statusEl = document.getElementById('dev-status');
    let currentTheme = 'light';
    let scaleMode = 'fit';
    let orientMode = 'portrait';
    let videoMode = '9:16';
    let baseW = 390;
    let baseH = 844;
    let currentW = 390;
    let currentH = 844;

    function updateScale() {
      if (scaleMode === 'real') {
        stage.style.transform = 'scale(1)';
        return;
      }
      const availH = Math.max(460, window.innerHeight - 40);
      const availW = Math.max(360, window.innerWidth - 392);
      const ratio = Math.min(1, availH / (currentH + 24), availW / (currentW + 24));
      stage.style.transform = ratio < 0.99 ? 'scale(' + ratio.toFixed(4) + ')' : 'scale(1)';
    }

    function applyPhoneDimensions() {
      currentW = orientMode === 'landscape' ? baseH : baseW;
      currentH = orientMode === 'landscape' ? baseW : baseH;
      screenWrap.style.width = currentW + 'px';
      screenWrap.style.height = currentH + 'px';
      screenWrap.classList.toggle('is-landscape-mode', orientMode === 'landscape');
      updateScale();
    }

    function updateClock() {
      const now = new Date();
      document.getElementById('sim-clock').textContent =
        String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    }
    updateClock();
    setInterval(updateClock, 15000);
    window.addEventListener('resize', updateScale);
    updateScale();

    function setStatus(msg) {
      statusEl.textContent = msg;
    }

    document.querySelectorAll('[data-size]').forEach(btn => {
      btn.onclick = () => {
        const [w, h] = btn.dataset.size.split('x').map(Number);
        baseW = w;
        baseH = h;
        applyPhoneDimensions();
        document.querySelectorAll('[data-size]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        setStatus('已切换屏幕尺寸为 ' + currentW + '×' + currentH);
      };
    });

    document.querySelectorAll('[data-orient]').forEach(btn => {
      btn.onclick = () => {
        orientMode = btn.dataset.orient;
        applyPhoneDimensions();
        document.querySelectorAll('[data-orient]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        setStatus('已切换为' + (orientMode === 'landscape' ? '横屏 ' : '竖屏 ') + currentW + '×' + currentH);
      };
    });

    document.querySelectorAll('[data-video-mode]').forEach(btn => {
      btn.onclick = () => {
        videoMode = btn.dataset.videoMode;
        document.querySelectorAll('[data-video-mode]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        frame.contentWindow?.postMessage({ type: 'stellar-sim-video-mode', mode: videoMode }, '*');
        setStatus('已将样片内部视频切换为 ' + (videoMode === '16:9' ? '16:9 横版视频' : '9:16 竖版视频'));
      };
    });

    frame.addEventListener('load', () => {
      frame.contentWindow?.postMessage({ type: 'stellar-sim-video-mode', mode: videoMode }, '*');
    });

    document.querySelectorAll('[data-scale]').forEach(btn => {
      btn.onclick = () => {
        scaleMode = btn.dataset.scale;
        document.querySelectorAll('[data-scale]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        updateScale();
        setStatus(scaleMode === 'fit' ? '已启用自适应屏幕完整显示' : '已切换为 1:1 真实像素比例');
      };
    });

    document.querySelectorAll('[data-theme]').forEach(btn => {
      btn.onclick = () => {
        currentTheme = btn.dataset.theme;
        screenWrap.classList.toggle('is-dark', currentTheme === 'dark');
        document.querySelectorAll('[data-theme]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        frame.src = '/?theme=' + currentTheme + '&sim=1&t=' + Date.now();
        setStatus('已切换为' + (currentTheme === 'dark' ? '深色' : '浅色') + '模式');
      };
    });

    window.addEventListener('message', event => {
      if (event.data?.type === 'stellar-sim-dark-fullscreen') {
        screenWrap.classList.toggle('is-dark-overlay', Boolean(event.data.active));
      }
    });

    const jumpIds = {
      templates: 'nav-templates',
      create: 'nav-create',
      history: 'nav-history',
      account: 'account-open',
    };
    document.querySelectorAll('[data-jump]').forEach(btn => {
      btn.onclick = () => {
        const win = frame.contentWindow;
        const navBtn = win?.document?.getElementById(jumpIds[btn.dataset.jump]);
        if (navBtn) {
          navBtn.click();
          setStatus('已切换至「' + btn.textContent + '」页签');
        }
      };
    });

    document.getElementById('btn-hot-reload').onclick = async () => {
      setStatus('正在重新打包前端资源…');
      await fetch('/__dev/rebuild', { method: 'POST' });
      frame.src = '/?theme=' + currentTheme + '&sim=1&t=' + Date.now();
      setStatus('已完成热构建并刷新预览');
    };

    document.getElementById('btn-reset-state').onclick = () => {
      try {
        frame.contentWindow?.localStorage?.clear();
        for (const name of ['stellar-materials', 'stellar-fixed-remix', 'stellar-studio-assets']) {
          frame.contentWindow?.indexedDB?.deleteDatabase(name);
        }
      } catch {}
      frame.src = '/?theme=' + currentTheme + '&sim=1&t=' + Date.now();
      setStatus('已清空本地账号与素材缓存，恢复首次进入状态');
    };

    document.getElementById('btn-sim-back').onclick = () => {
      const win = frame.contentWindow;
      if (win) {
        const handled = typeof win.StellarAndroid?.back === 'function' ? win.StellarAndroid.back() : false;
        if (!handled) win.dispatchEvent(new PopStateEvent('popstate'));
        setStatus(handled ? '已由应用处理返回操作' : '已到达首页顶层（无上一页）');
      }
    };
  </script>
</body>
</html>`;

async function landscapeSample(id) {
  const { findTemplate } = (await import('../server/templates.js')).default;
  const selected = findTemplate(id);
  if (!selected) throw new Error('请选择样片。');
  const name = selected.media || selected.id;
  const src = join(ROOT, 'server', 'template-media', name + '.mp4');
  const target = join(ROOT, '.runtime', 'phone-landscape-' + name + '.mp4');
  const source = await stat(src);
  const cached = statSync(target, { throwIfNoEntry: false });
  if (cached?.size > 1000 && cached.mtimeMs >= source.mtimeMs) return target;
  const tmp = target + '.' + crypto.randomUUID() + '.mp4';
  try {
    await mkdir(join(ROOT, '.runtime'), { recursive: true });
    execFileSync('ffmpeg', [
      '-y', '-i', src,
      '-vf', 'scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=960:540:(ow-iw)/2:(oh-ih)/2,setsar=1',
      '-map', '0:v:0', '-map', '0:a:0?', '-c:a', 'aac', '-movflags', '+faststart', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      tmp,
    ], { stdio: 'ignore' });
    await rename(tmp, target);
    return target;
  } finally {
    await rm(tmp, { force: true });
  }
}

await rebuildAssets(true);

const USE_CLOUD_APIMART = Boolean(process.env.APIMART_API_KEY?.trim());
const DEV_ANDROID_CODE = randomBytes(16).toString('hex');
const DEV_PUBLIC_ORIGIN = 'https://dev-sim.invalid';

if (USE_CLOUD_APIMART) {
  Object.assign(process.env, {
    APP_MODE: 'android',
    PORT: String(PORT),
    BIND: HOST,
    PUBLIC_BASE_URL: DEV_PUBLIC_ORIGIN,
    SESSION_SECRET: (process.env.SESSION_SECRET || '').length >= 32
      ? process.env.SESSION_SECRET : randomBytes(32).toString('hex'),
    ANDROID_ACCESS_CODE: DEV_ANDROID_CODE,
    APIMART_VIDEO_ENABLED: '1',
    APIMART_CREATIVE_ENABLED: '1',
    APIMART_VIDEO_SECONDS: '15',
    ALIPAY_ENABLED: '0',
    ANDROID_WALLET_BILLING: '0',
    ALLOW_SANDBOX_COMMERCE: '1',
    ALLOW_DEV_SMS: '1',
    DATA_DIR: join(ROOT, '.runtime', 'phone-works-' + PORT),
  });
} else {
  Object.assign(process.env, {
    APP_MODE: 'preview',
    PORT: String(PORT),
    BIND: HOST,
    PUBLIC_BASE_URL: ORIGIN,
    DATA_DIR: join(ROOT, '.runtime', 'phone-works-' + PORT),
  });
}

// Media URLs can point at the simulated HTTPS origin. The operator's browser uses this loopback listener.
const config = (await import('../server/config.js')).default;
config.localSimulatorOrigin = ORIGIN;
const { app, startQueue } = (await import('../server/index.js')).default;

function forwardSessionLogin(req, res) {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    let payload = {};
    try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {}
    if (!payload.androidCode) {
      payload = { androidCode: DEV_ANDROID_CODE, installation: payload.installation || payload.code || randomBytes(8).toString('hex') };
    }
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    const patched = new PassThrough();
    patched.method = req.method;
    patched.url = req.url;
    patched.headers = { ...req.headers, 'content-type': 'application/json', 'content-length': String(buf.length) };
    patched.socket = req.socket;
    patched.connection = req.connection;
    patched.end(buf);
    rewriteOriginJson(patched, res, data => ({ ...data, simBridge: true }));
  });
}

function rewriteOriginJson(req, res, mapJson = null) {
  if (!USE_CLOUD_APIMART) return app(req, res);
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const chunks = [];
  let buffering = null;
  const checkJson = () => {
    if (buffering === null) {
      const ct = String(res.getHeader('content-type') || '');
      buffering = ct.includes('application/json');
    }
    return buffering;
  };
  res.write = (chunk, encoding, cb) => {
    if (checkJson() && chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8'));
      if (typeof cb === 'function') cb();
      return true;
    }
    return origWrite(chunk, encoding, cb);
  };
  res.end = (chunk, encoding, cb) => {
    if (checkJson()) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8'));
      let text = Buffer.concat(chunks).toString('utf8').replaceAll(DEV_PUBLIC_ORIGIN, ORIGIN);
      if (typeof mapJson === 'function') {
        try { text = JSON.stringify(mapJson(JSON.parse(text))); } catch {}
      }
      const out = Buffer.from(text, 'utf8');
      if (res.getHeader('content-length') !== undefined) res.setHeader('content-length', out.length);
      return origEnd(out, typeof encoding === 'function' ? encoding : cb);
    }
    return origEnd(chunk, encoding, cb);
  };
  return app(req, res);
}

const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url, ORIGIN);
    if (u.pathname === '/admin' || u.pathname.startsWith('/admin/') || u.pathname.startsWith('/api/admin/')) {
      return app(req, res);
    }
    if (u.pathname === '/api/session' && req.method === 'POST' && USE_CLOUD_APIMART) {
      return forwardSessionLogin(req, res);
    }
    if (u.pathname === '/api/auth/sms/verify' && req.method === 'POST' && USE_CLOUD_APIMART) {
      return rewriteOriginJson(req, res, data => (data?.token ? { ...data, simBridge: true } : data));
    }
    if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/media/') || u.pathname.startsWith('/studio-image/')) {
      return rewriteOriginJson(req, res);
    }
    if (u.pathname === '/__dev/sample-16x9.mp4') {
      const clip = await readFile(await landscapeSample(u.searchParams.get('template')));
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
      return res.end(clip);
    }
    if (u.pathname === '/__dev/rebuild' && req.method === 'POST') {
      await rebuildAssets(true);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('{"ok":true}');
    }
    if (u.pathname === '/__dev/sim-inset.css') {
      res.writeHead(200, { 'Content-Type': MIME['.css'], 'Cache-Control': 'no-store' });
      return res.end(SIM_INSET_CSS);
    }
    if (u.pathname === '/__dev/sim-touch.js') {
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      return res.end(SIM_TOUCH_JS);
    }
    if (u.pathname === '/sim') {
      await rebuildAssets(false);
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      return res.end(SIM_HTML);
    }
    await rebuildAssets(false);
    const rel = (u.pathname === '/' ? '/index.html' : u.pathname).replace(/^\//, '');
    const full = resolve(STUDIO_DIR, rel);
    if (!full.startsWith(STUDIO_DIR)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    let data = await readFile(full);
    const ext = extname(full);
    if (ext === '.json' || ext === '.html') {
      let text = data.toString('utf8').replaceAll('https://appassets.androidplatform.net', ORIGIN);
      if (ext === '.html' && u.searchParams.get('sim') === '1') {
        text = text.replace(
          '</head>',
          '  <link rel="stylesheet" href="/__dev/sim-inset.css">\n  <script src="/__dev/sim-touch.js" defer></script>\n</head>',
        );
      }
      data = Buffer.from(text, 'utf8');
    }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});

server.listen(PORT, HOST, () => {
  startQueue();
  console.log(`手机模拟器调试台: ${ORIGIN}/sim`);
  console.log(`裸屏移动端预览页: ${ORIGIN}/?theme=light`);
  console.log(`运营管理后台 ${ORIGIN}/admin`);
  console.log(USE_CLOUD_APIMART
    ? '真实云端出片模型已开启: APIMart magi-2 (15s) + DeepSeek v4.1-flash'
    : '当前为本机试剪预览模式（配置 APIMART_API_KEY 后自动开启真实云端模型）');
});

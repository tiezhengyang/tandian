"""Build the Android APK with the installed JDK and Android SDK command-line tools."""

import hashlib
from html import escape
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
TOOLS = Path(os.environ.get("STELLAR_ANDROID_TOOLS", Path(os.environ["LOCALAPPDATA"]) / "StellarGenAndroid"))
SOURCE = ROOT / "android"
ORIGIN = "https://appassets.androidplatform.net"


def run(*args, capture=False):
    return subprocess.run([str(arg) for arg in args], cwd=ROOT, check=True,
                          capture_output=capture, text=capture, encoding="utf-8" if capture else None).stdout


def find_file(path, pattern):
    files = sorted(path.glob(pattern))
    if not files:
        raise SystemExit(f"Android build dependency missing: {pattern} in {path}")
    return files[-1]


def android_layout(page):
    icons = {
        "模板": '<rect x="3" y="3.5" width="18" height="17" rx="3.5"/><path d="M3 9.5h18M10 9.5v11"/>',
        "制作": '<rect x="3" y="4.5" width="18" height="15" rx="3.5"/><path d="M12 9v6M9 12h6"/>',
        "作品": '<rect x="3" y="4" width="18" height="16" rx="3.5"/><path d="m10 8.8 5.5 3.2-5.5 3.2z"/>',
    }
    pattern = r'      <nav aria-label="工作区">\n(.*?)\n      </nav>\n'
    match = re.search(pattern, page, re.S)
    if not match:
        raise ValueError("Shared navigation markup changed; update the Android layout adapter")
    buttons = match[1]
    for old, label in (("模板", "模板"), ("制作", "制作"), ("我的作品", "作品")):
        icon = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + icons[label] + '</svg>'
        buttons = buttons.replace(f'>{old}</button>', f'>{icon}<span>{label}</span></button>', 1)
    account_button = ('<button type="button" id="account-open" class="nav-item account-open" aria-pressed="false" aria-controls="android-account">'
                      '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="8.2" r="3.4"/>'
                      '<path d="M5 19.5c.8-3.3 3.5-5 7-5s6.2 1.7 7 5"/></svg><span>我的<small id="home-wallet-balance" aria-live="polite" hidden></small></span></button>')
    nav = ('  <nav id="app-nav" class="app-nav" aria-label="底部导航">\n'
           + '        <span id="app-nav-liquid-trail" class="app-nav-liquid-trail" aria-hidden="true"></span>\n'
           + '        <span id="app-nav-liquid" class="app-nav-liquid" aria-hidden="true"></span>\n'
           + buttons + '\n        ' + account_button + '\n  </nav>\n')
    page = page[:match.start()] + page[match.end():]
    page = page.replace('</body>', nav + '</body>', 1)
    page = page.replace('<body>', '<body class="android-client">', 1)
    search_button = ('<button type="button" id="template-search-toggle" class="template-search-toggle" '
                     'aria-label="搜索模板" aria-expanded="false" aria-controls="template-search">'
                     '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.5"/>'
                     '<path d="m15.5 15.5 4.5 4.5"/></svg><span>搜索模板名、菜品或风格</span></button>')
    fav_filter_btn = ('<button type="button" id="template-fav-filter" class="template-fav-filter" aria-pressed="false" aria-label="仅看收藏模板">'
                      '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20.5s-7-4.5-9.2-8.8C1.2 8.6 3 5 6.8 5c2.1 0 3.9 1.1 5.2 2.8C13.3 6.1 15.1 5 17.2 5 21 5 22.8 8.6 21.2 11.7 19 16 12 20.5 12 20.5z"/></svg>'
                      '<span>收藏</span></button>')
    page = page.replace('        <button id="blank-project" class="text-button">从空白制作</button>\n', '', 1)
    template_dialog_old = (
        '        <dialog id="template-dialog" aria-labelledby="template-preview-title">\n'
        '          <div class="split"><h2 id="template-preview-title"></h2><button id="close-template" class="text-button">关闭</button></div>\n'
        '          <p id="template-preview-meta" class="hint template-preview-meta"></p>\n'
        '          <video id="template-preview" controls playsinline muted autoplay preload="metadata"></video>\n'
        '          <p id="template-preview-status" class="hint" role="status" hidden></p>\n'
        '          <button id="use-preview" class="primary block">复刻此模板</button>\n'
        '        </dialog>'
    )
    template_dialog_new = (
        '        <dialog id="template-dialog" class="tpl-player-dialog" aria-labelledby="template-preview-title">\n'
        '          <div class="tpl-sheet">\n'
        '            <header class="tpl-topbar">\n'
        '              <button type="button" id="close-template" class="tpl-icon-btn" aria-label="关闭样片预览">\n'
        '                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15.5 18.5 9 12l6.5-6.5"/></svg>\n'
        '              </button>\n'
        '              <div class="tpl-topbar-heading">\n'
        '                <h2 id="template-preview-title" class="tpl-title"></h2>\n'
        '              </div>\n'
        '              <div class="tpl-topbar-tools">\n'
        '                <button type="button" id="template-rotate-btn" class="tpl-rotate-pill" aria-pressed="false" aria-label="切换横屏全屏">\n'
        '                  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="7" width="13" height="10" rx="2"/><path d="M19 6a5 5 0 0 1 2 4v1m0 0-2-2m2 2 2-2"/></svg>\n'
        '                  <span id="template-rotate-label">横屏</span>\n'
        '                </button>\n'
        '                <button type="button" id="template-mute-btn" class="tpl-mute-pill" aria-pressed="true" aria-label="开启或关闭声音">\n'
        '                  <svg class="tpl-sound-muted" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="m16.5 9.5 5 5m0-5-5 5"/></svg>\n'
        '                  <svg class="tpl-sound-on" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7m3-9.5a8.5 8.5 0 0 1 0 12"/></svg>\n'
        '                  <span id="template-mute-label">静音</span>\n'
        '                </button>\n'
        '              </div>\n'
        '            </header>\n'
        '            <div class="tpl-stage-wrap">\n'
        '              <div id="template-stage" class="tpl-video-card">\n'
        '                <video id="template-preview" playsinline muted autoplay loop preload="metadata"></video>\n'
        '                <button type="button" id="template-play-toggle" class="tpl-center-play" aria-label="播放或暂停样片">\n'
        '                  <svg class="tpl-icon-play" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5.5v13l11-6.5z"/></svg>\n'
        '                </button>\n'
        '                <button type="button" id="template-landscape-fs-btn" class="tpl-landscape-fs-chip" aria-label="横屏全屏播放">\n'
        '                  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>\n'
        '                  <span>横屏全屏</span>\n'
        '                </button>\n'
        '                <p id="template-preview-status" class="tpl-video-status" role="status" hidden></p>\n'
        '              </div>\n'
        '            </div>\n'
        '            <div class="tpl-utility-panel">\n'
        '              <div class="tpl-scrubber-bar">\n'
        '                <button type="button" id="template-mini-play" class="tpl-mini-play" aria-label="暂停样片">\n'
        '                  <svg class="tpl-mini-icon-play" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5.5v13l11-6.5z"/></svg>\n'
        '                  <svg class="tpl-mini-icon-pause" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>\n'
        '                </button>\n'
        '                <input id="template-seek" class="tpl-seek" type="range" min="0" max="1000" value="0" step="1" aria-label="样片播放进度">\n'
        '                <span id="template-time" class="tpl-time-readout">00:00 / 00:00</span>\n'
        '                <button type="button" id="template-fullscreen-btn" class="tpl-fs-btn" aria-pressed="false" aria-label="全屏播放">\n'
        '                  <svg class="tpl-fs-expand" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>\n'
        '                  <svg class="tpl-fs-compress" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>\n'
        '                </button>\n'
        '              </div>\n'
        '              <div class="tpl-meta-card">\n'
        '                <div id="template-preview-badges" class="tpl-badges"></div>\n'
        '                <p id="template-preview-meta" class="tpl-flow-text"></p>\n'
        '              </div>\n'
        '              <div class="action-row template-dialog-actions tpl-action-dock">\n'
        '                <button id="use-preview" class="primary block">使用模板</button>\n'
        '              </div>\n'
        '            </div>\n'
        '          </div>\n'
        '        </dialog>'
    )
    assert template_dialog_old in page, 'expected template dialog block in source HTML'
    page = page.replace(template_dialog_old, template_dialog_new, 1)
    page = page.replace('<div class="template-grid" id="template-list"></div>',
                        '<div class="template-tools"><button id="resume-draft" class="secondary" type="button" hidden>继续上次制作</button>' + search_button + fav_filter_btn + '</div>\n'
                        '        <form id="template-search" class="template-search" role="search" aria-label="搜索模板" hidden>'
                        '<input id="template-search-input" type="search" placeholder="搜索模板名、菜品或风格" '
                        'aria-label="搜索模板名或分类" enterkeyhint="search" autocomplete="off" maxlength="80">'
                        '<button id="template-search-clear" class="text-button" type="button" disabled>清空</button></form>\n'
                        '        <p id="template-search-status" class="template-search-status" role="status"></p>\n'
                        '        <div class="template-grid" id="template-list"></div>', 1)
    page = page.replace('<footer>本地预览 · 静态网红形象与配音</footer>',
                        '<footer id="app-footer" class="app-footer"><p>© 星造娱乐传媒(深圳)有限公司 版权所有</p></footer>', 1)
    page = page.replace('      <p id="message" role="status" hidden></p>',
                        (SOURCE / 'account.html').read_text(encoding='utf-8') + '\n      <p id="message" role="status" hidden></p>', 1)
    page = page.replace('<meta name="color-scheme" content="light">', '<meta name="color-scheme" content="light dark">', 1)
    page = page.replace('<link rel="stylesheet" href="/style.css">',
                        '<link rel="stylesheet" href="/style.css">\n  <link rel="stylesheet" href="/mobile.css">', 1)
    page = page.replace('<small>STELLAR GEN</small>', '', 1)
    promo_banner = (
        '<div id="template-promo-banner" class="promo-banner" role="region" aria-label="热门活动展示">'
        '<div id="promo-track" class="promo-track">'
        '<article class="promo-slide" data-promo-action="create">'
        '<img src="/template-media/bbq-sizzle.jpg" alt="">'
        '<div class="promo-scrim">'
        '<span class="promo-badge">限时活动</span>'
        '<strong>门店爆品视频 · 传图即拍同款</strong>'
        '<p>上传实拍图与门店资料，一键生成探店成片</p>'
        '<span class="promo-cta">立即制作 ›</span>'
        '</div></article>'
        '<article class="promo-slide" data-promo-action="category" data-promo-target="氛围慢拍">'
        '<img src="/template-media/cafe-dessert.jpg" alt="">'
        '<div class="promo-scrim">'
        '<span class="promo-badge">专题推荐</span>'
        '<strong>咖啡烘焙 · 氛围慢拍合集</strong>'
        '<p>温柔光感搭配自然口播，轻松提升到店核销</p>'
        '<span class="promo-cta">逛逛模板 ›</span>'
        '</div></article>'
        '<article class="promo-slide" data-promo-action="store">'
        '<img src="/template-media/hotpot-boil.jpg" alt="">'
        '<div class="promo-scrim">'
        '<span class="promo-badge">效率指南</span>'
        '<strong>先建门店档案 · 下次一点套用</strong>'
        '<p>保存店名、门店图与招牌菜品，不用反复重填</p>'
        '<span class="promo-cta">去存门店 ›</span>'
        '</div></article>'
        '</div>'
        '<div id="promo-dots" class="promo-dots" aria-label="活动轮播切换">'
        '<button type="button" data-promo-index="0" aria-label="活动 1" aria-current="true"></button>'
        '<button type="button" data-promo-index="1" aria-label="活动 2" aria-current="false"></button>'
        '<button type="button" data-promo-index="2" aria-label="活动 3" aria-current="false"></button>'
        '</div></div>\n        '
    )
    page = page.replace('<div class="heading template-heading"><h1 id="templates-title">探店视频模板</h1><p>先看样片，再换成自己的门店和菜品照片。</p></div>',
                        promo_banner + '<div class="heading template-heading"><h1 id="templates-title">探店视频模板</h1><button id="blank-project" class="text-button blank-inline-action" type="button">从照片开始</button></div>', 1)
    page = page.replace('<button id="back" class="text-button back" hidden>‹ 保存并返回总览</button>',
                        '<div class="flow-location"><button id="back" class="text-button back" hidden>‹ 保存并返回</button>'
                        '<span id="studio-stage" hidden></span></div>', 1)
    page = page.replace('<h1 id="overview-title">探店视频工作区</h1><p>按任意顺序填写，保存后随时回来补充。</p>',
                        '<h1 id="overview-title">视频制作台</h1><p class="studio-subtitle">选模板、传照片、填名称，其余由 AI 自动完成</p>', 1)
    quick_workbench = (
        '<div id="quick-studio" class="quick-studio">'
        '<div class="quick-template-card" id="quick-template-card">'
        '<img id="quick-template-cover" class="quick-template-cover" alt="" hidden>'
        '<div class="quick-template-body"><span class="quick-kicker">当前模板</span>'
        '<strong id="quick-template-name">自由智能制作</strong>'
        '<small id="quick-template-meta">AI 自动编排分镜与节奏</small>'
        '<button id="quick-use-footage" class="text-button" type="button" hidden>用已有实拍剪辑</button></div>'
        '<button id="quick-change-template" class="quick-change-btn" type="button">换模板</button></div>'

        '<div class="studio-card" id="quick-info-card">'
        '<div class="studio-card-head quick-info-head"><span id="quick-step-1" class="studio-step-pill is-current">01</span>'
        '<div class="studio-card-title"><strong>基础资料</strong><small id="quick-info-summary">选预设或填名称，AI 自动写脚本</small></div>'
        '<button type="button" id="quick-pick-preset" class="quick-preset-btn">选用预设</button>'
        '<button type="button" class="studio-collapse-btn" data-collapse-card="quick-info-card" aria-expanded="true" aria-label="收起或展开基础资料">'
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg></button></div>'
        '<div class="studio-card-body"><div class="studio-card-inner">'
        '<label class="quick-field"><span>门店名称</span><input id="quick-shop-name" maxlength="20" placeholder="例如 河岸咖啡"></label>'
        '<label class="quick-field"><span>主推菜品 / 产品</span><input id="quick-dish-name" maxlength="20" placeholder="例如 桂花拿铁"></label>'
        '<label class="quick-field"><span>补充卖点或要求 <em>选填</em></span><input id="quick-idea" maxlength="120" placeholder="一句话说明想突出的特色，不填由 AI 自动策划"></label>'
        '</div></div>'
        '</div>'

        '<div class="studio-card" id="quick-photos-card">'
        '<div class="studio-card-head"><span id="quick-step-2" class="studio-step-pill">02</span>'
        '<div class="studio-card-title"><strong>上传实拍照片</strong><small id="quick-photo-status">门店与菜品照各传 1 张即可</small></div>'
        '<button type="button" class="studio-collapse-btn" data-collapse-card="quick-photos-card" aria-expanded="true" aria-label="收起或展开上传实拍照片">'
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg></button></div>'
        '<div class="studio-card-body"><div class="studio-card-inner">'
        '<div id="quick-env-group" class="quick-photo-group"><div class="quick-photo-label"><span>门店环境照</span><small id="quick-env-badge">待上传</small></div>'
        '<div id="quick-env-strip" class="quick-film"></div>'
        '<label id="quick-env-choice" class="quick-field" hidden><span>本条视频使用的环境照</span><select id="quick-env-photo"></select></label>'
        '<div class="quick-photo-actions">'
        '<button type="button" id="quick-env-album" class="quick-upload-btn">从相册添加</button>'
        '<button type="button" id="quick-env-camera" class="quick-upload-btn">相机拍摄</button></div></div>'
        '<div id="quick-prod-group" class="quick-photo-group"><div class="quick-photo-label"><span>主推菜品 / 产品照</span><small id="quick-prod-badge">待上传</small></div>'
        '<div id="quick-prod-strip" class="quick-film"></div>'
        '<label id="quick-prod-choice" class="quick-field" hidden><span>本条视频使用的产品照</span><select id="quick-prod-photo"></select></label>'
        '<div class="quick-photo-actions">'
        '<button type="button" id="quick-prod-album" class="quick-upload-btn">从相册添加</button>'
        '<button type="button" id="quick-prod-camera" class="quick-upload-btn">相机拍摄</button></div></div>'
        '</div></div>'
        '</div>'

        '<div class="studio-card studio-ai-card" id="quick-ai-card">'
        '<div class="studio-card-head quick-host-head">'
        '<span id="quick-step-3" class="studio-step-pill">03</span>'
        '<div class="studio-card-title"><strong>出镜人物</strong><small id="quick-ai-summary">纯实拍无人物 · 竖屏 9:16</small></div>'
        '<button type="button" class="studio-collapse-btn" data-collapse-card="quick-ai-card" aria-expanded="true" aria-label="收起或展开出镜人物">'
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg></button></div>'
        '<div class="studio-card-body"><div class="studio-card-inner">'
        '<div id="quick-host-box" class="quick-host-box">'
        '<div class="quick-host-toolbar">'
        '<div class="quick-host-tabs" role="tablist" aria-label="人物显示范围">'
        '<button type="button" role="tab" data-host-scope="all" aria-selected="true">全部</button>'
        '<button type="button" role="tab" data-host-scope="saved" aria-selected="false">收藏</button></div>'
        '<button type="button" id="quick-upload-portrait" class="quick-upload-pill">＋ 上传形象</button>'
        '</div>'
        '<div id="quick-avatar-list" class="quick-avatar-list" role="radiogroup" aria-label="出镜人物选择"></div>'
        '<label id="quick-consent-field" hidden><input type="checkbox" id="quick-portrait-consent">我已取得照片中人物的授权，同意用其肖像生成本条视频。</label>'
        '</div>'
        '<div class="quick-ai-options">'
        '<div class="quick-ratio-switch" role="group" aria-label="成片画幅">'
        '<button type="button" data-quick-ratio="9:16" aria-pressed="true">竖屏 9:16</button>'
        '<button type="button" data-quick-ratio="16:9" aria-pressed="false">横屏 16:9</button></div>'
        '<button type="button" id="quick-price-pill" class="quick-price-pill" hidden></button></div>'
        '<div id="quick-duration-switch" class="quick-duration-switch" role="group" aria-label="成片时长" hidden>'
        '<button type="button" data-paid-seconds="15" aria-pressed="true">15 秒</button>'
        '<button type="button" data-paid-seconds="30" aria-pressed="false">30 秒</button>'
        '<button type="button" data-paid-seconds="60" aria-pressed="false">60 秒</button></div>'
        '<div id="quick-script-box" class="quick-script-box">'
        '<div class="quick-script-head"><strong>口播文案</strong>'
        '<button type="button" id="quick-rewrite-script" class="quick-ai-copy-btn">AI 一键生成</button></div>'
        '<textarea id="quick-copy-input" class="quick-copy-input" rows="5" maxlength="192" aria-label="口播文案" placeholder="留空会按模板和门店资料自动写稿，也可以填写自己的口播。"></textarea>'
        '<div class="quick-copy-foot"><small id="quick-copy-budget">生成前可以修改口播</small><span id="quick-copy-count" class="quick-copy-count">0 / 192</span></div></div>'
        '</div></div>'
        '</div>'

        '<div class="quick-generate-dock">'
        '<button id="quick-generate" class="primary quick-generate-btn" type="button">生成视频</button>'
        '<p id="quick-ai-note" class="hint quick-ai-note" hidden></p>'
        '<button id="quick-login-prompt" class="text-button quick-login-link" type="button" hidden>去登录 / 开通出片服务 ›</button>'
        '</div>'
        '<dialog id="quick-preset-dialog" aria-labelledby="quick-preset-title">'
        '<div class="auth-sheet">'
        '<div class="split auth-head">'
        '<div><h2 id="quick-preset-title">选用门店预设</h2>'
        '<p class="hint">点选一次即可自动带入门店资料、环境照与产品图</p></div>'
        '<button type="button" id="quick-preset-close" class="sheet-close-x" aria-label="关闭预设选择"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg></button>'
        '</div>'
        '<div id="quick-preset-body" class="quick-preset-body"></div>'
        '<button type="button" id="quick-preset-manage" class="secondary block">去「门店资料」编辑或新增 ›</button>'
        '</div>'
        '</dialog>'
        '</div>'
        '<div id="studio-legacy-bridge" hidden>'
        '<div class="draft-overview"><div class="draft-overview-title"><h2 id="draft-title">探店视频</h2>'
        '<span id="draft-format">9:16 竖屏</span></div><p class="active-template" id="active-template" hidden></p>'
        '<div id="draft-shot-slots" class="draft-shot-slots" aria-label="分镜素材装配轨"></div>'
        '<p id="draft-progress-text">已准备 0 / 4 项</p>'
        '<progress id="draft-progress" max="4" value="0" aria-label="素材与文案准备进度"></progress>'
        '<button id="draft-primary" class="primary" type="button" disabled>添加门店照片</button></div>'
    )
    page = page.replace('<p class="active-template" id="active-template" hidden></p>', quick_workbench, 1)
    page = page.replace('        </nav>\n      </section>\n      <section id="store"',
                        '        </nav>\n        </div>\n      </section>\n      <section id="store"', 1)
    page = page.replace('<strong>AI 网红</strong>', '<strong>出镜形象</strong>', 1)
    page = page.replace('<strong>生成视频</strong>', '<strong>核对并生成</strong>', 1)
    page = page.replace('<div class="work-grid" id="history-list"></div>',
                        '<div id="work-filters" class="work-filters" aria-label="作品状态筛选" hidden>'
                        '<button type="button" data-work-filter="all" aria-pressed="true">全部</button>'
                        '<button type="button" data-work-filter="processing" aria-pressed="false">制作中</button>'
                        '<button type="button" data-work-filter="ready" aria-pressed="false">已完成</button>'
                        '<button type="button" data-work-filter="failed" aria-pressed="false">失败</button></div>'
                        '<div class="work-grid" id="history-list"></div>'
                        '<p id="history-filter-empty" class="hint" role="status" hidden>这个状态下还没有作品。</p>'
                        '<div id="history-empty" class="history-empty" hidden><h2>还没有作品</h2>'
                        '<p>提交后可以在这里查看进度、保存和分享成片。</p>'
                        '<button id="history-create" class="primary" type="button">去制作</button></div>', 1)
    page = page.replace('<section id="job" hidden>', '<section id="job" hidden>'
                        '<button id="job-history" class="text-button back" type="button">‹ 返回作品</button>', 1)
    page = page.replace('<ol id="job-pipeline" class="job-pipeline" aria-label="成片处理阶段">\n'
                        '            <li data-job-stage="QUEUED"><span>1</span>排队准备</li>\n'
                        '            <li data-job-stage="VOICE"><span>2</span>语音配音</li>\n'
                        '            <li data-job-stage="AVATAR"><span>3</span>数字人口播</li>\n'
                        '            <li data-job-stage="RENDER"><span>4</span>合成成片</li>\n'
                        '          </ol>\n'
                        '          <p>可以先离开，稍后到「作品」查看进度。</p>\n'
                        '        </div>',
                        '<div class="job-wait-head">'
                        '<strong id="job-wait-title">正在生成探店视频…</strong>'
                        '<span id="job-progress-pct" class="job-progress-pct">25%</span>'
                        '</div>'
                        '<div class="job-progress-track" aria-hidden="true">'
                        '<div id="job-progress-fill" class="job-progress-fill"></div>'
                        '</div>'
                        '<p class="job-wait-tip">正在生成中，请勿退出页面，完成后将自动展示成片。</p>\n'
                        '        </div>\n'
                        '        <button id="job-delete" class="secondary block profile-logout-btn job-delete-bottom" type="button" hidden>删除该作品</button>', 1)
    page = re.sub(r'^ *<button [^\n]*data-screenshot="(?:environment|product)"[^\n]*\n', '', page, flags=re.M)
    page = page.replace('手机拍摄', '相机拍摄')
    page = page.replace('在大众点评打开门店照片并截屏，回到这里选择截图。', '截图也可从相册添加，出片时由后台自动识别并裁剪。')
    page = page.replace('可填写当前菜品并添加实拍，或从下方产品库直接切换。', '可先编辑当前菜品并添加实拍，也可直接切换下方产品库。')
    page = page.replace('可从菜品库选用，或提取点评截图里的菜品图。', '可从产品库选用，也可以拍摄或从相册添加新照片。')
    page = page.replace('<div class="film" id="product-film"></div>', '<h2>产品照片</h2><div class="film" id="product-film"></div>')
    page = page.replace('<button class="secondary" type="button" id="dianping-dish" hidden>',
        '<input id="product-camera-files" type="file" accept="image/*" capture="environment" hidden>\n'
        '            <button id="product-camera" class="secondary" type="button">相机拍摄</button>\n'
        '            <button id="product-album" class="secondary" type="button">从相册添加</button>\n'
        '            <button class="secondary" type="button" id="dianping-dish" hidden>')
    page = page.replace('<label>AI 生成产品图<textarea id="product-prompt" maxlength="300" placeholder="描述产品外观、摆盘或背景"></textarea></label>',
        '<p class="hint">截图也可从相册添加，出片时由后台自动识别并裁剪。</p>\n'
        '          <div class="creative-tools"><h2>AI 文生图</h2>\n'
        '          <label>一句话描述产品<textarea id="product-prompt" maxlength="300" placeholder="例如 长沙老字号小炒黄牛肉，用老式钵碗盛装"></textarea></label>\n'
        '          <button id="optimize-product" class="secondary" type="button">优化绘图提示词</button>\n'
        '          <div id="product-prompt-result" hidden>\n'
        '            <label>Midjourney / 即梦提示词<textarea id="optimized-product" rows="5" maxlength="450"></textarea></label>\n'
        '            <button id="copy-product-prompt" class="text-button" type="button">复制提示词</button>\n'
        '          </div><p id="product-prompt-status" class="hint" role="status" hidden></p>')
    page = page.replace('id="generate-product" class="secondary ai-button">生成产品图</button>',
                        'id="generate-product" class="secondary ai-button">用提示词生成产品图</button></div>')
    page = page.replace('按模板生成口播', '生成口播文案')
    page = page.replace('<h2>口播文案</h2><div id="lines"></div>',
                        '<h2>完整视频分镜</h2><div id="lines"><label>分镜与口播<textarea id="studio-storyboard" rows="9" maxlength="1200" placeholder="生成后可在这里修改画面、运镜和口播。"></textarea></label></div>')
    page = page.replace('当前可用模板生成文案。出片服务启用文案模型后可使用 AI 优化。', '可编辑画面、运镜和口播。修改台词时请保留口播标签。')
    page = page.replace('确认文案和素材，生成带旁白与字幕的竖屏视频。', '提交前请核对图片、分镜、画幅和费用。')
    page = page.replace('<h1>生成探店视频</h1>', '<h1>确认出片</h1>', 1)
    page = page.replace('<h2>出片内容</h2>', '<h2>分镜与口播</h2>', 1)
    page = page.replace('<label>视频模型<select id="video-model"></select></label>',
                        '<label hidden>视频模型<select id="video-model"></select></label>\n'
                        '          <label>输出画幅<select id="output-ratio"><option value="9:16" selected>竖屏 9:16（默认）</option><option value="16:9">横屏 16:9</option></select></label>\n'
                        '          <label id="paid-duration-field" hidden>成片时长<select id="paid-duration">'
                        '<option value="15" selected>15 秒</option><option value="30">30 秒</option><option value="60">60 秒</option></select></label>')
    page = page.replace('<div class="split checkout-price"><span>本条视频</span><output id="checkout-price" aria-live="polite"></output></div>',
                         '<div class="split checkout-price"><span id="checkout-label">生成费用</span><output id="checkout-price" aria-live="polite">待开通</output></div>\n'
                         '          <p id="make-service-note" class="hint">设备开通出片服务后可提交生成。</p>\n'
                         '          <button type="button" id="make-login-prompt" class="secondary make-login-prompt" hidden>去登录 / 开通服务</button>\n'
                         '          <div id="make-billing" class="make-billing" aria-label="钱包" aria-live="polite" hidden>\n'
                        '            <div class="make-billing-row"><span>可用余额</span><output id="make-balance">暂不可查</output></div>\n'
                        '            <div class="make-billing-row"><span>生成中预占</span><output id="make-held">¥0.00</output></div>\n'
                         '          </div>')
    page = page.replace('>一键生成视频</button>', '>提交生成</button>', 1)
    return page


def prepare_assets(work):
    backend_origin = os.environ.get("STELLAR_ANDROID_BACKEND_URL", "").removesuffix("/")
    if backend_origin:
        parsed = urlsplit(backend_origin)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.port == 0 or parsed.username is not None
                or parsed.password is not None or parsed.path or parsed.query or parsed.fragment
                or any(char.isspace() for char in backend_origin)
                or not re.fullmatch(r"https://[\w.\[\]:-]+", backend_origin, re.ASCII)):
            raise ValueError("STELLAR_ANDROID_BACKEND_URL must be an HTTPS origin without a path or credentials")
    assets = work / "assets" / "studio"
    assets.mkdir(parents=True)
    shutil.copytree(ROOT / "miniprogram" / "assets", assets / "studio-assets")
    shutil.copytree(ROOT / "server" / "template-media", assets / "template-media")
    for name in ("style.css", "studio.js", "screenshot-regions.js", "fixed-remix.js"):
        shutil.copy2(ROOT / "preview" / name, assets / name)
    shutil.copy2(SOURCE / "client.js", assets / "android-client.js")
    shutil.copy2(SOURCE / "mobile.css", assets / "mobile.css")
    page = (ROOT / "preview" / "index.html").read_text(encoding="utf-8")
    page = android_layout(page)
    if backend_origin:
        page = page.replace("</head>", f'<meta name="stellar-service-origin" content="{escape(backend_origin)}">\n</head>', 1)
    page = "\n".join(line for line in page.splitlines() if "fonts.google" not in line and "fonts.gstatic.com" not in line)
    page = page.replace("<meta charset=\"utf-8\">", """<meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: https:; media-src 'self' blob: https:; connect-src 'self' blob: https:; frame-src 'none'; object-src 'none'">""")
    page = page.replace('<script src="/studio.js" defer></script>',
                        '<script src="/screenshot-regions.js" defer></script>\n'
                        '  <script src="/android-client.js" defer></script>\n'
                        '  <script src="/studio.js" defer></script>')
    page = page.replace("在大众点评打开门店照片并截屏，回到这里选择截图。", "在其他 App 截屏，回到这里从本地相册选择。")
    page = page.replace("或提取点评截图里的菜品图。", "或提取系统截图里的菜品图。")
    page = page.replace("在小红书打开获授权的出镜照并截屏，再选择截图。", "可使用内置形象，也可从系统截图提取人像。")
    (assets / "index.html").write_text(page, encoding="utf-8")
    templates = json.loads(run("node", "-e",
        "process.stdout.write(JSON.stringify(require('./server/templates').listTemplates('" + ORIGIN + "')))",
        capture=True))
    people = [
        ("host-street", "小满", "青年 · 女 · 东亚", "女", "青年", "东亚", "浅肤色", "抖音探店"),
        ("host-cafe", "阿岸", "青年 · 男 · 东亚", "男", "青年", "东亚", "浅肤色", "小红书日常"),
        ("host-bistro", "露西亚", "青年 · 女 · 东亚", "女", "青年", "东亚", "中等肤色", "INS 生活方式"),
        ("host-mara", "玛拉", "中年 · 女 · 非裔", "女", "中年", "非裔", "深肤色", "INS 生活方式"),
        ("host-daniel", "丹尼尔", "银龄 · 男 · 欧洲", "男", "银龄", "欧洲", "浅肤色", "INS 生活方式"),
    ]
    avatars = [
        dict(id=ident, name=name, description=desc, gender=gender, age=age, look=look, skin=skin, style=style,
             url=f"{ORIGIN}/studio-assets/{ident}.jpg")
        for ident, name, desc, gender, age, look, skin, style in people
    ]
    catalog = dict(templates=templates, avatars=avatars,
                   languages=[dict(id="zh", name="普通话"), dict(id="en", name="英语")],
                   voices=[dict(id="natural", name="自然讲解"), dict(id="crisp", name="清亮活泼"), dict(id="soft", name="温柔舒缓")],
                   accents=[dict(id="standard", name="标准发音", available=True)],
                   videoModels=[dict(id="standard", name="标准 · 竖屏探店")])
    (assets / "catalog.json").write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
    return assets.parent


def signing(java_bin):
    folder = TOOLS / "signing"
    folder.mkdir(parents=True, exist_ok=True)
    key = folder / "stellar-gen-release.p12"
    password = folder / "keystore-password"
    if not key.exists():
        if not password.exists():
            with password.open("x", encoding="ascii") as handle:
                handle.write(secrets.token_urlsafe(36) + "\n")
        run(java_bin / "keytool.exe", "-genkeypair", "-alias", "stellar-gen",
            "-keystore", key, "-storetype", "PKCS12", "-keyalg", "RSA", "-keysize", 3072,
            "-validity", 10000, "-dname", "CN=Stellar Gen Android",
            "-storepass:file", password, "-keypass:file", password)
    if not password.exists():
        raise SystemExit("Existing signing key requires its original password file.")
    return key, password


def build():
    java_bin = find_file(TOOLS / "jdk", "*/bin/javac.exe").parent
    sdk = TOOLS / "sdk"
    android_jar = find_file(sdk, "android-35/android.jar")
    build_tools = find_file(sdk, "*/aapt2.exe").parent
    manifest = SOURCE / "AndroidManifest.xml"
    version = ET.parse(manifest).getroot().attrib["{http://schemas.android.com/apk/res/android}versionName"]
    target = ROOT / "dist" / f"stellar-gen-android-v{version}.apk"
    target.parent.mkdir(exist_ok=True)
    alipay = Path(os.environ.get("STELLAR_ALIPAY_AAR", TOOLS / "dependencies/alipaysdk-android-15.8.42.aar"))
    if not alipay.is_file() or hashlib.sha256(alipay.read_bytes()).hexdigest() != "a6c301708b59a3a7cda843cf02e7b3b0b44afd96819f0a18890322e9868abf28":
        raise SystemExit("Set STELLAR_ALIPAY_AAR to the verified alipaysdk-android-15.8.42.aar from Maven Central")
    with tempfile.TemporaryDirectory(prefix="stellar-apk-") as temp:
        work = Path(temp)
        res = work / "res" / "drawable-nodpi"
        res.mkdir(parents=True)
        shutil.copy2(ROOT / "miniprogram" / "assets" / "stellar-logo.png", res / "stellar_logo.png")
        sdk_jar = work / 'alipay.jar'
        merged = work / 'AndroidManifest.xml'
        with zipfile.ZipFile(alipay) as aar:
            sdk_jar.write_bytes(aar.read('classes.jar'))
            for member in aar.namelist():
                if re.fullmatch(r'res/values(?:-[A-Za-z]+)*/values\.xml', member):
                    dest = work / member
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(aar.read(member))
            main = ET.parse(manifest).getroot()
            sdk_manifest = ET.fromstring(aar.read('AndroidManifest.xml'))
            android = '{http://schemas.android.com/apk/res/android}'
            permissions = {node.get(android + 'name') for node in main.findall('uses-permission')}
            for entry in sdk_manifest.findall('uses-permission'):
                if entry.get(android + 'name') not in permissions:
                    main.insert(2, entry)
            child_queries = sdk_manifest.find('queries')
            if child_queries is not None:
                main.insert(2, child_queries)
            for entry in sdk_manifest.find('application'):
                if entry.tag in {'activity', 'uses-library'}:
                    main.find('application').append(entry)
            ET.register_namespace('android', 'http://schemas.android.com/apk/res/android')
            ET.ElementTree(main).write(merged, encoding='utf-8', xml_declaration=True)
        assets = prepare_assets(work)
        run(build_tools / "aapt2.exe", "compile", "--dir", res.parent, "-o", work / "res.zip")
        linked = work / "linked.apk"
        gen = work / 'gen'
        gen.mkdir()
        run(build_tools / "aapt2.exe", "link", "-I", android_jar, "--manifest", merged,
            '--java', gen, '--extra-packages', 'com.alipay.sdk', "-A", assets, "-o", linked, work / "res.zip")
        classes = work / "classes"
        classes.mkdir()
        run(java_bin / "javac.exe", "-encoding", "UTF-8", "--release", "8", "-classpath", os.pathsep.join(map(str, (android_jar, sdk_jar))),
            "-d", classes, *sorted((SOURCE / "src").rglob("*.java")), *sorted(gen.rglob('*.java')))
        run(java_bin / "java.exe", "-cp", build_tools / "lib" / "d8.jar", "com.android.tools.r8.D8",
            "--min-api", "29", "--lib", android_jar, "--output", work, sdk_jar, *sorted(classes.rglob("*.class")))
        unsigned = work / "unsigned.apk"
        with zipfile.ZipFile(linked) as resources, zipfile.ZipFile(unsigned, "w") as apk:
            for entry in resources.infolist():
                apk.writestr(entry.filename, resources.read(entry), compress_type=entry.compress_type)
            for dex in sorted(work.glob('classes*.dex')):
                apk.write(dex, dex.name, compress_type=zipfile.ZIP_DEFLATED)
        aligned = work / "aligned.apk"
        run(build_tools / "zipalign.exe", "-f", "4", unsigned, aligned)
        key, password = signing(java_bin)
        signer = build_tools / "lib" / "apksigner.jar"
        signed = work / "signed.apk"
        run(java_bin / "java.exe", "-jar", signer, "sign", "--ks", key, "--ks-key-alias", "stellar-gen",
            "--ks-pass", "file:" + str(password), "--out", signed, aligned)
        run(java_bin / "java.exe", "-jar", signer, "verify", "--verbose", signed)
        run(build_tools / "zipalign.exe", "-c", "4", signed)
        shutil.copy2(signed, target)
    print(target)
    print("SHA-256:", hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == "__main__":
    build()

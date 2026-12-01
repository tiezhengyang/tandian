"""Build the Android APK with the installed JDK and Android SDK command-line tools."""

import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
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
        "模板": '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M9 9v11"/>',
        "制作": '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M12 9v6m-3-3h6"/>',
        "作品": '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m10 9 5 3-5 3z"/>',
    }
    pattern = r'      <nav aria-label="工作区">\n(.*?)\n      </nav>\n'
    match = re.search(pattern, page, re.S)
    if not match:
        raise ValueError("Shared navigation markup changed; update the Android layout adapter")
    buttons = match[1]
    for old, label in (("模板", "模板"), ("制作", "制作"), ("我的作品", "作品")):
        icon = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + icons[label] + '</svg>'
        buttons = buttons.replace(f'>{old}</button>', f'>{icon}<span>{label}</span></button>', 1)
    account_button = ('<button type="button" id="account-open" class="nav-item account-open" aria-haspopup="dialog" aria-controls="android-account">'
                      '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="8" r="3.2"/>'
                      '<path d="M5.5 20v-1a6.5 6.5 0 0 1 13 0v1"/></svg><span>我的<small id="home-wallet-balance" aria-live="polite" hidden></small></span></button>')
    nav = ('  <nav id="app-nav" class="app-nav" aria-label="底部导航">\n'
           + buttons + '\n        ' + account_button + '\n  </nav>\n')
    page = page[:match.start()] + page[match.end():]
    page = page.replace('</body>', nav + '</body>', 1)
    page = page.replace('<body>', '<body class="android-client">', 1)
    search_button = ('<button type="button" id="template-search-toggle" class="template-search-toggle" '
                     'aria-label="搜索模板" aria-expanded="false" aria-controls="template-search">'
                     '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.5"/>'
                     '<path d="m15.5 15.5 4.5 4.5"/></svg><span>搜索</span></button>')
    page = page.replace('</header>', '  ' + search_button + '\n    </header>', 1)
    page = page.replace('<div class="template-grid" id="template-list"></div>',
                        '<form id="template-search" class="template-search" role="search" aria-label="搜索模板" hidden>'
                        '<input id="template-search-input" type="search" placeholder="搜索模板名或分类" '
                        'aria-label="搜索模板名或分类" enterkeyhint="search" autocomplete="off" maxlength="80">'
                        '<button id="template-search-clear" class="text-button" type="button" disabled>清空</button></form>\n'
                        '        <p id="template-search-status" class="template-search-status" role="status"></p>\n'
                        '        <div class="template-grid" id="template-list"></div>', 1)
    page = page.replace('<footer>本地预览 · 静态网红形象与配音</footer>',
                        '<footer id="app-footer" class="app-footer"><p>© 星造娱乐传媒(深圳)有限公司 版权所有</p></footer>', 1)
    page = page.replace('</body>', (SOURCE / 'account.html').read_text(encoding='utf-8') + '</body>', 1)
    page = page.replace('<meta name="color-scheme" content="light">', '<meta name="color-scheme" content="dark">', 1)
    page = page.replace('<link rel="stylesheet" href="/style.css">',
                        '<link rel="stylesheet" href="/style.css">\n  <link rel="stylesheet" href="/mobile.css">', 1)
    page = page.replace('<h1 id="templates-title">探店视频模板</h1><p>先看样片，再换成自己的门店和菜品照片。</p>',
                        '<p class="desk-label">01 / 模板库</p><h1 id="templates-title">选个模板，开始拍</h1>'
                        '<p>点卡片直接播放，喜欢就复刻。</p>', 1)
    page = page.replace('<h1 id="overview-title">', '<p class="desk-label">02 / 制作台</p><h1 id="overview-title">', 1)
    page = page.replace('<h1>我的作品</h1>', '<p class="desk-label">03 / 作品集</p><h1>我的作品</h1>', 1)
    page = re.sub(r'^ *<button [^\n]*data-screenshot="(?:environment|product)"[^\n]*\n', '', page, flags=re.M)
    page = page.replace('手机拍摄', '相机拍摄')
    page = page.replace('在大众点评打开门店照片并截屏，回到这里选择截图。', '截图也可从相册添加，出片时由后台自动识别并裁剪。')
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
    page = page.replace('当前可用模板生成文案。出片服务启用文案模型后可使用 AI 优化。', '将画面、运镜和口播合成一份分镜，可编辑后直接出片。')
    page = page.replace('确认文案和素材，生成带旁白与字幕的竖屏视频。', '确认素材、完整分镜与画幅，再生成视频。')
    page = page.replace('<label>视频模型<select id="video-model"></select></label>',
                        '<label hidden>视频模型<select id="video-model"></select></label>\n'
                        '          <label>输出画幅<select id="output-ratio"><option value="9:16" selected>竖屏 9:16（默认）</option><option value="16:9">横屏 16:9</option></select></label>')
    # Generation page: price, live balance and the in-flight reservation must be
    # visible at a glance; unavailable durations are labelled and not orderable.
    page = page.replace('<div class="split checkout-price"><span>本条视频</span><output id="checkout-price" aria-live="polite"></output></div>',
                        '<div class="split checkout-price"><span>本条视频 · 15 秒</span><output id="checkout-price" aria-live="polite">¥9.90</output></div>\n'
                        '          <div class="make-billing" aria-label="钱包" aria-live="polite">\n'
                        '            <div class="make-billing-row"><span>可用余额</span><output id="make-balance">暂不可查</output></div>\n'
                        '            <div class="make-billing-row"><span>生成中预占</span><output id="make-held">¥0.00</output></div>\n'
                        '          </div>\n'
                        '          <p class="hint make-durations">15 秒可下单；30 秒（¥19.9/条）与 1 分钟（¥39.9/条）暂未开放，不可下单。</p>')
    return page


def prepare_assets(work):
    assets = work / "assets" / "studio"
    assets.mkdir(parents=True)
    shutil.copytree(ROOT / "miniprogram" / "assets", assets / "studio-assets")
    shutil.copytree(ROOT / "server" / "template-media", assets / "template-media")
    for name in ("style.css", "studio.js", "screenshot-regions.js"):
        shutil.copy2(ROOT / "preview" / name, assets / name)
    shutil.copy2(SOURCE / "client.js", assets / "android-client.js")
    shutil.copy2(SOURCE / "mobile.css", assets / "mobile.css")
    page = (ROOT / "preview" / "index.html").read_text(encoding="utf-8")
    page = android_layout(page)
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

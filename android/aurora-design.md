# 极光玻璃（Aurora Glass）Android 设计验收文档

本文记录极光玻璃版本的设计验收。当前 Android 手机端布局见项目根目录的 [DESIGN.md](../DESIGN.md)。

- 项目：流光智能探店 Android 版（WebView 壳 + 原生 insets 适配）
- 范围：`android/` 打包产物（`build.py` → `prepare_assets`）的 UI 可读性与布局验收标准
- 状态：**v1.0.3 已实现；Android 15 Pixel 7 验收通过**。打包回归已通过（完整 `node --test` 4 项，单项测试再次复跑通过）。下文原型色值和未勾选项目是设计参考或扩展测试计划，不是对已发包的逐像素描述。
- 依据：UI UX Pro Max skill（`D:/Zep/skills-source/ui-ux-pro-max`，commit `2de1134`）Glassmorphism 风格条目与 UX 指南（touch target 48dp、间距 ≥8px、对比度 4.5:1、reduced motion、焦点 3:1）；对比度数值为本文档用 WCAG 2.x 相对亮度公式实算（Python），非估算。

## 已交付实现与复验结果

- `android/mobile.css`：紫顶、蓝青环境光，主推照片叠高不透明度的紫粉渐变面板；其它信息卡保持深色。滤镜只用于浮动底栏与主推信息面板；背景不做滚动动画。底栏离 WebView 底部 10 CSS px，选中项使用 `#D9F1FF` 底与 `#14243E` 字，不使用下文原型中的紫粉选中项。主操作和导航 48 CSS px、模板卡按钮间距 8px。
- `build.py` 只在 Android 打包时注入 `color-scheme=dark`；`client.js` 只将连接入口移至顶栏并补充无障碍说明。`MainActivity.java` 仅调整系统栏外观，保留原生安全区与 IME 尺寸逻辑。未改 Web 预览、小程序、服务器或签名逻辑。
- 以实际实现的纯色令牌重算：白色主按钮 14.89:1，卡片说明（`#D1E6FA` / `#193253`）10.11:1，输入占位文字（`#B2C6DD` / `#102441`）8.90:1，青色焦点环（`#5CE4F0` / `#0E4C66`）6.15:1，底栏选中项 13.30:1。这些值不是整屏像素扫描或无障碍认证。
- Pixel 7 / API 35：正常 WebView 区域为 `(0,136)–(1080,2337)`；停靠键盘打开时下缘止于 `y=1517`，焦点框位于其上，应用底栏隐藏，退出键盘后返回模板页。
- 证据：`D:/Zep/Android/smoke/aurora-v1.0.3-templates.png` 和 `D:/Zep/Android/smoke/aurora-v1.0.3-keyboard.png`。未覆盖实机矩阵、横屏、大字体、读屏或生产出片。

## 1. 原型设计参考

紫顶蓝青底的环境光分层 + 紫粉半透明焦点 + 白色胶囊主按钮 + 深色高不透明信息卡。

| 令牌 | 色值 | 用途 |
|---|---|---|
| 深紫顶 | `#181c42` | 页面背景顶部（状态栏区） |
| 蓝青中景 | `#0e536c` | 页面背景中下部（渐变底端） |
| 紫点缀 | `#9075ee` | 焦点环、选中态、少量图标/强调（**仅少量**） |
| 粉点缀 | `#df88c3` | 焦点环第二色、少量高光（**仅少量**） |
| 主按钮 | `#f5fbff` 底 + `#14243e` 字 | 白色胶囊（pill）主操作按钮 |
| 信息卡 | 深色、**足够不透明** | 面板/卡片，见 §4 不透明度规则 |
| 正文 | `#f2f5ff` 级近白 | 深色底上的主文字 |
| 次级文字 | `#c3cbe8` 级 | 深色底上的说明文字 |

明确排除：旧的藏蓝平涂（`#1b2347`/`#3c46c8` 桌面风）与暖纸色（`#f7f4ee`）都不是目标；`<meta name="color-scheme">` 必须为 `dark`，使 WebView 表单控件、滚动条、`color-scheme` 派生组件跟随深色。

## 2. 对比度验收（WCAG 2.x，实算值）

判定规则：正文 ≥ 4.5:1（AA），大字（≥24px 或 18.66px 粗体）≥ 3:1，非文字 UI 组件（图标、边框、焦点环、按钮轮廓）≥ 3:1。

### 2.1 必须通过（实算已验证）

| 组合 | 实算对比度 | 判定 |
|---|---|---|
| `#ffffff` on `#181c42`（顶） | 16.36:1 | 通过（AAA） |
| `#ffffff` on `#0e536c`（底） | 8.49:1 | 通过（AAA） |
| `#ffffff` on 信息卡 `#10142e` | 18.08:1 | 通过 |
| `#c3cbe8` 次级文字 on `#181c42` | 10.15:1 | 通过 |
| `#c3cbe8` on `#0e536c` | 5.27:1 | 通过 |
| `#14243e` on `#f5fbff`（胶囊按钮） | 14.89:1 | 通过 |
| `#9075ee` 图标/强调 on `#181c42` | 4.65:1 | 通过（文字与图标均可） |
| `#df88c3` 图标/强调 on `#181c42` | 6.58:1 | 通过 |
| `#9075ee` 图标 on 信息卡 `#10142e` | 5.14:1 | 通过 |
| `#df88c3` 图标 on 信息卡 | 7.27:1 | 通过 |
| 顶→底渐变全区间（`#181c42`→`#0e536c` 任意混合）白字 | 8.49–16.36:1 | 通过，渐变上文字无安全区问题 |
| 次级文字在渐变全区间 | 5.27–10.15:1 | 通过 |

### 2.2 禁止用法（实算会失败，写入实现约束）

| 组合 | 实算对比度 | 结论 |
|---|---|---|
| `#9075ee` 文字/图标 on `#0e536c` | **2.41:1** | 禁止：紫色点缀不得直接落在蓝青中景上 |
| `#df88c3` on `#0e536c` | 3.42:1 | 仅可作非文字大尺寸元素，正文/图标禁用 |
| 白字落在 a=0.15 白色玻璃（over `#0e536c`，混合后 `#326d82`） | 5.76:1 | 通过，但见 §4：这是**下限**，不是目标 |
| 次级文字落在 a=0.15 玻璃（over 中景） | **3.57:1** | 禁止：次级文字不得依赖低不透明度玻璃底 |
| 白字落在 a=0.30 玻璃（over 中景） | **3.95:1** | 禁止用于正文：玻璃越透越差，正文必须落在不透明卡上 |
| 白字 on `#f5fbff` 胶囊 | 1.04:1 | 禁止：胶囊上只允许深色字 `#14243e` |

### 2.3 焦点环（紫粉半透明焦点）

- 焦点环 = 紫/粉 tint 叠加在所在表面之上，与**所在表面**的对比度必须 ≥ 3:1。
- 实算：`#9075ee` 以 a=0.55 叠加 `#181c42` 得 `#5a4da1`，对比度 2.35:1 —— **不达标**；a=0.75 得 `#725fc3`，3.23:1 —— 达标。
- 验收规则：焦点环 tint 不透明度 ≥ 0.75（在深紫顶/信息卡表面），且在蓝青中景表面改用 `#df88c3` tint a ≥ 0.75（`#ab7bad` vs `#0e536c` = 2.49:1，仍不足，故**焦点环在蓝青中景上必须使用实色 `#9075ee`/`#df88c3` 描边或 2px 实色 outline，不允许半透明 tint**）。
- 焦点环落在白色胶囊按钮上：`#9075ee` 实色 vs `#f5fbff` = 2.95:1，**不足 3:1** —— 胶囊按钮的焦点环必须用 `#14243e` 深色 2px outline（14.89:1）或 `#9075ee` 加粗至 3px 并加 2px 白色 offset 分隔（以分隔后的整体可辨性为准，验收时以截图目检 + 3:1 计算双确认）。
- 焦点指示器最小 2 CSS px 周长（WCAG 2.2 AAA 焦点外观，作为增强目标）。

## 3. 玻璃（Glassmorphism）实现约束

依据 UI UX Pro Max `glassmorphism` 条目（backdrop blur 10–20px、translucent 10–30%、1px 浅色边框、contrast 4.5:1 检查、reduced-motion 要求）：

1. 允许玻璃的组件：底部导航栏、连接状态条（`.android-connection`）、悬浮操作元素、dialog 遮罩。
2. 玻璃参数：`backdrop-filter: blur(12px–18px)`（含 `-webkit-` 前缀）；底色 `rgba(255,255,255,0.12–0.20)`；边框 `1px solid rgba(255,255,255,0.20)`。
3. **正文文字不得直接落在玻璃上**（§2.2 已证 a=0.15 时次级文字仅 3.57:1）。玻璃组件内的文字必须满足：要么组件同时有不透明深色衬底（等效不透明度 ≥ 0.92 的深色卡），要么文字只用近白主文字且组件位于深紫顶区（实算 10.31:1 通过）。
4. 信息卡（`.panel`、`.template-card`、`.overview`、`.work-card` 等承载正文的容器）必须为**不透明深色**（如 `#10142e`/`#0f1b33`，或等效 alpha ≥ 0.92），不依赖 backdrop-filter。
5. 性能：`backdrop-filter` 仅允许出现在 ≤ 3 个常驻组件上；WebView 低端机降级规则：若 `backdrop-filter` 不可用，玻璃组件自动落到不透明深色底（`@supports not (backdrop-filter: blur(1px))` 回退），不得出现无衬底半透明。

## 4. 布局验收（Android 专属）

### 4.1 触控与间距（UI UX Pro Max：Android 48dp、间距 ≥8px）

| 项 | 标准 | 现状基线（`android/mobile.css`） |
|---|---|---|
| 主按钮/输入框/选择器命中区 | ≥ 48 CSS px 高（Android 48dp 等价，WebView 1:1） | `min-height:44px`（按钮/输入）——**目标提升至 48px**，测试断言 `min-height:48px` 已就位 |
| 底部导航项 | 整格可点，单项命中区 ≥ 48px 高；当前 `--nav-height:66px`、项 `min-height:50px` 保持 | 通过 |
| 相邻触控目标间距 | ≥ 8px | 模板卡 action-row `gap:6px`（12px 字号小按钮）——**验收要求：小按钮（<14px 字号）相邻间距 ≥ 8px，或保持 ≥44px 高度且中心距 ≥ 48px**；主操作行 `gap` 保持 ≥ 9px |
| 输入框字号 | ≥ 16px（防 Android 聚焦自动放大） | `font-size:16px` 已就位，保持 |
| 卡片内边距 | 信息卡 padding ≥ 12px；首卡（主推）≥ 15px | 保持 |

### 4.2 系统栏 / 安全区（原生 insets 负责，CSS 不得重复计算）

- 原生壳（`MainActivity.attachStudio`）：`decorFitsSystemWindows=false` + 容器 padding 吃掉 statusBars/navigationBars/displayCutout/IME；WebView 自身不内边距。
- 验收：CSS 中**不得出现** `env(safe-area-inset-*)` 与 `viewport-fit=cover`（测试已断言）；页面顶部内容距状态栏的距离由原生保证，CSS 只保证 `.top` 自身 ≥ 67px 高。
- 键盘：`adjustResize` + 原生 IME insets 收缩 WebView；`html[data-ime-open]` 时底部导航 `visibility:hidden`，`.shell` 底部 padding 收至 20px；矮屏（`max-height:510px`）聚焦输入时同样隐藏导航。验收：键盘打开时，聚焦输入框完整可见（`client.js setKeyboardVisible` 的 scrollIntoView 兜底），底部导航不遮挡任何可点元素。
- 回归验证工具：`android/tests/test_window_safe_area.py`（模拟器前台运行，断言 WebView 边界与 statusBars/navigationBars/ime 无重叠）。极光玻璃改动后**必须重跑**该测试（需模拟器环境，不在本文档范围内执行）。

### 4.3 底部导航（固定）

- `position:fixed; inset:auto 0 0`，`z-index:12`，高度 66px，三列等宽（模板/制作/作品），图标 22px + 12px 标签。
- 极光玻璃下：导航栏为玻璃组件（§3 参数），选中态 `aria-pressed=true` 用紫粉 tint 背景（a ≥ 0.75，§2.3）+ 近白文字；未选中文字 `#c3cbe8` 级（对玻璃混合后底色 ≥ 4.5:1，按 §3.3 规则验证）。
- 导航与内容重叠区：`.shell` 底部 padding = `nav-height + 24px`，键盘时 20px。

### 4.4 窄屏与断点

- `max-width:340px`：gutter 12px、模板卡封面 76px、卡内 padding 8px（已断言）。
- 主容器 `.shell` 最大 720px 居中（平板 WebView 场景）；`#templates`/`.overview` 全屏宽（`max-width:none`，已断言）。
- 文字流式：h1 `clamp(26px,7.7vw,36px)`；不得出现固定高度裁切文字（UI UX Pro Max：Text Reflow，Critical）。

### 4.5 动效与 reduced motion

- 环境光渐变、焦点过渡、导航切换动画总时长 ≤ 300ms；每屏动效元素 ≤ 2 个（UI UX Pro Max：Excessive Motion）。
- **必须**存在 `@media (prefers-reduced-motion: reduce)` 块（测试已断言）：关闭背景渐变位移/呼吸动画、焦点过渡改为即时、`scroll-behavior` 复位。
- 环境光分层实现建议：`body` 固定径向/线性渐变（`#181c42` → `#0e536c`，可加 10–15% 的 `#9075ee`/`#df88c3` 低强度光斑），**不随滚动位移**（避免视差晕动，UI UX Pro Max：Motion Sensitivity）；如需缓慢位移，reduced-motion 下必须静态。

## 5. 打包与构建回归（不碰签名、不碰业务 JS）

1. `build.py prepare_assets` 继续是唯一转换入口：改 `preview/index.html` 的 body class、注入 `mobile.css`、脚本顺序 `screenshot-regions.js → android-client.js → studio.js`、CSP `default-src 'self'`、移除 Google Fonts。
2. 样式修改优先落在 `android/mobile.css` 与 Android 打包注入段。连接入口和系统栏外观可以分别在 `client.js` 与 `MainActivity.java` 调整，但不改业务流程、安全区行为、Web 页面共享主题或签名逻辑。
3. 验收命令（本仓库，无模拟器）：
   - `node --test test/android-ui.test.js` —— v1.0.3 已通过。
   - `python -m py_compile android/build.py`。
4. 验收命令（有模拟器，另行执行）：`python android/tests/test_window_safe_area.py --adb <adb> --serial <serial> --avd <avd>`，另加 `--expect-ime` 键盘场景。
5. 视觉走查清单（截图目检，360×800 与 412×915 两档）：
   - [ ] 状态栏/导航栏区域无内容压盖，顶栏文字在深紫区
   - [ ] 底部导航玻璃下文字 ≥ 4.5:1，选中态可辨（焦点/选中 ≥ 3:1）
   - [ ] 白色胶囊按钮全页一致：`#f5fbff` 底 + `#14243e` 字，无白字胶囊
   - [ ] 信息卡不透明，滚动到蓝青中景区时卡片文字无透底
   - [ ] 紫粉点缀只出现在焦点/选中/少量图标，未大面积铺色
   - [ ] `prefers-reduced-motion: reduce`（开发者选项/系统设置模拟）下无背景位移动画
   - [ ] 键盘打开：输入框可见、导航隐藏、关闭键盘后恢复
   - [ ] 340px 窄屏（如 320dp 旧机）无横向滚动、无文字裁切

## 6. 与现有测试断言的对应关系

`test/android-ui.test.js` 第 97–107 行即本方案的机器可验子集：`color-scheme=dark`、`--aurora-cyan/--aurora-violet/--aurora-rose` 变量、`prefers-reduced-motion` 媒体查询、`.app-nav` 固定定位、`min-height:48px`、`font-size:16px`、`max-width:340px` 断点、`#templates` 全宽、无 `viewport-fit`/`env(safe-area`。实现时变量命名需与断言一致（`--aurora-cyan` 对应蓝青中景 `#0e536c`，`--aurora-violet` 对应 `#9075ee`，`--aurora-rose` 对应 `#df88c3`）。本文档 §2 的对比度数值为该测试之外的补充验收（测试不计算对比度，需按 §5.5 走查 + 本表复核）。

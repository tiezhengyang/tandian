---
name: 流光智能探店 · 食光导演台
description: 面向独立餐饮门店店主与运营人员的 Android 探店 AI 模板复刻工作台设计系统。
colors:
  vermilion-flame: "#d93e22"
  vermilion-hover: "#c23319"
  vermilion-accent: "#cc381e"
  vermilion-deep: "#9e2814"
  apricot-tint: "#fdece8"
  coral-dark-action: "#ff7256"
  coral-dark-accent: "#ff856d"
  porcelain-ground: "#f7f5f2"
  studio-surface: "#ffffff"
  inset-well: "#f0ede8"
  darkroom-ground: "#121110"
  darkroom-surface: "#1c1a18"
  director-slate: "#1d1a18"
  espresso-ink: "#181513"
  warm-umber: "#635b54"
  hairline-rule: "#e6e1da"
  control-stroke: "#8c837a"
  ready-emerald: "#157a4c"
  ready-tint: "#e7f6ee"
  error-crimson: "#ba2525"
typography:
  display:
    fontFamily: 'Roboto, "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: "clamp(1.5rem, 6.4vw, 1.95rem)"
    fontWeight: 750
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  headline:
    fontFamily: 'Roboto, "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: "1.25rem"
    fontWeight: 750
    lineHeight: 1.3
    letterSpacing: "-0.015em"
  title:
    fontFamily: 'Roboto, "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: "1.0625rem"
    fontWeight: 700
    lineHeight: 1.35
  body:
    fontFamily: 'Roboto, "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: 'Roboto, "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif'
    fontSize: "0.875rem"
    fontWeight: 650
    lineHeight: 1.35
rounded:
  sm: "10px"
  md: "12px"
  lg: "16px"
  xl: "18px"
  pill: "999px"
spacing:
  xs: "6px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.vermilion-flame}"
    textColor: "{colors.studio-surface}"
    rounded: "{rounded.md}"
    padding: "10px 16px"
    height: "52px"
  button-primary-hover:
    backgroundColor: "{colors.vermilion-hover}"
    textColor: "{colors.studio-surface}"
  button-secondary:
    backgroundColor: "{colors.inset-well}"
    textColor: "{colors.espresso-ink}"
    rounded: "{rounded.md}"
    padding: "10px 16px"
    height: "48px"
  card-surface:
    backgroundColor: "{colors.studio-surface}"
    textColor: "{colors.espresso-ink}"
    rounded: "{rounded.lg}"
    padding: "16px"
  director-monitor:
    backgroundColor: "{colors.director-slate}"
    textColor: "{colors.porcelain-ground}"
    rounded: "{rounded.xl}"
    padding: "18px"
  input-field:
    backgroundColor: "{colors.studio-surface}"
    textColor: "{colors.espresso-ink}"
    rounded: "{rounded.md}"
    padding: "10px 12px"
    height: "48px"
---

# Design System: 流光智能探店 · 食光导演台

## Overview

**Creative North Star: "Director's Shot-Sheet Studio (食光导演台)"**

流光智能探店面向独立餐饮门店的店主与运营人员。界面拒绝廉价的霓虹 AI 玻璃装饰与呆板的桌面填报表单，以“暖瓷工作台 + 暗房导演监视器”的视觉秩序服务手机单手操作：日间亮色模式保证餐厅自然光与强光下的高辨识度，暗色模式提供影院级深炭剪辑台体验，双主题保持相同的结构层级与色彩语义。

首页由美食样片封面与三段式可视化分镜节拍条主导，先看样片节奏再一键复刻；制作台以深炭导演监视器统领四项筹备进度与单步操作，确保商家在 360dp–412dp 常见安卓手机屏上始终知道“还差哪一步、马上要拍什么”。

**Key Characteristics:**
- **样片与操作分离：** 美食摄影独立占据视觉画框，标题、节拍条与复刻按钮位于画框外，避免文字遮挡菜品细节。
- **三段式节拍条签名交互：** 每张模板卡直观拆解镜头顺序（如 `1 网红开场 › 2 招牌菜特写 › 3 门店收尾`），分镜核对页按场景逐条高亮。
- **48dp 原生触控纪律：** 所有按钮、选框、移除热区与底部导航均满足 48 CSS px 最小可点高度，小图标角标采用外扩透明热区避免遮挡缩略图。
- **表格等宽数字：** 进度计数、剩余余额、时长与定价统一使用 `tabular-nums`，杜绝状态切换时的数字跳动。

## Colors

以暖调中性瓷白与深炭建立克制、干净的工作台底色，仅将高饱和朱砂焰橙保留给核心推进动作与当前激活态，状态色严格对应语义结果。

### Primary
- **Vermilion Flame** (`vermilion-flame` / Dark `coral-dark-action`): 用于首页主模板「使用模板」、制作台监视器主按钮、Step 5「提交生成」、作品空态主引导与充值主操作。
- **Vermilion Accent & Deep** (`vermilion-accent`, `vermilion-deep`): 用于高亮选中标签底色（`apricot-tint`）内的深色文字、文本按钮与分镜场景标签头，确保在白底与浅杏底上均达到 WCAG AA 以上对比度。

### Neutral
- **Porcelain Ground & Studio Surface** (`porcelain-ground`, `studio-surface`, `inset-well`): 亮色模式下划分页面画布、白底卡片与输入/节拍条内凹槽，暗色模式对应切换为 `darkroom-ground`、`darkroom-surface` 与 `#272421`。
- **Director Slate** (`director-slate`): 制作台顶部进度监视器卡与账户钱包头图卡的深炭背景，让核心进度条与出片状态在页面顶部形成清晰视觉锚点。
- **Espresso Ink & Warm Umber** (`espresso-ink`, `warm-umber`): 高对比正文与次级说明文字，避免冷灰造成的浑浊感。
- **Hairline Rule & Control Stroke** (`hairline-rule`, `control-stroke`): 1px 细分割线与满足 ≥ 3:1 非文本对比度的表单描边。

### Semantic
- **Ready Emerald** (`ready-emerald`, `ready-tint`): 步骤已完成序号徽章、`可下载` 作品状态胶囊与截图识别框。
- **Error Crimson** (`error-crimson`): 校验报错、生成失败状态徽章与违规提示。

**The Single-Flame Rule.** 朱砂焰橙仅用于“下一步主推动作”与当前选中导航项；非当前主卡片的次级模板操作使用暖杏胶囊，避免多处高亮争夺注意力。

## Typography

**Body & UI Font:** `Roboto, "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif`

Android 与 Web 端统一采用系统无衬线字体族，不依赖外部 Google Fonts 网络加载，确保离线 WebView 稳定渲染；正文与输入框严格保持 `1rem`（16px），防止安卓 WebView 聚焦表单时触发自动缩放。

### Hierarchy
- **Display** (750, `clamp(1.5rem, 6.4vw, 1.95rem)`, line-height `1.2`, tracking `-0.025em`): 页面主标题（如「探店视频模板」「确认出片」「账户与充值」）。
- **Headline** (750, `1.25rem`, line-height `1.3`): 制作台监视器作品名与主打模板卡标题。
- **Title** (700, `1.0625rem`, line-height `1.35`): 卡片与表单分节标题。
- **Body** (400, `1rem`, line-height `1.5`): 表单标签、分镜台词正文与说明文本。
- **Label** (650, `0.875rem` / `0.75rem`, `tabular-nums`): 底部导航标签、状态胶囊、步骤进度与价格数值；所有功能性文字不低于 11px。

## Layout

- **移动单列流式骨架：** Android 端主容器最大宽度 `680px` 居中，常规左右边距 `16px`（`≤ 340px` 极窄屏自动收紧至 `12px`），底部留出 `nav-height + 24px` 安全滚动余量。
- **安全区与键盘避让由原生壳统一托管：** `MainActivity` 通过 `WindowInsets` 消费状态栏、导航栏、刘海与输入法高度；CSS 禁止使用 `env(safe-area-inset-*)` 或 `viewport-fit=cover`。输入法弹出（`html[data-ime-open]` 或矮屏聚焦）时自动隐藏底部固定导航栏。
- **模板双层网格：** 主推模板占满整行（`grid-column: 1 / -1`），其余模板两列并排；素材核对网格与出镜形象网格采用 3 列等分（`repeat(3, minmax(0, 1fr))`）。

## Elevation & Depth

界面采用“1px 细边界为主、极轻环境阴影为辅”的平面层级体系：亮色模式卡片使用极柔和的暖炭阴影（`0 2px 10px -2px rgba(24, 21, 19, 0.06)`）配合 `1px solid` 细边；暗色模式完全移除阴影，改用 `#121110` → `#1c1a18` → `#272421` 的阶梯明度区分层级。底部导航栏与视频悬浮播放胶囊在支持环境中使用 `backdrop-filter: blur(...)`，并提供不透明底色回退。

**The Border-First Rule.** 信息面板永远有清晰的 1px 暖石边界；绝不使用无边界的大模糊幽灵卡片或硬偏移描边阴影。

## Shapes

- **大容器（监视器卡 / 弹窗 / 模板卡 / 面板）：** `16px–18px` 圆角，呈现温润、现代的手机原生应用手感。
- **按钮与输入框：** `12px` 圆角（主操作与表单控件保持一致几何语言）。
- **状态标签 / 搜索框 / 筛选器 / 播放浮标：** `999px` 全圆角胶囊，明确区分“状态标签/轻量切换”与“块级提交按钮”。
- **步骤编号与微缩图：** `10px–12px` 圆角，保持列表与九宫格秩序。

## Components

### Buttons
- **Primary:** 填充朱砂焰橙（亮色 `#d93e22` / 暗色 `#ff7256`），主流程按钮高 `52px`，横向内边距 `16px`，圆角 `12px`，点击带轻微缩放反馈（`scale(0.985)`，`prefers-reduced-motion` 下关闭）。
- **Secondary:** 暖石内凹底色 `#f0ede8` 配 `1px` 边框，高 `48px`，悬停/激活转为暖杏底色。
- **Text / Pill Actions:** 返回与教程按钮采用高对比强调色或胶囊底色，保持至少 `48px` 点击高度。

### Signature Component: 3-Beat Shot-Track Ribbon (`.template-beats`)
- 在每张模板卡片内将“开场 → 门店 → 菜品”流程拆解为带序号的紧凑节点胶囊；主推卡带 `›` 连线箭头，双列副卡自动隐藏跨行箭头避免行尾悬空。

### Thumbnail Remove Action (`.remove`)
- 按钮本身保留 `48×48px` 透明点击热区，视觉上仅在右上角渲染 `26×26px` 半透明深色圆标与白色 `×`，同时满足无障碍点击精度与照片零遮挡。

### Navigation (`#app-nav`)
- 底部固定 4 栏 Material 3 导航（模板 / 制作 / 作品 / 我的），使用统一 `1.8px` 线宽线性图标，激活项叠加 `apricot-tint` 胶囊背景与粗体标签，「我的」槽位在连接钱包后以等宽微字展示余额。

## Do's and Don'ts

### Do:
- **Do** 保持所有可交互控件 `min-height: 48px`，表单输入框字号 `16px`，并在 `320px` 窄屏测试无横向溢出。
- **Do** 在模板卡与制作台中使用三段式分镜节拍条和明确状态徽章，让店主一眼看懂下一步。
- **Do** 同步维护亮色（暖瓷）与暗色（暗房）两套语义 Token，确保文本对比度 ≥ 4.5:1。

### Don't:
- **Don't** 在 CSS 中写入 `env(safe-area-inset-*)` 或 `viewport-fit=cover` 与原生 `WindowInsets` 冲突。
- **Don't** 用大尺寸实心白圆遮挡菜品/门店缩略图，或用纯文本换行替代结构化分镜行。
- **Don't** 在标题上方添加无意义的装饰性 eyebrow/kicker 标签、渐变文字或未经确认的营销数字。

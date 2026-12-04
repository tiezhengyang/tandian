---
version: 1
slug: "android-mobile-css"
primary_target: "android/mobile.css"
related_targets: ["preview/style.css","android/account.html","android/build.py"]
---

# Android 手机端 · 食光导演台

- **Scope & Mode:** `android/mobile.css`, `android/account.html`, `android/build.py`, `preview/style.css`, `preview/studio.js`, `android/src/com/stellargen/reels/MainActivity.java` · Operate mode
- **Audience & Job:** 独立餐饮门店店主与运营人员在Android手机端，快速浏览探店爆款样片模板，按模板节奏替换自家门店环境照、菜品图、AI出镜形象与分镜口播，核对后一键生成竖屏探店成片。
- **Constraints:** 保留全部既有功能、DOM ID契约、`test/android-ui.test.js`与`test/android-e2e.test.js`测试逻辑、原生安全区insets与键盘避让、48dp触控最小尺寸、16px防放大输入框以及轻/暗双主题系统跟随。

## Direction contract

- **THESIS:** 拒绝“表单填报感”和“廉价霓虹AI风”，把探店模板复刻重构为“食光导演台”——首屏以高清美食样片与三段式可视化分镜节拍条直接交代每条视频的镜头结构，制作台以深炭导演监视器统领四项筹备与最终核对。
- **OWN-WORLD:** 暖瓷工作室（Light：`#F7F5F2`底、`#FFFFFF`卡片、`#181513`深炭墨字、`#D93E22`朱砂焰橙主操作、`#FDECE8`暖杏选中态）与暗房剪辑室（Dark：`#121110`底、`#1C1A18`卡片、`#F5F2EE`象牙字、`#FF6B4A`珊瑚焰橙、`#3B1E18`选中态）双主题同级精修；1px暖石细边框搭配克制表面层级与表格等宽数字（`tabular-nums`）。
- **STORY:** 商家打开App一眼看懂样片风格、镜头顺序（如“网红开场→招牌菜特写→门店收尾”）与操作入口；点“使用模板”直入有序的四步素材筹备与核对台，每步状态与缩略图清晰可控，无遮挡大图按钮或模糊状态。
- **FIRST VIEWPORT:** 顶部紧凑56px导航栏含品牌标识与搜索模板胶囊；标题区紧接可继续的草稿提示条与“从照片开始”轻入口；主推模板全宽卡片展示1.75:1美食样片封面、悬浮玻璃“看样片”胶囊、标题与分类标签、三段式可视化分镜节拍条以及“使用模板”朱砂橙主按钮；下方双列副模板卡片紧随；底部固定4栏Material 3导航栏（模板/制作/作品/我的）。
- **FORM:** 食光导演台（Director's Shot-Sheet Studio），位于文化映射候选第6位；seed:5f9fe53444285491。吸收机场导视（明确步态路标）、卡带时间轨（明确镜头节拍结构）与黑板清单（表格等宽数值）的系统纪律。
- **FINISH:** unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

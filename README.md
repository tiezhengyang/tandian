# 流光智能探店

> 当前仓库是开发中的源码快照，不是上线版本。Android 第 5 步的素材移除与提交已在使用模拟后端的环境验证；30 秒和 1 分钟视频生成、素材库、作品分类界面及新版充值交互尚未完成。
>
> 已知测试失败：`test/wallet-flow.test.js` 期望钱包接口返回 15、30、60 秒三档报价，目前接口仅返回 15 秒报价。当前自动测试 30 项通过、1 项失败。

抖音原生小程序配 Node.js 后端。五步工作区可以自由进入，每步保存后回到总览。新工作区的门店与产品照片为空。口播稿可以先写，生成视频前再检查门店环境照、产品图、网红、文案及素材确认。门店档案、产品库、个人网红库和草稿都能复用。

## 复刻餐饮探店模板

从「模板」选择样片和复刻方式。招牌菜快剪先播菜品，咖啡甜品慢拍留出环境和饮品细节，店面氛围路线按入店动线展开。选中模板会保存镜头顺序和推荐音色。门店和菜品照片分别替换，选出镜形象后，可直接使用原文或按模板生成口播。配置百炼后可用 AI 优化。三种模板分别对应 Codex Skill `$food-signature-dish`、`$food-cafe-dessert`、`$food-store-atmosphere`。

从本地相册可多选有权使用的门店照片和菜品照片。导入出镜照需确认肖像授权。小红书当前公开授权范围未开放笔记相册读取。

在大众点评打开门头或菜品照，或在小红书打开已获授权的出镜照，使用手机系统截屏。回到工作区对应步骤点「从截图提取」，从相册选择截图，检查自动选框后导入。长图或带多张照片的页面可以切换候选区域，识别不准时可微调四条边。原始截图用于临时预览，素材库只保存确认后的裁剪结果。

正式环境可为一个经授权的试点商家配置 `DIANPING_APP_KEY`、`DIANPING_APP_SECRET`、`DIANPING_SESSION`、`DIANPING_SHOP_ID` 和 `DIANPING_DOUYIN_OPEN_ID`。只有绑定账号可调用接口，导入门头图或按菜单菜名导入菜品图。实际返回字段取决于开通的接口权限。方言配音需要火山语音合成凭据及支持方言的音色。本地无凭据时可用三种语气和语速。

[大众点评 POI 接口](https://poiopen.dianping.com/instructions/doc/poi.html) · [小红书授权范围](https://openaccount.xiaohongshu.com/docs/scope) · [火山语音合成接口](https://docs.volcengine.com/docs/doubao-voice/unidirectional-streaming-text-to-speech-http?lang=zh)

## Windows 上体验

需要 Node.js 22.13+、PATH 中的 FFmpeg 与 ffprobe，以及 Windows 安装的中文语音。FFmpeg 构建需包含 libx264、libass、libvpx-vp9 与 libopus。首次在本目录运行：

```powershell
npm.cmd ci
npm.cmd start
```

打开 [浏览器本地预览](http://127.0.0.1:8787/)。每步都有一张示例图。凑齐至少 1 张环境图和 1 张产品图后，第五步默认显示 10 元。添加指定话题 `#流光智能探店` 后，金额才变为 1 元，话题会显示在成片开头。订单金额由后端计算，每笔模拟付款订单只生成一个任务。「我的作品」显示成片首帧缩略图。无密钥的本地预览使用模板脚本、Windows 已安装的普通话或英语语音和静态头像，输出带字幕的 MP4。浏览器和小程序会话各自独立，作品和素材保存至 `.runtime`。

配置百炼北京区域 `DASHSCOPE_API_KEY` 和 `DASHSCOPE_WORKSPACE_ID` 后，本地预览也可 AI 优化文案，生成自定义产品图或虚构网红。产品有实拍时以首张实拍作参考，合成视频中的 AI 产品图会标为示意。

示例图和虚构成年网红由 ImageGen 生成，位于 `miniprogram/assets`。五张示例图分别呈现店面、甜点近景、虚构主持人、手写文案和手机成片。头像提示词分别参考夜市探店、自然光咖啡店日常和暖色极简餐厅，覆盖男女、青年至银龄、不同肤色和外观特征。

运行 `npm.cmd test` 可验证空白草稿、缺图拦截、两档试算、订单归属、重复确认、竖屏 MP4 输出及 AIGC 标识。

## 正式交易接入

控制台显示该应用当前未添加服务类目。AI 视频工具需要通过「工具 / AI工具 / AI工具」的定向准入申请。申请材料包括盖章的主体营业执照、功能截图和对接人电话，表单要求企业注册至少 6 个月、注册资本至少 50 万元。控制台同时提示按总览引导部署抖音云模型。

取得准入后，按抖音通用交易系统接入虚拟服务（商品类型 `301`），完成支付进件、订单同步、客服和售后/退款入口。正式订单要在后端验证平台支付结果后才能生成。活动上线需确定活动起止时间；平台禁止诱导分享，话题复制是用户自愿操作。iOS 的虚拟商品购买应按平台规范隐藏交易入口。目前正式模式关闭订单和视频提交，本地模拟订单仅在预览模式可用。

[AI 工具准入申请](https://developer.open-douyin.com/work-order-page/create-single-ticket?templateId=cbd4ad24-69ca-41c5-a79f-5c5818f7defc) · [AI 工具交易规则](https://developer.open-douyin.com/forum/bulletin/post/682aa4ecb8b760a8cf56a5f2) · [通用交易系统接入](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/open-capacity/business-monetization/guaranteed-payment/general/basicapi) · [小程序运营规范](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/operation/management/specification/standard)

## 导入抖音开发者工具

1. 在 [抖音开发者工具](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/develop/tutorial/beginner/douyin-ide-tutorial) 导入本项目下的 `miniprogram` 目录，AppID 已设为 `tte70891b57974ec6301`。
2. 在同一台 Windows 电脑保持后端运行。仅做 IDE 本地调试时使用 `miniprogram/lib/config.js` 默认的 `preview` 和 `http://127.0.0.1:8787`，在 IDE 开发设置临时关闭合法域名校验。
3. 真机测试使用抖音后台允许的已备案 HTTPS 域名，按后台配置请求、上传、下载和视频播放域名，将 `lib/config.js` 的 `base` 改为该 HTTPS 地址、`mode` 改为 `live`。恢复合法域名校验，配置隐私保护指引，再用预览二维码测试。手机上的 `127.0.0.1` 指向手机自己。

## 接入真实数字人口播

1. 复制 `.env.example` 为 `.env`，设定 `APP_MODE=live`。填写后端 HTTPS 源站、抖音 AppID 和 AppSecret、32 字符以上的随机 `SESSION_SECRET`。小程序源码只填写公开 AppID 和后端地址。密钥只放后端部署环境，勿粘贴到聊天或提交到 Git。
2. 配置阿里云百炼北京区域工作空间与 API Key。默认用千问 Plus 出稿，万相 `wan2.2-s2v` 给选中的网红形象生成开场对口型。配置火山引擎语音合成 2.0 的 API Key、有商用授权的音色及标识用生产者编码。可用 `AVATAR_IMAGE_PATH` 额外提供品牌自己的授权 JPG 肖像。开场口播音频应少于 20 秒。
3. 为抖音应用开通文本内容安全检测及图片检测 V3。服务器使用同一应用的 client token 校验文本和上传图片。配置真实的成片审核服务，由其检查视频及音轨、字幕。审核接口使用 HTTPS，接收 `POST {kind:"video",url,text}` 和 `Authorization: Bearer <MODERATION_TOKEN>`。只有 `{"decision":"allow"}` 才发布下载链接，其他结果或审核异常会阻止交付。供应商和审核服务需要能访问各自的短期签名媒体地址。
4. 建议用 HTTPS 反向代理接到默认回环端口，代理需允许至少 10 MB 请求体及流式视频。部署单一 Node 进程和持久化数据目录，准备可显示中文的媒体字体（例如 Noto Sans CJK SC）。若 Windows 的微软雅黑不存在，FFmpeg/libass 会使用系统替代字体，应验收成片的文字清晰度。服务开启后先用允许的测试号和授权素材逐项核验。生产接入会产生供应商费用，默认每账号滚动 24 小时最多 3 次、整个试点 20 次，可在环境变量调节。额度统计包含已提交任务。
5. 成片页「保存到本地」保存至相册。「导入剪映」先保存，再由用户在剪映从相册导入。「一键发布」通过抖音原生 `uploadDouyinVideo` 把成片交给商家当前账号的发布器，用户最终确认发布与声明 AI 内容。该能力需抖音真机，IDE 和浏览器提供手动发布指引。按原执行方案办理类目、备案和版本审核。正式 SaaS 购买、退款及订单对账仍待接入。

## 开发版本上传

使用有该 AppID 权限的账号登录 IDE，或使用抖音官方 CLI 的已登录会话。可用 `npm.cmd exec --yes --package tt-ide-cli -- tma check-session` 查登录状态。上传目录只选 `miniprogram`。检查控制台的空闲测试通道，避免覆盖已有测试版本。开发包上传和提交审核是不同操作。真机可用的开发包需要配置实际 HTTPS 后端，回环预览地址只适用于开发机。

未提供 AppID、服务商密钥、授权肖像、审核服务或部署域名时，默认本地版可运行。真实抖音登录、数字人 API、成片审核、真实设备相册保存及发布，需要在实际账号和环境中验收。

[抖音登录接口](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/develop/server/basic-abilities/log-in/code-2-session) · [抖音内容安全](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/develop/server/basic-abilities/content-security/content-security-detect-new) · [抖音图片检测](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/develop/server/basic-abilities/content-security/picture-detect-v3) · [百炼数字人 API](https://help.aliyun.com/zh/model-studio/wan-s2v-api) · [火山引擎语音合成 API](https://docs.volcengine.com/docs/doubao-voice/unidirectional-streaming-text-to-speech-http?lang=zh)

# 流光智能探店 Android

构建后，已签名 APK 输出为 `dist/stellar-gen-android-v<版本>.apk`。支持 Android 10 及以上，可浏览模板、编辑素材和草稿。v1.0.7 删除内测连接入口；原设备已保存的服务连接保留，新设备的正式登录与服务开通尚未接入。

「我的」保留 AI 生图 ¥1/张、AI 视频 ¥9.9/条，不显示套餐或预设 ¥99 档。开通的联调账户可见服务端报价和已入账余额。Android 构建使用 Maven Central 官方 `com.alipay.sdk:alipaysdk-android:15.8.42` AAR，构建前以 `STELLAR_ALIPAY_AAR` 指向该文件，构建器验证 SHA-256。商户服务未配置时充值关闭。

## 支付宝 App 支付联调（Android 1.0.8）

1. 在[支付宝开放平台](https://opendocs.alipay.com/open/00dn73?pathHash=b91b9616)确认 App 支付已签约并关联正确的发布应用与签名。开通凭证号不能代替商户 `AppID` 或密钥。此实现使用 RSA2 公钥模式：应用私钥对应已上传的应用公钥，支付宝公钥必须取自该应用的开放平台接口加签配置。不支持把证书文件当作公钥直接接入。
2. 在 Android 服务主机上配置 `ALIPAY_APP_ID`、`ALIPAY_SELLER_ID`、`ALIPAY_APP_PRIVATE_KEY_FILE`、`ALIPAY_PUBLIC_KEY_FILE`，密钥文件放在源码和 APK 之外，仅服务账号可读。`ALIPAY_RECHARGE_FEN` 是运营确认的充值面额（分），不从生图/视频单价推导。`ALIPAY_WALLET_OWNERS` 只登记已授权、已连接该服务的联调账户。保持会话密钥和 SQLite 持续可用；换装后没有自动找回旧账户的功能。
3. 上线回调 `POST https://实际域名/api/android/alipay/notify`，外部 HTTPS 地址须与 `PUBLIC_BASE_URL` 一致，反向代理应保留 URL 编码表单，不对该路由强制 App 登录。只在明确批准联调后设置 `ALIPAY_ENABLED=1`，其余账户和缺配置时保持关闭。此开关连接生产网关，不是沙箱开关。
4. 先运行 `node --test test/alipay.test.js`；这套测试用临时 RSA 密钥、测试 SQLite 和模拟响应，不调用支付宝生产网关。真实小额联调须由商户批准，再由付款人亲自确认。核对支付宝账单、服务端订单和余额的一致性。

服务端按资金归属和幂等键创建签名订单，未支付订单可恢复。异步通知核对签名、AppID、收款方、订单、金额和交易状态；App 走 `alipay.trade.query` 主动查单时强制验证网关签名。两条通道用同一事务写入资金流水，订单及支付宝交易号全局唯一。SDK 同步返回不能加余额。`/api/android/capabilities` 只向联调白名单发布可用性和面额；钱包及订单接口均需要归属用户的会话。

v1.0.9 在开通的钱包显示可用余额、累计消费、处理中预占。App 生成与查询后刷新，前台每 8 秒补刷。`ANDROID_WALLET_BILLING=1` 仅对已授权联调账号生效，默认关闭。生图 ¥1/张；15 秒视频 ¥9.9/条，仅在 APIMart 配置为 15 秒且输出时长核对通过时扣费。30 秒 ¥19.9/条、1 分钟 ¥39.9/条为预告价，不可下单。任务开始预占余额，失败释放，交付成功才计入消费。上线前应验证服务重启、余额不足、并发重试、成片交付及对账。

**不对公众开放储值：** 目前仍使用内部设备会话，正式账号/换机找回、退款与定期对账未交付。测试包不是已核准的发布签名包。不要用本实现直接向普通用户收款。

## 出片服务

在现有 Node 服务的环境变量中设置 `APP_MODE=android`、`PUBLIC_BASE_URL`、`SESSION_SECRET`（至少 32 字符）和 `ANDROID_ACCESS_CODE`（至少 16 字符）。通过反向代理提供 HTTPS，地址与 `PUBLIC_BASE_URL` 一致。服务器需要 Node 22.13 或更新版本、FFmpeg、ffprobe 和 Noto Sans CJK SC 字体（Linux）。

- 配置 `VOLC_TTS_KEY` 和 `VOLC_SPEAKER` 启用云端语音与可选方言。Windows 本地试跑可以使用系统 TTS。
- 配置 `DASHSCOPE_API_KEY` 和 `DASHSCOPE_WORKSPACE_ID` 启用 AI 口播优化、图像生成与数字人视频。供应商需能读取视频任务的临时签名素材 URL。基础出片使用静态形象配合口播。

## APIMart 相册出片（Android 1.0.4 起）

1. 保留上述 Android 服务和 HTTPS 配置。在服务器的密钥配置中设置 `APIMART_API_KEY`，并设置 `APIMART_VIDEO_ENABLED=1`。选配 `APIMART_VIDEO_SECONDS`（3–20 秒，默认 8 秒）。APIMart 直接生成视频，不依赖另配 TTS；单独的文案优化和生图不受这一开关影响。
2. 打开 App，选择门店环境图、产品图和内置 AI 出镜形象，填好文案，再点生成并确认授权。云端模式只上传前两类各自的第一张，加上预设人物图；其余照片仍留在 App 草稿。未启用 APIMart 时保持原出片路径。
3. 环境图和产品图在服务端默认检查是否为截图；高置信度、单一内容区域才裁剪，普通照片或难以判定的截图保留完整画面，不修改手机原图。必要时可在 App 中手动裁剪后再提交。此项不依赖 APIMart。
4. APIMart 使用 `kling-v4-flash` 生成 9:16 视频，成功后到「作品」查看。口播由模型参考文案生成，不保证逐字朗读。参考图在 APIMart 生成可凭链接访问的文件，申请保留 3 天；请先在 APIMart 控制台关闭上传超额自动扣费。若真实回包使用其他成片 CDN，只把经核验的 HTTPS 源加到 `APIMART_MEDIA_ORIGINS`。密钥不写入 APK。

使用 `node --test test/apimart.test.js test/apimart-flow.test.js test/album.test.js` 在本地验证，测试不会提交真实付费云端任务。真实出片需单独用合成或有授权的素材验收。

## 第三方 AI 中转站

在出片服务器的环境变量中设置 `AI_RELAY_API_KEY` 和中转站提供的 OpenAI 兼容 `AI_RELAY_BASE_URL`（包含接口版本路径，例如 `https://relay.example.com/v1`）。每种能力按需启用，模型 ID 和音色名称用中转站提供的值。选用支持 DashScope 异步接口的数字人中转站时，单独填写其接口根地址。

| 能力 | 额外变量 | 接口 |
| --- | --- | --- |
| 口播优化 | `AI_RELAY_CHAT_MODEL` | `POST /chat/completions` |
| 菜品图和虚构网红生图 | `AI_RELAY_IMAGE_MODEL` | `POST /images/generations` |
| 参考图编辑 | `AI_RELAY_IMAGE_EDIT_MODEL` | `POST /images/edits` |
| 配音 | `AI_RELAY_TTS_MODEL`、`AI_RELAY_VOICE` | `POST /audio/speech`，返回 WAV |
| 数字人 | `AI_RELAY_DASHSCOPE_BASE_URL`、`AI_RELAY_AVATAR_MODEL` | DashScope 兼容异步提交与任务查询 |

中转站返回外部图片或视频链接时，使用 `AI_RELAY_MEDIA_ORIGINS` 填写允许的 HTTPS 源，多个地址用逗号分隔。配音的自定义音色和方言变量列在 `.env.example`。Linux 在未启用 APIMart 的 Android 模式下需要中转站配音或火山配音。重启服务后，重新打开 Android App 即可刷新能力。

## 重新打包

将 Windows JDK 17、Android 35 SDK 平台和 build-tools 35 放入 `%LOCALAPPDATA%/StellarGenAndroid`，布局为 `jdk/<安装目录>/bin`、`sdk/android-35` 和 `sdk/android-15`。在项目根目录运行 `python android/build.py`。构建时使用 `signing` 中的签名密钥，保留同一密钥可为用户提供原位升级。

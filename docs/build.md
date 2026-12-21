# 构建、测试与发布

## 从一份全新的克隆开始

需要：

- **Node.js 24** 或更高版本。
- 打安卓安装包还要 **JDK 21** 和 **Android SDK**（平台 `android-37.0`、构建工具 `37.0.0`、命令行工具）。`npm run apk` 这个脚本只在 Windows 上运行。
- 本机装有 **Chrome**：生成桌面图标、走查和给 README 截图都用它的无头模式。

```bash
npm ci            # 按 package-lock.json 装依赖
npm run model     # 可选：下载离线语音识别用的模型（44 MB）
npm run apk       # 检查 → 构建 → 同步 → 编译签名 → 核对 → release/ 下 64 位、32 位两个安装包
```

`npm run model` 不跑也能打包，只是那个安装包里没有“离线识别”这一条路（语音对话要用模型接口，或者手机自带的识别）。模型是第三方的现成文件（Vosk 的 `vosk-model-small-cn-0.22`），所以不放进仓库。脚本会核对下载文件的长度和 SHA-256，对不上就不解压；下载地址可以用环境变量 `SHIGUANG_MODEL_URL` 换成自己存的镜像，校验值不放宽。

只想在浏览器里看看：`npm ci && npm run build && npm run preview`，然后打开 <http://127.0.0.1:5180>。

## 常用脚本

| 命令 | 做什么 |
| --- | --- |
| `npm run dev` | 本地开发服务 |
| `npm run build` | 把网页构建到 `dist/` |
| `npm run preview` | 在 `127.0.0.1:5180` 预览构建结果 |
| `npm run check` | 类型检查 + 回归测试 |
| `npm run test` | 只跑回归测试（`scripts/test-core.ts`，在 Node 里跑，不依赖浏览器） |
| `npm run walkthrough` | 用 Chrome 把网页里的主要流程走一遍并截图，输出到 `demo-shots/` |
| `npm run walkthrough:native` | 把 Capacitor 的原生桥换成假的，走一遍“装成应用后才有”的流程，输出到 `demo-shots/native/` |
| `npm run icons` | 换了 `assets/icon.png` 之后，重新生成安卓、网页和 iOS 的图标与启动图 |
| `npm run backgrounds` | 重新画自带的八张背景图，输出到 `web/src/assets/backgrounds/`。改了内置主题的底色或 `scripts/make-backgrounds.mjs` 之后跑 |
| `npm run shots` | 重新生成 README 用的截图，输出到 `docs/images/` |
| `npm run promo:shots` | 重新生成推广页用的应用界面，输出到 `promo/images/app/` |
| `npm run promo:posters` | 重新生成推广图和分享封面，输出到 `promo/images/` |
| `npm run model` | 下载离线语音识别的模型 |
| `npm run android:sync` | 构建，并同步进安卓工程 |
| `npm run apk` | 打安卓安装包（64 位、32 位各一个） |

**拾光套餐的地址**默认指向 `api.ianit.top`（购买页、开通接口、模型转发），见 `shared/plan.ts`。要在别的环境联调，在项目根目录建 `.env.local` 写 `VITE_PLAN_API_BASE`、`VITE_PLAN_BUY_URL`、`VITE_PLAN_MODEL_BASE` 覆盖，再 `npm run build`。站点那一侧的协议也写在 `shared/plan.ts` 的注释里。

两套走查都要先构建，并另开一个终端运行 `npm run preview`。`walkthrough:native` 只能说明页面这一侧调用的时机和参数是对的，代替不了真机；Android 原生行为需要在设备上验证。

每次改动的验收顺序：`npm run check` 全过 → `npm run build` → `npm run walkthrough` 全过 → 改了原生相关的代码再跑 `walkthrough:native` → 打包并核对。

## 工具链放在哪

`npm run apk` 按这个顺序找 JDK 和 Android SDK：

1. 环境变量 `JAVA_HOME`、`ANDROID_HOME`、`SHIGUANG_BUILD`（构建目录）。
2. 项目根目录的 `build-local.json`。**这个文件不进仓库**，写法：

   ```json
   {
     "build": "D:/shiguang-build",
     "javaHome": "D:/tools/jdk-21",
     "sdk": "D:/tools/android-sdk",
     "mirrors": true
   }
   ```

3. 都没有时，构建目录落在系统临时目录下的 `shiguang-build`，JDK 和 SDK 必须在环境变量里。

`mirrors` 为 `true`（或设了环境变量 `SHIGUANG_MIRRORS=1`）时，Gradle 的发行包和依赖库走国内镜像，官方仓库兜底；默认不走镜像。

## `npm run apk` 做了什么

1. `npm run check`：类型检查和回归测试。
2. `npm run build` 和 `npx cap sync android`：构建网页，同步进安卓工程。
3. 把整个工程复制到构建目录下的 `project/`。编译不在项目目录里进行，因为 Gradle 的中间文件很大。安卓源码这一份是镜像同步，工程里删掉的文件不会留在构建副本里。
4. 在构建副本里写好 SDK 的位置，然后 `gradlew.bat assembleRelease`。安装包按处理器架构拆成了两个（`android/app/build.gradle` 里的 `splits.abi`），每个包只带自己这一种架构的原生库。
5. 核对产物，任何一步不过都不会放进 `release/`：
   - 清单里不能有已经移除或不该出现的权限和服务：悬浮窗、录屏、通知监听、无障碍、应用使用情况、请求忽略电池优化。
   - 逐个读取 APK 中的 DEX 和网页脚本，核对旧通知监听服务、原生桥、悬浮窗和截屏代码的已知标记。发现残留或缺少待检查的文件就中止。这项检查只针对已知功能。
   - 64 位的包里只能有 `arm64-v8a` 的原生库，32 位的包里只能有 `armeabi-v7a` 的。
   - 签名 v1、v2、v3 都要有效。
6. 通过后复制为 `release/shiguang-X.Y.Z.apk`（64 位）和 `release/shiguang-X.Y.Z-32bit.apk`（32 位），并打印大小和证书指纹。

打包后可以停掉 Gradle 守护进程（它会一直占着内存）：到构建目录的 `project/android` 下运行 `gradlew.bat --stop`。

### 安装包为什么有这么大

64 位的包 75 MB 左右，32 位的 52 MB 左右。大的不是应用自己的代码，而是两样“不联网也能用”的东西：

| 里面是什么 | 64 位 | 32 位 | 说明 |
| --- | --- | --- | --- |
| 离线语音识别的模型 | 41.9 MB | 41.9 MB | 开源的中文小模型，放进包里时已经压缩过 |
| 本机模型的运行库 | 21.6 MB | 不带 | 只支持 64 位，32 位的包里没有 |
| 离线识别的引擎 | 9.6 MB | 8.6 MB | 每种架构一份 |
| 应用自己的代码、网页和资源 | 约 2 MB | 约 2 MB | |

以前两种架构的原生库装在同一个包里，有 84 MB 左右；拆开以后每台手机只下载自己用得上的那一份。再往下减就得动这两样东西：把语音模型改成第一次用语音时再下载（包能降到 33 MB 左右，但没联网过的新手机用不了语音），或者去掉本机模型（再少 22 MB，断网时只剩本机规则）。这两条都没有做，因为它们正是“不依靠外部”的部分。

## 签名

`android/keystore/` 里有发布用的密钥和密码，**都不会进仓库**：

- `shiguang-release-3.jks`：1.9.2 起发布用的密钥（2026-12-20 换的，原因见 `docs/faq.md` 的“换了证书或包名”一节；有效期 30 年，证书信息规范填写）
- `shiguang-release-2.jks`：1.5.0 到 1.9.1 用的密钥，只用来重打那一段时间的旧版本；它的密码另存在 `keystore.release-2.properties` 里
- `shiguang-release.jks`：1.4.1 及更早版本的旧密钥，只用来重打旧版本的包，不要再用它签新版本
- `keystore.properties`：现在指向哪一把密钥、密码是什么（打包脚本和 `android/app/build.gradle` 读的就是这份）

**请把整个目录另行备份。** 以后打的包要用同一把密钥签名，才能直接覆盖安装、保留数据。1.9.1 及更早的版本和 1.9.2 不是同一张证书，升级要先卸载旧版（先导出备份）。密钥丢了就只能卸载重装。没有这两个文件时，`gradlew assembleRelease` 打出来的是未签名的包，手机装不上，`npm run apk` 也会在核对签名那一步停下。

自己重新生成一把密钥（放到别的文件名，别覆盖现有的）：

```bash
keytool -genkeypair -keystore android/keystore/shiguang-release-N.jks -alias shiguang -keyalg RSA -keysize 2048 -validity 10950 -dname "CN=Shiguang Assistant, OU=Shiguang, O=Shiguang, C=CN"
```

再在 `android/keystore/keystore.properties` 里写上四项，路径相对于 `android/` 目录：

```properties
storeFile=keystore/shiguang-release-N.jks
storePassword=<密钥库的密码>
keyAlias=shiguang
keyPassword=<这把密钥的密码>
```

## iOS 工程

`ios/` 是 Capacitor 生成的 Xcode 工程，用 Swift Package Manager 管理插件，不需要 CocoaPods。改了网页或插件之后，在 Mac 上执行 `npm run build && npx cap sync ios`，再在 Xcode 里编译。编译和签名只能在 macOS 上做，安装步骤见[使用指南](guide.md#在-iphone-上安装需要一台-mac)。

安卓文字对话使用 LiteRT-LM 0.19.1，Gradle 下载引擎。Qwen3 权重由用户在手机上按需安装，不随 APK 分发。`npm run model` 只下载 Vosk 语音识别模型。本机模式下若安装包没有带 Vosk，请使用文字输入。

## 发版时要改的版本号

`package.json` 和 `package-lock.json` 里的 `version`、Android 的 `versionName` 与 `versionCode`、iOS 的版本号与构建号（`ios/App/App.xcodeproj/project.pbxproj` 里的 `MARKETING_VERSION` 和 `CURRENT_PROJECT_VERSION`），以及设置页页脚的版本。

## 项目结构

```
core/                  业务逻辑，跑在应用里，也能在 Node 里单独测试
  agent/               对话助手：十一个工具（查账、记账、查日程、找记录、加日程、排一天、拆目标、身体数据、每日总结、周报月报、记住用户的事）、本机规则、本机文字模型和云端接口、中文数字和日期的识别、接着上一轮说的追问、认出要拆的目标
    life-log.ts        一句话记生活：从一句话里认出睡眠、运动、步数、饮水、体重和打卡，列成待确认的记录
  ai/                  模型接口、提示词、排程与总结的规则引擎
    coerce.ts          模型给的结构化内容不规整时，尽量修成能用的样子
    endpoint.ts        模型接口地址的校验
    device.ts          本机模型：把角色、偏好、近期记录和对话拼成请求，测试模型，生成回答；让它把目标拆成几步
  api.ts               页面用到的全部接口，读写本地数据
  store.ts             存储层：内存版（测试用）
  store.idb.ts         存储层：IndexedDB 版（应用里用）
  chat.ts              对话记录：只存在本机，每次带上最近几轮
  memory.ts            助手记忆：从对话里认出值得长期记住的事，去重、反转、上限、备份合并
  summary.ts           更早对话压成摘要：规则数一数，或交给模型压并挑出新的长期偏好
  feedback.ts          对建议的取舍：保留了哪些、去掉了哪些，算成口味
  daily.ts             每天的建议：挑候选、放进今天的空档、模型编排、换一版
  voice.ts             语音对话：听写请求怎么写、结果怎么读、这次用哪一路听写、离线认出来的字怎么整理、听→想→读→再听这一圈怎么推进（不碰麦克风和网络）
  insight.ts           每次对话前读一遍本机数据：此刻的情况，以及过去 28 天的完成规律
  habit-log.ts         习惯和打卡记录：添加、打卡、撤销、补记和合并（存在本机的 kv 表里）
  ledger.ts            记账
  budget.ts            每月预算和周期账单（存在本机的 kv 表里）：到了日子自动记一笔，一个月只记一次
  countdown.ts         倒数日和纪念日：按远近排好，每年重复的过了算到下一年
  notices.ts           本机规则的“留意”和早晚简报：只看本机的记录，找出今天值得留意的事
  inbox.ts             手动粘贴通知、提取和待确认收件箱
  transfer.ts          备份的导入、导出
  wallpaper.ts         自己选的背景图：缩小后存在本机的 kv 表里，不进备份
  planner.ts           把一句话排成一天
  review.ts            每日总结
  search.ts            回忆：在日程、待办、账目、总结（和打开了开关的日记）里找关键词，以及某一天的时间线
  report.ts            周报月报：一期里的完成情况、习惯、账目、身体、总结和几句要点
  goal.ts              目标：从一句话里认出目标和期限，核对模型给的步骤，按日程算做到了哪一步
  vision.ts            截图识图
  scheduling.ts        时间块的放置与冲突处理
shared/                类型、校验规则和工具：日期与健康数据、角色卡（personas.ts）、习惯的连续天数、近七天统计和成就（habits.ts）、预算和周期账单（budget.ts）、倒数日（countdown.ts）、主题（themes.ts：各套主题的主色和底色，其余颜色怎么算）
web/                   界面（React + Vite + Tailwind）
  src/theme.ts         主题：各套内置主题、自定义主题、背景图的切换，跟随系统，系统栏图标
  src/wallpaper.ts     自己选的背景图：缩小、压成 WebP
  src/backgrounds.ts   自带背景图的地址
  src/native.ts        本地提醒、原生网络、备份分享、系统栏样式、录音与朗读
  src/voice.ts         语音对话：挑好用哪一路听写，把话筒、识别、朗读接到助手的会话上
  src/local-model-native.ts  调用原生的本机模型：状态、下载、导入、删除、生成文字和进度
  src/components/      HabitTracker（习惯打卡页和计划页的打卡卡）、HabitInsights（近 12 周的打卡热力图和成就）、Budget（记账页的预算卡和“预算与周期账单”弹层）、Countdown（倒数日页）、Notices（计划页的“留意”卡和最近的倒数日那一行）、AssistantCards（对话里的卡片：回答、日程草案、待确认的操作、识图结果）、VoiceConversation（全屏语音对话）、DeviceModelSettings（本机模型的下载、导入和切换）、Recall（回忆：搜索和时间线）、ShareSheet（分享到拾光的卡片）
  src/pages/ReportPage.tsx  周报月报页（从“计划”页右上角的菜单进）
android/               安卓工程
  app/src/main/java/app/shiguang/assistant/
                        SystemInfoPlugin：机型和几页系统设置的入口（电池优化、应用详情、本应用的通知设置）
                        VoicePlugin：语音对话的录音、停顿判断、听写上传和朗读
                        LocalModelPlugin、LocalModelArtifact：模型安装、校验、CPU 推理和释放
                        OfflineSpeech：内置的离线识别引擎（加载模型、边录边认）
                        ShareInPlugin：接收别的应用分享进来的纯文字（启动时带着的，或者应用开着时又分享来的）
  app/src/main/assets/models/   离线识别的模型（npm run model 下载，不进仓库）
  keystore/            签名密钥和密码（不进仓库）
ios/                   苹果工程（Xcode + Swift Package Manager；在 Mac 上编译）
  App/App/Info.plist   显示名、相册/相机权限说明、只支持 iPhone 竖屏
  App/App/Assets.xcassets  图标和启动图（由 npm run icons 生成）
scripts/
  test-core.ts         回归测试
  walkthrough.mjs      浏览器走查（网页模式）
  walkthrough-native.mjs  浏览器走查（应用内模式，用假的原生桥）
  fake-native-bridge.mjs   假的安卓原生桥
  fetch-model.mjs      下载离线识别的模型
  readme-shots.mjs     生成 README 的截图
  make-icons.mjs       生成桌面图标
  build-apk.mjs        打包
  check-apk-code.mjs   打包后读安装包里的 DEX 和网页脚本，查已移除功能（通知监听、悬浮球、截屏）的已知标记
  zip.mjs              读 ZIP 条目的小工具：按目录逐个读、不写到磁盘，不会像解压那样丢掉只差大小写的文件
docs/                  使用指南、数据与隐私、常见问题、本页和“发一个版本”；images/ 里是 README 的配图
assets/icon.png        应用图标的源文件（换图标后跑 npm run icons）
AGENTS.md              给接手的人（或 AI）看的项目记忆：约定、验收标准、踩过的坑
```

`dist/`、`release/`、`demo-shots/`、`node_modules/` 都是生成物，不进仓库；规则都在 `.gitignore` 里。

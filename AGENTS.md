# 拾光（life-assistant）· 项目记忆

个人生活助手 Android APK：说几句话排一天的安排、到点提醒、记账、看手表截图、写每日总结，全部通过一个 AI 对话入口。**没有账号，数据默认只存在手机本机。** 云端备份和拾光套餐是用户自己打开的可选功能（第二十五、二十六节），备份在手机上加密后才上传。

这份文件是给以后接手的人（或 AI）看的：项目的约定、怎么验证、踩过的坑。改代码之前先读一遍。

---

## 一、不能破坏的前提

- **默认不联网存数据。** 数据存在手机本机的 IndexedDB（`core/store.idb.ts`）；导出/导入 JSON 是迁移方式。没有账号系统：云端备份（第二十六节）要用户自己打开，内容先在手机上加密再上传，服务器只有密文；拾光套餐（第二十五节）只是模型请求的中转。两者默认都关着，关掉之后应用不依赖任何服务器。
- **不要把任何 API Key、密码、签名口令写进仓库、文档或提交记录。** Key 只由用户在应用的“设置 → AI 接入”里填，存在本机。AI 编码工具自带的 Key 不能用于应用的模型接口。
- 不要把任何第三方服务的 Key/secret 接进项目，也不要抄进文档或提交记录。
- 没有用户的明确要求，不要 `git commit/push`。签名密钥（`android/keystore/`）、离线模型、`build-local.json`、`AGENTS.local.md` 和各处生成物都在 `.gitignore` 里，别把它们加回来。
- 这台开发机的环境（盘符、工具链放在哪、机器的限制）记在 `AGENTS.local.md` 里，那个文件不进仓库。读这一份的时候如果旁边有它，一起读。
- 没有安卓设备/模拟器可用。可以编译原生代码、核对 APK、用假桥检查页面调用的时机和参数。真机行为和手机上的查毒结果需要在设备上验证。
- **0.8.3 移除了跨应用通知监听、悬浮窗和截屏。** 保留手动粘贴通知、用户主动选图、拾光自己的本地提醒。未经用户明确要求，不要重新加回跨应用能力，也不要通过无障碍服务等方式实现。
- 0.8.4 备份支持按分类导出、合并和覆盖。完整备份沿用 `shiguang-backup`，分项备份用独立格式与 `sections`，让旧版拒读时保留现有数据。覆盖前校验选择和记录，通过 IndexedDB 事务一起提交。没有出现在文件里的分类不参加导入，显式空分类可以覆盖。
- 模型地址依照 `core/ai/endpoint.ts` 校验。保存或导入时，原来的 Key 只跟随同一个 HTTPS API 地址。探针请求不带用户数据。角色卡是对话措辞配置，选中的角色及自定义列表和其他助手设置一起备份。

## 二、技术栈与目录

- Node 24、TypeScript 7（`tsc --noEmit`，strict + noUnusedLocals）、Vite 8（root 是 `web/`，预览端口 5180）、React 19、Tailwind v4、TanStack Query v5、zod、Capacitor 9。
- `core/` 业务逻辑（能脱离浏览器在 Node 里测）；`shared/` 类型、zod 校验、日期/健康工具；`web/` 界面；`android/` 安卓工程；`scripts/` 测试、走查、打包。
- 页面所有读写都走 `LocalApi`（`core/api.ts` 里的 `createLocalApi(storePromise)`）。任何写入之后调 `dataChanged()`，它会派发 `document` 上的 `shiguang:data-changed`，React Query 统一失效重取。
- 界面入口：`web/src/App.tsx`。底部四个标签：今天 / 记账 / 数据 / 设置，中间是 AI 助手按钮。“每日回顾”“周报”“回忆”都在“数据”页里的分段控件里（`HealthPage` 的 `section`）。
- 主题：颜色全部是 `web/src/index.css` 里的 CSS 变量（`@theme` 是浅色，`:root[data-theme="dark"]` 覆盖）。`web/src/theme.ts` 负责 `data-theme`、localStorage 镜像 `shiguang-theme`（`index.html` 里的内联脚本在样式加载前先上色，避免闪一下）、`meta theme-color`，以及 Capacitor 内置 `SystemBars.setStyle({style:"LIGHT"|"DARK"|"DEFAULT"})` 换系统栏图标颜色。设置项是 `appearance.theme: "light" | "dark" | "system"`。

## 三、0.4.0 的核心概念：不限时间的待办与便利贴

### 不限时间的待办（关键数据模型）

- `EventItem.untimed: boolean`。为 `true` 时 `start`/`end` 是空字符串、`remindAt` 是 `null`、`remindBeforeMin` 存 0。
- 没做完会“跨天”：**不是改日期**，而是读取时顺延。`core/events.ts` 的 `dayEvents(store, date)` 返回：当天有钟点的 + 当天不限时间的 + 更早日期里还没做完的不限时间的（排在有钟点的后面，先记的在前）。做完的只在完成那天还带着（看 `updatedAt`）。
- 所有“今天有什么”的读取都应该走 `dayEvents`（今天页、助手问答、insight、review 都已改）；不要用 `listEvents(date,date)` 拼当天清单。
- 认识“多日之后”：`shared/dates.ts` 的 `DATE_WORD_RE` 和 `normalizeDateInput` 支持 三天后/两周后/一个月后/下周三/下下周X、今晚/明早 等。
- 规则排程（`core/ai/demo-plan.ts`）：用户明确说“安排/排一下/规划/计划表”才自动补时间（`wantsArrangement`）；没说时间的放进 `PlanDraft.todos`，确认后建成不限时间的待办。真实模型的计划里 `todos` 是可选的；`coercePlanDraft` 会把“有标题但没有可用时间”的块救成待办。
- `eventInputSchema` 的 refine：`untimed` 为真才允许空时间；`eventInputSchema`/`eventPatchSchema` 的时间字段都接受空字符串。
- 通知确认（`core/inbox.ts` 的 `acceptInbox`）：识别结果里没有钟点、用户也没补，就建成不限时间的待办（`overrides.untimed`）。

### 便利贴备注

- 备注就是 `EventItem.note`（最长 500 字）。点待办/提醒弹 `web/src/components/StickyNote.tsx`：黄色便签纸、楷体、`保存 → updateEvent({ note })`；“更多设置”进完整编辑（`EventEditor`）。
- 有备注的条目在列表里显示一个小便签图标和一行备注。

### 导入备份的坑（已修）

`core/transfer.ts` 读备份时原来要求 `end > start`，不限时间的待办会被当成坏数据丢掉。现在 `untimed` 的行直接保留（`start/end` 清空、`remindAt: null`）。改备份/导入逻辑后要跑“换手机”那条测试。

## 四、常用命令与验收标准

```bash
npm run check               # tsc --noEmit + 回归测试（现在 952 项）
npm run build               # 构建 dist/
npm run preview             # 另开终端，127.0.0.1:5180
npm run walkthrough         # Chrome 无头走查（正式构建 235 项），截图 demo-shots/
npm run walkthrough:native  # 假原生桥走查（正式构建 181 项），截图 demo-shots/native/
npm run apk                 # check → build → cap sync → 复制到构建目录 → gradlew assembleRelease → 核对 → 复制到 release/（64 位、32 位各一个）
npm run icons               # 改了 assets/icon.png 后重新生成图标
npm run model               # 下载离线识别的模型（不进仓库）。克隆下来之后、要打带离线识别的包之前跑一次
npm run shots               # 重新生成 README 的截图（docs/images/），要先 build
npm run promo:shots         # 重新生成推广页用的界面（promo/images/app/），要先 build、shots
npm run promo:posters       # 重新生成推广图和分享封面（promo/images/），要先 promo:shots
```

离线也能跑（`test-core.ts` 用内存版存储；走查用本机 Chrome）。

**每次改动的验收线**：`npm run check` 全过 → `npm run build` → `npm run walkthrough` 全过 → 改了原生相关再跑 `walkthrough:native` → 打 APK 并核对（见下）。

### 打包与核对 APK

- 工具链的位置先看环境变量 `JAVA_HOME` / `ANDROID_HOME` / `SHIGUANG_BUILD`，再看项目根目录的 `build-local.json`（不进仓库，写法见 `docs/build.md`）。`npm run apk` 只在 Windows 上跑，国内镜像要在 `build-local.json` 里写 `"mirrors": true` 才走。
- 签名：`android/keystore/` + `keystore.properties`，都不进仓库。**1.5.0 起发布用的是新证书**（指纹以 `32:9a:71:7d` 开头，2026-12-18 换的，原因见第十八节）；旧证书（指纹以 `ad02815a` 开头）留着只签 1.4.1 及更早的包。指纹都记在 `AGENTS.local.md`。这个目录要单独备份。
- 打完之后核对（`aapt2`、`apksigner` 在 Android SDK 的 `build-tools/<版本>/` 里）：
  1. `aapt2 dump badging release/shiguang-X.Y.Z.apk`：核对版本、`launchable-activity`、`native-code` 和权限。确认保留本地提醒权限，且没有 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`、`SYSTEM_ALERT_WINDOW`、`FOREGROUND_SERVICE_MEDIA_PROJECTION` 或 `provides-component:'notification-listener'`。
  2. 用 `unzip -p <apk> assets/public/assets/<index-*.js> | sha256sum` 对照 `dist/assets/` 的同名脚本校验值。再搜索 APK 内的前端脚本，`NotificationWatch`、`FloatingBall`、`手机通知监听`、`屏幕助手` 都应是 0 次。
  3. `aapt2 dump xmltree --file AndroidManifest.xml <apk>`：检查没有 `NotificationWatch`、`BIND_NOTIFICATION_LISTENER_SERVICE`、`FloatingBall` 或 `mediaProjection` 声明。
  4. 把 `classes*.dex` 解到一个临时目录里，用 `rg -a` 或 `grep -a -c` 查保留的 `SystemBars`、`SystemInfo`、`warmOffline`、`vosk_model_new`，以及已移除的监听器和悬浮球类名。
  5. 构建脚本对每个包先检查 APK 清单和 `native-code`（只能是自己这一种架构），再核对 v1、v2、v3 签名并打印证书指纹，通过后才复制到 `release/`：64 位是 `shiguang-X.Y.Z.apk`，32 位是 `shiguang-X.Y.Z-32bit.apk`。
- 打包后停掉 Gradle 守护进程（否则占内存）：到构建目录的 `project/android` 下运行 `gradlew.bat --stop`。
- 版本号要改这些地方：`package.json` 的 `version`、`package-lock.json` 顶层两处 `version`（`npm version --no-git-tag-version` 会顺带改这两处，但注意它可能误改依赖项，改完检查）、`android/app/build.gradle` 的 `versionCode`/`versionName`、`ios/App/App.xcodeproj/project.pbxproj` 的 `CURRENT_PROJECT_VERSION`/`MARKETING_VERSION`、`web/src/pages/SettingsPage.tsx` 页脚的“拾光 X.Y.Z”。
- 发一个版本的完整步骤（改版本号 → 提交并打标签 → 从提交单独克隆出来构建 → 发布前检查安装包里没有个人信息 → 建 Release）写在 docs/releasing.md。工作区里有没提交的改动时更要这样：发布包只能从提交构建，提交时也只挑自己的改动（git update-index --cacheinfo 可以只把某一份内容放进暂存区，不碰工作区）。克隆里没有不进仓库的模型和签名密钥，要先补回去（那份文档的第 3 步）。

## 五、测试与走查的写法约定

- `scripts/test-core.ts`：`eq(actual, expected, label)` 正好三个参数；要带细节用 `check(cond, label, detail)`。每个 step 用 `freshApi()` 拿干净的存储。
- `walkthrough.mjs` / `walkthrough-native.mjs`：一个 `step()` 一个场景；断言用 `check()`；出异常会截图并打印页面末尾文字。
- 假原生桥（`scripts/fake-native-bridge.mjs`）里 `stubs` 列出的方法就是原生侧“有”的方法；页面多调一个没 stub 的方法会被拒绝。给页面加了新的原生调用，记得补 stub（例如 `SystemBars: { setStyle: () => ({}) }`）。
- 走查里找元素：弹层用 `getByRole("dialog", { name })`；表单用 `getByRole("textbox", { name, exact: true })`（`getByLabel("备注")` 会子串匹配到“清除备注”这类按钮，出 strict mode 错误）；`<textarea>` 的内容不在 `innerText` 里，要读 `inputValue()`。
- 助手页一直挂在文档里（切走只是藏起来），找“当前页面”的元素用 `main:visible` 限定；隐藏的助手页会被 `getByRole` 默认排除，但 `getByText` 不会。
- **别把常量/辅助函数用在声明之前**：走查脚本是顺序执行的脚本，`const` 有 TDZ，`Cannot access 'planCards' before initialization` 会让后面一串步骤连环失败。
- 主题相关的断言要等过渡完（`background-color` 有 0.25s transition）：先 `waitForFunction(() => document.documentElement.dataset.theme === ...)`，再等计算样式真的换过来（`pickTheme` 里读 `.app-shell` 的底色等到为止）。只数着 400ms 等不够：页面忙的时候那一下过渡会晚一点才开始，底色还是旧的。
- “已删除”“已保存”这类提示比列表重绘早一拍：删除后的断言要等那一行 `waitFor({ state: "detached" })`，别在提示一出来就数个数（偶发 97/1）。
- 示例数据里“昨天”已经有一篇总结；给“前一天”补写总结的走查要再往前翻一天。
- 同一毫秒创建的两件不限时间待办按 `createdAt` 再按 id 排，顺序不保证；测试里比集合，别比数组顺序。
- 按文字找标题要加 `{ exact: true }`：同一个词会出现在别处（提示条、气泡里的话、按钮上），不带 exact 会匹配进去，strict mode 报错。
- **说明收在问号里，不点开就不在页面文字里**（见第六节）。要断言这些话，用两套走查里都有的 `hintTexts(scope)`：把一块里看得见的问号逐个点开、收齐说明、按 Esc 关掉。提示条、便签、弹层里的说明都可以这样取。
- **找卡片用 testid，别再“找标题再往上找 `rounded-[20px]`”**（便签不是圆角 20，找不到）：计划草案 `plan-card`（确认后换成 `plan-done`，排的是哪一天 `plan-day`，待办那一组 `plan-todos`）、待确认的账目/日程/生活记录 `actions-card`、截图识别 `vision-card`、今天页的建议 `daily-plan`、语音设置 `voice-settings`、本机模型 `device-model`。
- `getByRole("button", { name: "AI 助手" })` 会撞上助手页标题旁的问号（它的名字是「说明：AI 助手现在怎么回答」），在助手页上就是两个，出 strict mode 错误。底部导航那一个要写成 `page.locator('nav[aria-label="主导航"]').getByRole(...)`。
- 助手页的回答下面只在“这一条用的方式和现在不一样”时才标「本地规则 / 本机模型 / 真实模型」，平时只有标题旁那一个状态；别去数回答下面有没有这个词。
- `<Field>` 的标签和输入框靠 `useId()` + `for` 连着，**问号是按钮，不能放进 label 里**（放进去 label 会连到按钮上，输入框就没有名字了）。输入框外面又包了一层 `div` 的（API Key、听写模型、日程的“提前提醒”），`Field` 给不到它 id，要在输入框上自己写 `aria-label`。
- 走查出错时会打印 Playwright 调用记录的前 12 行（没显示、还在动、被别的元素挡住，里面都写着）。一步里换了页面的（「今天的建议」那一步），记得在 `finally` 里换回去，否则后面所有步骤都跑在临时那一页上。
- 两套走查可以任意顺序跑：网页走查开头只清 `demo-shots/` 自己那一层，不动 `demo-shots/native/`（以前是整个目录删掉，后跑的那套会把先跑的截图清掉）。
- 应用内走查验证设置页没有跨应用监听和悬浮窗入口，并确认手动粘贴通知仍可以生成待确认项。账单识图测试沿用用户主动选图的入口。
- 每日建议要等原生桥初始化后再发模型请求。假桥走查等 `LocalNotifications.schedule`，避免请求先走浏览器而被跨域拦下。

## 六、界面风格与文案

- 浅色主题：白底（`#f6f6f7` 页面、`#ffffff` 卡片）、朱砂色强调 `#c8553d`；深色：黑底（`#0e0e10`）、强调 `#e3694e`。标题用宋体（`font-display`），数字用衬线（`font-num`），便利贴用楷体（`font-hand`）。
- **不要写死颜色**（`#xxxxxx`、`bg-[#...]`），用主题变量：`bg-paper/card/paper-deep`、`text-ink/ink-soft/ink-faint`、`text-accent`、`text-good`、`text-warn-ink`、`bg-warn-soft` 等。新颜色先加进 `index.css` 的两套变量。
- 文案：中文、平和、具体，避免“赋能”“智能体”这类词；错误信息说清怎么解决。涉及“概数”不猜（“三十多块”不写成 30）。
- **页面上少放字**（1.5.0 之前改的）：一个功能是干什么的、怎么用，不写在页面上，收进标题旁的问号 `<Hint text="…" about="标题" />`（`web/src/components/Hint.tsx`，从 `ui.tsx` 导出），点一下才显示。页面上只留标题、当前的状态、和要用户马上做决定有关的话。几处自动变成问号：`SettingsCard` 的 `description`、`ToggleRow` 的 `hint`、`Field` 的 `hint`、`SectionTitle` 的 `hint`；要“几个字 + 问号”用 `<HintText label="会发给模型什么" text="…" />`。
  - **标题已经把功能说明白的，不加问号**（“今天的建议”“待确认的账目”“计划草案”“记住对话里说的话”“到点提醒我”这类；按钮和界面本身已经把流程说清了）。加问号的条件：怎么用不显然、有后果（会丢数据、要重填 Key）、或者涉及隐私（发了什么、存在哪）。1.5.0 之前那轮先收了一版，用户嫌问号太多又删了一批——新加界面时先问“标题自己说明白了吗”。
  - **照常显示、不收进问号的**：状态和原因（次数用完了、模型没连上的原话、上次备份失败）、危险操作前的说明（覆盖导入、解除绑定、清空）、空状态下的一句话。`Field` 的 `note` 就是给这种话用的（比如“接口地址已修改，保存时会清除原来的 Key”）。
  - 每页的副标题、每个区块自己的小标题尽量去掉；分组的名字（“我的偏好”“每天的目标”）可以留。
  - 问号是个按钮，**不能放进 `<label>` 里**（见第五节）。卡片标题旁的小字别太长——标题是 `flex-1`（`flex-basis: 0`），旁边放长句子会把标题挤成一列竖排字（账单卡片出过一次）。
- **对话页照聊天软件**：用户的话在右边绿色气泡（`.bubble.bubble-me`，`--color-chat-me` / `--color-chat-me-ink`），助手在左边白色气泡带尾巴和头像（`.bubble.bubble-other`、`.chat-avatar`），隔了 5 分钟以上插一条时间（`.chat-time`），助手连着说的几句只在第一句旁放头像。助手页的标题和气泡用无衬线（`font-sans`），别的页标题仍是宋体。回答下面一行是“参考了本机记录”和“思考过程”。
- **推荐和建议写在便签上**：`PlanCard` 和今天页的“今天的建议”用 `.note-card`，事件备注弹层用 `.sticky-note`（顶上一截胶带、右下角折起，入场是 `animate-note-in` 的回弹）。便签有三种浅色纸：浅黄（默认）、浅蓝（`.note-blue`）、浅绿（`.note-green`），`ui.tsx` 的 `noteVariant(seed)` 按内容挑一种，同一张便签每次都是同一种；三种在浅色和深色主题下都是浅色纸（深色主题下像贴在深色桌面上），`.note-blue`/`.note-green` 覆盖的是 `--color-note` 那组变量，里面文字用的 `text-note-ink/-soft`、`divide-note-line/70` 会跟着换。会弹出来的卡片（待确认的账目、截图识别、示例）用 `Card` + `animate-card-in`。便签上的字用便签自己的颜色，别用 `text-ink`。
- **对话主题可以换**（设置 → 对话主题，`settings.assistant.chatTheme`）：页面根节点带 `chat-wechat`（默认，上面的微信样式）/ `chat-classic`（整块圆角卡片，无头像无尾巴）/ `chat-qq`（`--color-chat-qq` 蓝气泡、圆头像）/ `chat-plain`（无气泡，说话的人用行内前缀“我：”“拾光：”写在句前）。主题的 CSS 盖在微信样式后面；**纯文字的说话人前缀用的也是 `.bubble::before`（尾巴那个伪元素）**，要把尾巴的 `position/border` 一起重置回来， blanket 的 `display:none` 会把前缀一起藏掉。卡片和便签不受主题影响。
- **悬浮按钮要 portal 到 body**：`.stagger` 子元素的入场动画让 Chromium 把里面的 `position: fixed` 退化成按页面定位（记账页“记一笔”出过：拖出来的位置对不上屏幕）。`LedgerPage` 的记一笔按钮用 `createPortal(…, document.body)`；拖动用 pointer 事件 + `touch-none`，挪过 6px 才算拖（松手后的 click 用 ref 拦下），位置存 `localStorage`（键 `shiguang-ledger-fab`）。
- 小按钮不换行：`Button` 基类带 `whitespace-nowrap`（窄屏、大字号的机器上“去设置”“加载一下”这类按钮以前会折成两行）。页面内容要给悬浮按钮让位：记账页根节点 `pb-24`。
- **状态栏和手势条的高度问原生**：应用是 edge-to-edge 的（`MainActivity` 里 `EdgeToEdge.enable`），`env(safe-area-inset-top)` 在一部分机型的 WebView 上是 0，页面顶到状态栏里去了。`SystemInfoPlugin.safeInsets()` 返回真实的上/下高度（dp），`native.ts` 的 `watchSafeInsets()` 在启动和窗口尺寸变化时写进 `--safe-area-inset-*`；CSS 里 `--safe-top/-bottom` 取 `max(原生值, env())`，网页版不受影响。假桥里 `SystemInfo.safeInsets` 桩返回 24/12。
- 开关照 iOS（`Toggle`：`bg-switch` / `bg-switch-off`）。示例卡片、状态行、按钮都用大的圆角。
- 问号的说明开在弹层里时，Esc 和安卓返回键先收起说明，弹层不跟着关：`Hint` 在 `window` 的捕获阶段把 Esc `preventDefault()`，`Sheet` 和便利贴看 `defaultPrevented`；应用的返回键（`App.tsx` 的 `onBack`）往 `document.body` 派发一个可取消的 Escape，有说明开着就先收起它。

## 七、数据与识别的约定（既有）

- 每次对话前 `core/insight.ts` 先把本机数据整理成“此刻的情况 + 过去 28 天的完成规律”，写进提示词；没有的数据不列、不说“参考了”。
- 模型输出不规整时 `core/ai/coerce.ts` 尽量修（数值、日期、字段别名、截断的 JSON、只输出 JSON 的请求失败重试）；只有完全没法用时才退回本机规则并如实注明。
- 手动通知提取由 `core/inbox.ts` 处理，用户在助手里打开“粘贴一条通知”。提取结果先进入待确认；旧版本已入库的待确认结果继续保留。
- Android 原生插件在 `android/app/src/main/java/app/shiguang/assistant/`，机型、应用详情、提醒和电池设置入口由 `SystemInfoPlugin` 提供。

## 八、安卓安装包和安全提示

手机曾报告 `a.gry.BulimiaTGen.f`（项目此前记录为 `a.gray.BulimiaTGen.F`）。0.8.2 默认包已排除通知监听服务，但仍声明跨应用悬浮窗和屏幕捕获前台服务。这两项是旧版 APK 中可以核对的候选因素。仅凭检测名无法确定触发项或判定是否误报。0.8.3 移除这些能力和源码，详情见第十八节。

- 应用打开系统电池优化列表 `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS`，由用户自己设置。不申请 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`。查询状态和打开列表由 `SystemInfoPlugin` 负责。
- `res/xml/network_security_config.xml` 和 `android:usesCleartextTraffic="false"` 禁止明文流量。模型接口地址使用 HTTPS。
- `android/app/build.gradle` 的 `signingConfigs.release` 启用 v1、v2 和 v3 签名。核对 v1 时运行 `apksigner verify -v --min-sdk-version 23 <apk>`，因为按应用的 minSdk 26 验证时工具默认跳过 v1。
- `RECORD_AUDIO` 用于安卓语音对话，只有使用话筒时才申请。离线识别、本地提醒的精确闹钟和重启后恢复提醒有各自的用途，见第十节和第十六节。

## 九、应用图标（0.4.3 起；1.4 换成「日出」；之后换成「时钟与对勾」）

- **应用图标**：源文件是 `assets/icon.png`（1254×1254，透明底，四周留白）。现在是“墨色圆环做成表盘，朱红的对勾当指针，右上角一颗朱红的太阳”。**和通知栏小图标（`res/drawable/ic_stat_shiguang.xml`）是同一个图形**：`ic_stat_shiguang.xml` 是手画的 24dp 单色版，省掉了三段刻度（小尺寸下看不清），保留表盘缺口的圆弧、对勾指针和日光圆点。原来那两张（“半个朱红的太阳升在一道墨线上”、更早的 3D 插画）都不用了。
- `scripts/make-icons.mjs` 用无头 Chrome 按图形的实际可见范围缩放，生成安卓五种密度的 `ic_launcher_foreground`/`ic_launcher`/`ic_launcher_round`，以及 `web/public/icon-192.png`、`icon-512.png`、`apple-touch-icon.png`、iOS 的 `AppIcon-512@2x.png` 和三张启动图，顺手也出推广页用的 `promo/images/icon.png`。换了图就跑 `npm run icons`，再跑 `npm run shots` 更新 README 的门面图，最后跑 `npm run promo:posters` 重出推广图（海报里嵌了图标）。`web/public/sw.js` 的缓存名要跟着加一版（现在是 `shiguang-shell-v2`），不然装到主屏幕的旧页面还在用旧图标。
- **比例**：脚本顶部的 `MARK`（0.74）是图形最长边占图标可见区域的比例。自适应图标的前景画在 108dp 的画布上，启动器只露出中间 72dp，所以前景按 `MARK × 72 / 108` 缩放。系统只保证直径 66dp 的安全区不被裁；现在这个图形把 `MARK` 调到 0.8 就顶到安全区的边了，再大圆形遮罩会切到图形。旧式图标（`ic_launcher.png`、`ic_launcher_round.png`）是整张露出来的，所以脚本给它们垫了暖白底（`#fffbf5`）。
- 桌面图标底色是 `@color/ic_launcher_background`（暖白 `#fffbf5`，和 `scripts/make-icons.mjs` 里的 `PAPER` 保持一致），和 `values-night` 无关。

## 十、小米 / 红米的本地提醒

- 有的澎湃OS版本额外限制应用在后台发送本地通知（小米开发者文档 pId=1626）。提醒没弹出来时，在 应用信息 → 权限管理 里查找“后台发送本地通知”（如果有）。同时核对拾光自己的通知权限和系统省电策略。

## 十一、记忆、对话摘要、取舍和每天的建议（0.5.0）

**本地存储的四个新 key**（都在 `kv` 表里，都没有 zod 之外的结构）：

- `memories` → `MemoryItem[]`（`core/memory.ts`）。`kind` 只有 preference / fact / goal / routine 四种；`text` 是“事情本身”，不带主语“我”；`source` 是 chat / manual；`evidence` 是当时的原话；`seen` 是说过几次。`loadMemories` 按 `updatedAt` 新的在前，读的时候逐条 `safeParse`，坏数据跳过。上限 `MEMORY_KEEP = 60`：满了先淘汰对话里记下的、最久没提到的那条（从尾部往前找 chat），自己添加的尽量留着，**刚记下的那条不动**。同一件事（去掉空白标点后相同）只累加 seen；`不X` / `别X` 和 `X` 视为相反的说法，新的进来时旧的那条让位。
- `chatSummary` → `{ text, through, updatedAt }`（`core/summary.ts` + `core/chat.ts`）。`through` 是“存下来的对话里，最早有几轮已经压进摘要”。`foldChat` 在每次对话之前调用：窗口外的轮数（`turns.length - CONTEXT_TURNS`）比 `through` 多出 `FOLD_EVERY = 10` 才压一批；**最近 6 轮不压**。接了真实模型时交给模型输出“更新后的完整摘要 + 新的长期偏好”，摘要**整段替换**（不要接在旧摘要后面，否则同一件事越写越多）；模型失败时退回规则压的那一份（`digestTurns`，数排过几次计划、问过几次安排 / 身体，剩下的按原话归并出问得最多的三句）。`appendChat` 在对话超过 `CHAT_KEEP = 40` 轮、裁掉最早的几轮时，把 `through` 一起往前挪；`clearChat` 连摘要一起清掉。
- `planFeedback` → `PlanFeedback[]`（`core/feedback.ts`）。`recordPlanFeedback(source, items)` 记“每项建议的类别、时段（由开始时间算）有没有被保留”，最多留 200 条。`tasteOf` 算出 `samples / byCategory / bySlot / lowCombos`；`lowCombos` 是“至少看过 3 次、保留不到四成”的类别 × 时段组合，`isDisliked` 用它。规则排程（`demo-plan.ts`）在 `lowCombos` 非空时把落在那个时段的窗口挪到最后，并且**额外把这类事的其它默认窗口提到前面**（只挪原来的窗口会仍然落在同一个时段）；每日推荐里它是 `unwanted` 的一部分。
- `dailyPlan` → `DailyPlanRecord`（`core/daily.ts`）。只有一条，记着“今天这一版建议”的 `date / status(pending|accepted|dismissed|none) / plan / basedOn / aiMode / degraded / variant / createdAt`。

**每天的建议的工作方式**（`core/daily.ts` 的 `recommendDay`）：

- 候选（`DailyCandidate`）按要紧程度挑：一直没做完的待办（`carry`，带 `eventId`）、昨天总结给今天定的重点（`focus`，原来那天还挂着同名的没做完的行程时也带 `eventId`）、固定在周几做的事（`routine`，来自 `patterns.habits` 的 `weekdays` + `usualStart`，**不挪时间**）、用户说过的固定安排（`routineMemory`，把“每周三晚上”换成“今天晚上”交给 `buildDemoPlan` 认时段，前面加“安排”逼它出时间块）、这一周落下的运动 / 学习目标（`target`，同一类已有 routine 候选时就不补）、说过的目标（`goal`）。
- 放置（`settle`）：能挪的事在“想放的时间”前后各两小时、一刻钟一步找空档；01 不早于 `max(起床, 现在+10分钟)`、不晚于睡觉；避开今天已有的行程和记忆里“几点以后 / 以前不做什么”“某个时段不做某类事”（`avoidFromMemories` / `avoidSlotsFromMemories`，**带具体钟点的只按时间段算，不再按整个时段算**）；`unwanted` 里“对建议的取舍”只作用于助手挑的事（target / goal 等），固定安排（routine）不受以前“去掉过建议”的影响。
- 一天排多少：`capacity = round(avgDone)` 夹在 2–5，记录不足 3 天时先按 3；不限时间的新建议最多 2 条。说明（`analysis`）里**不再重复一遍清单**，只写清单里看不出来的事（哪些是之前留下的、哪些没定时间、为什么不多排）。
- 「换一版」（`regenerateDailyRecommendation`，`fresh: true`）：能挪的事整体挪 ±45/±90… 分钟，上一版排过的可选项（`OPTIONAL_KINDS`）让位给别的；模型路径本来就把 `variant` 写进提示词。
- 一天只排一次：`dailyRecommendation(now)` 第一次调用时生成并存成 pending；之后读到同一版。排好的时间**只要有一项已经过了**，会照着现在的时间重排一版（`variant + 1`，不挪时间、不让位）；全都过了又排不出东西时返回 null，不显示。用掉 / 先不用之后今天是 null；关掉再打开这个功能时 `updateSettings` 会 `clearDailyPlan`，当天就能重新出现。
- 确认（`core/planner.ts` 的 `confirmPlan`）：块里有 `eventId` 的，是 `updateEvent(eventId, { date, start, end, untimed: false, status: "pending", remindBeforeMin })`——给原待办定上时间、把没做完的行程改到今天；`updateEvent` 找不到那条（建议出来之后被删了）时 `catch(() => null)`，退回新建一条。待办里带 `eventId` 且那条还在的，不重复新建。
- 模型路径（`composeWithModel`）：只认本机底稿里给过的 `eventId`，别的一律丢掉（`safe()` 白名单）；返回空计划时抛错，用规则那一版并写 `degraded`。`dailyMessages` 里【关于用户，他自己说过的】和【取舍】都来自 `describeInsight`。

**界面上对应的三块**：

- `web/src/components/AssistantCards.tsx` 的 `PlanCard`：新增 `title / source / onConfirmed`；`noteTaste(keep)` 在确认（保留哪些）、重新生成、不要了（全部记为没保留）时调用 `api.recordPlanFeedback`，记不下来不影响用户；带 `eventId` 的块标“之前留下的”。确认后的说明里带“其中 N 项是之前留下的，已经给它定上今天的时间”。
- `web/src/pages/TodayPage.tsx` 的 `DailyPlanCard`：只在今天、且 `settings.assistant.dailyPlan` 开着时显示；卡片 `testId="daily-plan"`（`Card` 组件现在接受 `testId` 并转成 `data-testid`，不要直接把 `data-testid` 写在 `Card` 上——它不会转发）；“看看安排”打开 `Sheet`（`bare` 模式，标题由 PlanCard 自己出，避免重复），确认 / 换一版 / 不要了都由 `useDailyRecommendationActions` 收尾。
- `web/src/pages/SettingsPage.tsx` 的 `AssistantSettings`：两个开关（`assistant.memory` / `assistant.dailyPlan`，切换即保存）、已经记住的清单（类别徽标、来路、日期、说过几次、当时的原话、逐条忘掉）、“自己添加一条”（选类别 + 一句话）、“全部忘掉”（先确认）、`<details>`“从记录里看出来的习惯”（`useHabits()`）。关掉 `assistant.memory` 只管“不再从对话里记”，读提示词时照旧参考已经记下的（要彻底不用就全部忘掉）。
- 清空对话（`AssistantPage`）的说明写着“摘要一起清掉、助手记忆不受影响”；`wipeAll` 会清掉 memories / chatSummary / planFeedback / dailyPlan 和 `assistant` 设置。

**测试和走查里的约定**：

- 每日推荐的测试全部传固定的 `now`（`dailyRecommendation(now)` / `regenerateDailyRecommendation(now)` / `setDailyRecommendationStatus(status, now)` / `confirmPlan(draft, now)` 都加了可选参数，平时用真实时间）。测试里的“现在”固定成 2026-12-09 周三 07:00（`wedAt`），数据按星期构造。
- 两套走查里的“今天的建议”都用 `page.clock.setFixedTime(今天 10:00)` 开一个新页面来跑（`let page`，步骤里临时换过去、跑完关掉换回来）：每日推荐跟几点有关，不能跟着真实时间跑；新页面和主页面共享同一个 context 的 IndexedDB。
- 走查断言建议卡片用 `getByTestId("daily-plan")`；`Sheet` 的 `bare` 模式只是因为里面自带标题，`aria-label` 还是 title，`getByRole("dialog", { name: "今天的建议" })` 照常可用。
- 示例数据里今天 15:00-16:00 有“整理项目周报”，往 16:00 放的块确认时会被顺延到 16:05（`resolveDayBlocks` 留 5 分钟间隔）——写断言时别假设“确认后还是模型给的时间”。

## 十二、图片识别入口

健康和账单识图接收用户主动选择的图片，经 `core/vision.ts` 分析，结果由用户确认后保存。0.6.0 新增的跨应用屏幕助手已在 0.8.3 删除，参见第十八节。

## 十三、对话里说“确认”也要真正写入（0.6.1）

用户反馈：在对话里看到“都记好了，等你确认”，接着发一句“确认”，模型回“都存下了，本月支出到 72.8 元，一共 4 笔”，但记账页里什么都没有。根因：待确认的账目/日程只存在于对话卡片的组件状态里，真正写入靠卡片上的确认按钮；用户打“确认”只是又发了一句话，模型顺着编了结果。

修法（不要退回）：

- `core/pending.ts`：每轮给出 `actions` 后把这一批存进 kv `pendingActions`（只留最近一批）；`commitActions`（卡片按钮）和 `discardPendingActions`（卡片“不要了”，带 actions 比对，避免清掉新一批）都会清掉它。
- `core/api.ts` 的 `agent`：**在调用模型之前**先看这句话是不是确认/取消（`isConfirmText` / `isCancelText`）。有 pending 且说“确认/保存/好的”时：直接逐条 `commitAction`、清 pending、`dataChanged`，发 `{type:"confirmed"}` 事件和一段程序生成的回答（列出写进去的摘要 + 本月支出合计，合计从账本里算），并把这一轮写进对话记录。说“取消/不要了”时只清掉，不写。没有 pending 时只有强确认词（“确认/保存/都存下”）才拦截，回“现在没有等你确认的内容”，其余交给模型。
- `core/agent/live.ts` 提示词第 15 条：工具只生成待确认建议，明说“不要说已经存下/已记账/已加入日程”。
- UI（`AssistantPage`）：收到 `confirmed` 事件后，把最后一张 `state:"ready"` 的待确认卡片改成“已保存”；`ActionsCard` 新增 `saved` prop（对话那边写进去时显示同样的“已保存”），内部计数变量改名为 `counts`。
- 注意 `pendingActions` 不进备份（它是对话的中间状态，很快会被清掉）；`wipeAll` 会把它一起清掉，加新的 kv 数据时别忘了同步这份清单。
- 测试：`test-core.ts` 有专门两步覆盖（对话确认、卡片确认后不重复、取消、重启后还能接上、日程同理、确认时不再请求模型并断言对话记录）；网页走查新增“助手：对话里说确认，账真的写进账本”一步（打字确认 → 卡片变已保存 → 记账页多一笔）。

## 十四、苹果版（0.7.0）

同一套网页代码，加了一个 Capacitor iOS 外壳。**开发环境是 Windows，没有 Xcode，iOS 的编译/运行/签名都没有验证过**；能验证的是：工程由 Capacitor 正常生成、网页包能同步进去、图标/启动图/Info.plist 都配好了。

- 生成方式：`npm install @capacitor/ios@^9.1.0`，`npx cap add ios`。`ios/` 用 **Swift Package Manager**（`ios/App/CapApp-SPM/Package.swift`），不需要 CocoaPods；Windows 上 `cap add/sync` 都能跑。
- 工程设置：Bundle ID `app.shiguang.assistant`，显示名“拾光”，只支持 iPhone（`TARGETED_DEVICE_FAMILY = "1"`），竖屏，最低 iOS 16.0。`MARKETING_VERSION = 0.7.0`、`CURRENT_PROJECT_VERSION = 13`（0.7.0 当时的值；之后每次发版和 `package.json`、安卓的 versionCode 一起改，见第四节“版本号”）。
- Info.plist：`NSPhotoLibraryUsageDescription` / `NSCameraUsageDescription`（识图要从相册选图或拍照）、`ITSAppUsesNonExemptEncryption=false`、`UIRequiredDeviceCapabilities=arm64`、iPhone 只留竖屏。改完 plist 后不需要重新 `cap sync`，Xcode 直接读。
- 图标和启动图：`npm run icons` 会写 `ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png`（1024，暖白底不透明）和 `Splash.imageset/` 三张 2732 暖白底图；模板本身就是单张 1024 的 AppIcon，不用改 Contents.json。
- 平台差异（`web/src/native.ts` 的 `isIOS`）：
  - 语音对话的录音、识别和朗读原生代码只在 Android 工程中实现，iOS 的设置页显示说明。
  - `ReminderSettings` 的电池优化行、今天页提醒面板的“去开启”按钮在 iOS 上隐藏；`openNotificationSettings` 在 iOS 上是空操作（没有对应的原生接口）。
  - 提醒、备份分享、Filesystem、CapacitorHttp 用官方插件，理论上都可用；深色主题的状态栏图标颜色在 iOS 上跟随系统默认（没有原生调用）。
- 构建：Mac 上 `npm install && npm run build && npx cap sync ios`，`npx cap open ios`，Signing 选 Team 后 Run。免费 Apple ID 签 7 天过期；分发要 Apple Developer Program。
- 没有 Mac 时可以用云端 macOS（GitHub Actions macos runner / MacStadium）编译，但签名证书和描述文件仍需用户自己的 Apple 账号。**不要声称已经产出可安装的 iOS 包：Windows 上做不到。**

## 十五、账单截图记账（0.7.0）

用户上传支付宝/微信账单截图时，原来的识图只认身体数据，结果里只有“没有读出能用的数值”。现在识图先分辨类型，账单逐笔读出来，确认后写进账本。

- `visionResultSchema` 新增 `kind: health|bill|other`、`bills: VisionBill[]`（date/time/merchant/amount 正数元/type/category/account）。示例数据 `sampleVisionResult()` 补了 `kind:"health", bills: []`。
- 提示词 `visionMessages`：先判断健康截图 / 支付账单 / 都不是；账单规则：一行一笔、金额写正数、type 看正负、只有月日按最近的一天（提示词里带 `todayLocal()`）、跳过“交易关闭/失败/已取消”、分类限定在 `LEDGER_*_CATEGORIES`、account 看 App、不要抄手机号/身份证/银行卡/验证码。
- `coerceVisionResult`：`billDate` 处理无年份（落在未来则减一年）、`coerceBill` 修金额、收支、时刻；“没有读出能用的数值”只在 health 下出现，账单没认出来单独说。
- UI `VisionCard`：账单时标题变“账单截图里读到的账目”，逐条勾选，按钮“记进账本（N 笔）”走 `commitActions`（source 是 ai，分类在 `core/ledger.ts` 归一到合法值），卡片变成“已记 N 笔账”。身体数据路径不变。
- 测试：core 两步（解析：负数/加号、无年份、金额 0 丢弃、health 不受影响；提交：入库、分类归一）；应用内走查新增“账单截图：读成一笔笔账，逐笔记进账本”一步（假模型返回账单 → 上传 → 勾选 → 记进账本 → 记账页出现）。
- 识图仍然只在接入真实模型时可用；演示模式返回示例身体数据，不会假装读账单。

同一版的 PWA（iPhone 无需 Mac 的安装方式）使用 `web/public/manifest.webmanifest`、`web/public/sw.js` 和 `index.html` 的 manifest/apple meta。`main.tsx` 在非原生平台注册 Service Worker。离线缓存只缓存本域静态资源，页面导航走网络优先。网页走查检查清单、图标、iOS meta 和 Service Worker。iPhone “添加到主屏幕”后可全屏使用，提醒需要页面打开，Safari 存储可能被系统清理。真正的 .ipa 仍需 Mac 编译（见第十四节）。

## 十六、语音对话：点话筒直接说（0.8.0；0.8.1 加了不用 Key 的两条路）

用户嫌“靠输入法语音转文字”麻烦，要应用自己听、自己说（0.8.0）。之后又问“没有语音模型怎么办，能不能内置到安装包里”，所以 0.8.1 把听写做成三条路，**不用 Key 也能用**。只在安卓应用里可用；iPhone 没有这部分原生代码，`SettingsPage.tsx` 的 `isIOS` 分支会说明；网页里同理（`hasVoice` 为假）。

**听写的三条路（不要改回去）**：

- `offline` 内置的离线识别：开源引擎 Vosk（Maven 上的 `com.alphacephei:vosk-android:0.3.75`，它依赖 JNA）加中文小模型 `vosk-model-small-cn-0.22`。模型不放在仓库里（解出来 68 MB 的第三方文件），用 `npm run model`（`scripts/fetch-model.mjs`）下载到 `android/app/src/main/assets/models/vosk-model-small-cn-0.22/`（13 个文件），这个目录在 `.gitignore` 里。带着它打的安装包有六十多 MB；没下载也能打包，只是没有离线这一条路（`build-apk.mjs` 打包前会提示）。不用 Key、不联网，录音不出手机。它是小模型，准确率有限（没在真机上试过，见第十七节）。
- `system` 手机自带的识别：`android.speech.SpeechRecognizer`，厂商或谷歌的引擎，一般要联网。**国行小米/红米通常没有这个服务**（查过资料，`isRecognitionAvailable()` 多半是 false），所以它只是“有就用”，不能指望。`SpeechRecognizer` 只能在界面线程上创建和调用：插件方法跑在 `CapacitorPlugins` 线程上，必须 `getBridge().executeOnMainThread(...)`（权限回调本来就在界面线程上，可以直接调）。
- `model` 模型接口听写（0.8.0 的那条路，见下）。
- `auto` 的顺序：手机自带的 → 模型接口 → 内置的离线识别（`core/voice.ts` 的 `resolveVoiceInput`）。模型接口回 404/405（`isUnsupportedTranscriber`）时，那一段录音还在原生层手里，页面调 `Voice.transcribeOffline()` 让离线引擎认它，**用户不用再说一遍**；这次打开应用期间（`useVoiceTalk` 的 `modelUnsupported`）不再先去找模型接口。

**离线引擎（`OfflineSpeech.java`）**：

- 第一次用要把模型从安装包里解到 `filesDir/models/vosk-model-small-cn-0.22/`，解完写一个 `unpacked` 记号文件。（assets 里以点开头的文件会被 `ignoreAssetsPattern` 丢掉，记号别用点开头。）
- 模型的加载和放掉都排在 `loader` 这个单线程上；加载时**不拿着 `lock`**（`new Model` 要一两秒，拿着锁会卡住录音线程）。`prepare()` 开头先看 `model != null`：提前加载（`warmOffline`）和录音线程可能前后脚各要一次，别加载出两份（一份占几百 MB 内存）。
- 录音线程一边录一边 `feed`：引擎没加载好时先把帧攒在 `waiting` 里（最多 28 秒，不到 1 MB），加载好了补喂。录音都停了还没加载好，`finish()` 最多再等 `LOAD_WAIT_MS`（20 秒），同时发 `recordingWaiting` 事件，页面把“正在听”换成“正在转文字”。
- Vosk 给的是一小段 JSON：说完的一段是 `{"text": "记 一笔"}`（每停顿一下算一段），没说完的是 `{"partial": "…"}`；词之间有空格、没有标点。原生层只交“几段话”（`segments`），**整理成句子在 `core/voice.ts` 的 `shapeOfflineTranscript`**：去掉汉字之间的空格（英文单词之间的留着），段和段之间补逗号。
- 原生库加载不了（`LinkageError`）、模型坏了、认的时候抛异常，都收进 `failure`，不让应用崩；原因由界面写出来。`start()` 会把上一轮的 `failure` 清掉，下次点话筒再试一遍。
- 切到后台（`handleOnStop`）把模型从内存里放掉，下次用再加载。

**录音编号 `seq`（0.8.1 修的隐患）**：`startRecording` 返回 `seq`，`recordingStopped` / `recordingPartial` / `recordingWaiting` 和系统识别的三个事件都带着它，页面只认编号对得上的。0.8.0 的原生事件没带 `seq`、页面却按编号过滤，真机上模型接口那条路会一直等不到“停了”；假桥碰巧替它补了编号，所以当时没发现。

**要完权限接着做什么**：`pendingAfterPermission`（`record` 或 `system`）。两个开始的方法里都要先设好，不然上一次点过系统识别之后，录音那条会被带偏。

**0.8.0 的分工（不变）**：

- 录音、停顿判断、上传听写、朗读都在原生层（`android/.../VoicePlugin.java`，JS 侧 `web/src/native.ts` 的 `Voice` 插件）。走模型接口时**录音不经过页面**：原生层把 WAV 直接装进 multipart 请求发出去，页面只拿到 `{status, text}`。
- 听写请求借用了 Capacitor 自带的 `com.getcapacitor.plugin.util.HttpRequestHandler.request(call, "POST", bridge)`：构造一个不回调的 `PluginCall`，`dataType: "formData"` + `data` 数组（`{type:"string"}` 和 `{type:"base64File", fileName, contentType}`）。**升级 Capacitor 后先编译**：这个类是 public 的，但不在文档承诺的公开 API 里。
- 请求怎么写、结果怎么读、出错怎么说、以及“听→想→读→再听”这一圈，在 `core/voice.ts`（Node 里可测）。`transcribeSpeech(settings, send)` 只把接口地址、Key、模型名交给注入的 `send`，**Key 不出 core**。
- 默认听写模型按接口地址选：**bigmodel.cn 用 `glm-asr-2512`**（旧的 `glm-asr` 作为备用，模型名不存在时自动换它再试一次），其他地址用 `whisper-1`；设置里“听写模型”填了就以填的为准。智谱的请求要带 `stream=false`，别处不带。接口回的文字可能直接是 `{text}`，也可能套在 `choices[0].message.content` 里：两种都认。
- 录音参数：16 kHz 单声道 PCM16，只放内存（**不写文件**），最多 28 秒。WAV 头在 `toWav` 里手写 44 字节。可用时开 `NoiseSuppressor` / `AutomaticGainControl`。
- 停顿判断：100 ms 一帧，均方根音量；峰值两秒左右衰减一半，阈值取 `max(250, 峰值×0.15)`；开口后连续 1.5 秒低于阈值就算说完；10 秒没人说话就停（`nospeech`）。设备差异大，**这套阈值没有真机调过**；设置里的“说完停一下就发送”可以关掉改手动。离线那条路上，音量上没看出来有人说话、引擎却认出了字时，以引擎为准（`nospeech` 改成 `autospeech`）。
- 朗读用系统 `TextToSpeech`：默认引擎不支持中文时依次试手机里别的引擎。读完、被停、出错都推 `speakingDone`，JS 侧还有超时兜底（`sayOnce`）。
- 权限：`RECORD_AUDIO`，用 Capacitor 的 `@Permission(alias="mic")` + `requestPermissionForAlias`，第一次点话筒时系统才问。切到后台（`handleOnStop`）就停录音、停朗读。

**页面侧**：

- `web/src/voice.ts`：`recordOnce`（开录音 → 等“停了” → 交给模型接口，或者离线引擎的文字直接就在事件里）、`hearWithSystem`（手机自带的识别）、`sayOnce`（读一句）、`useVoiceTalk`（挑好用哪一边，把 `VoiceLoop` 接到助手会话）。每一句听之前都重新问一次原生层的状态（`voiceStatus()`），手机上有没有系统识别可能是刚变的。
- **没接模型时话筒也在**（`enabled: voiceEnabled`，不再要求 `aiMode === "live"`）：听写有离线那条路，回答由本机的规则来。
- 助手页：输入框空着时发送按钮变成话筒（`data-testid="voice-mic"`）；听的时候是强调色，点一下立刻结束；读的时候点它是打断。状态栏 `data-testid="voice-bar"`：正在听/转文字/在想/正在读、音量条、已经认出来的字（`heard`）、“连续对话”“结束”。输入框一打字就结束正在听的那一段。
- `VoiceLoop` 用 `epoch` 作废上一轮；`end()` 让正在想的那句照常显示、但不再读。轮次自己停下时要把界面上的“连续对话”一起关掉（`useVoiceTalk` 的 `update` 里按 `loopRef.current.continuous` 同步）。`begin()` 读设置时会盖掉刚点过的“连续对话”，所以有 `continuousTouched`。
- 设置页 `VoiceSettings`（`testId="voice-settings"`）：麦克风、内置的离线识别（可以点“加载一下”先试）、手机自带的识别、语音引擎几行状态；**听写方式**下拉（`Select`，四种）；三个开关（读出回答、停顿自动发送、连续对话）；听写模型（留空自动选）；“试一下：说一句话”（按现在选的听写方式走，出错原因直接写在下面）。iOS 和网页里只显示说明。隐私说明分三条路写清楚了声音去了哪里。

**设置项**（都在 `assistantSettingsSchema` 里，跟着备份走）：`voiceSpeak`（默认 true）、`voiceAutoStop`（true）、`voiceContinuous`（false）、`voiceInput`（`auto`）、`asrModel`（空字符串）。

**LocalApi**：`transcribeSpeech(send)`（演示模式直接报“要填 Key”，所以它只在 `model` 那条路上被调）、`voiceSettings()`。录音在原生层，`LocalApi` 不碰音频。

**记账规则跟着语音改了两处（`core/agent/parse.ts`）**：说话常常不带单位，听写认出来的数字又都是汉字，所以加了 `SPOKEN_AMOUNT_RE`——整句明显在记账、并且一句的末尾单独一个汉字数时，也算金额（“记一笔咖啡十五”→ 15；“周三”“三月”“一二三四五”不算，前面有别的数字、后面带别的单位的也不算）。另外只是开了个头的一句（“记一笔”“帮我记一下”，`CUE_ONLY_RE`）不算“漏了金额的一句”。打字时也生效，和数字不带单位（“午饭 35”）的规则对齐。

**打包相关**：

- `android/app/build.gradle`：`splits { abi { … } }` 按架构各打一个包（1.4 起，见第二十二节；引擎的原生库每种架构约 10 MB，模拟器用的 x86 不带）；依赖只有 `com.alphacephei:vosk-android:0.3.75` 一行，JNA 是它带进来的。
- `proguard-rules.pro`：保留 `org.vosk.**` 和 `com.sun.jna.**`（JNA 按名字去找原生函数，类名、方法名不能被改）。
- 核对 APK 时多看三样：`lib/arm64-v8a/libvosk.so` 和 `libjnidispatch.so` 在 64 位的包里（32 位的包在 `lib/armeabi-v7a/` 下）；`assets/models/vosk-model-small-cn-0.22/am/final.mdl` 在包里；`classes.dex` 里有 `org/vosk/Recognizer`、`vosk_model_new`、`warmOffline`、`transcribeOffline`（`OfflineSpeech` 自己会被 R8 改名或并进别的类，别拿它的类名去查）。
- 只想编译 Java、不想打包时，到构建目录的 `project/android` 下运行 `gradlew.bat :app:compileReleaseJavaWithJavac`（本机的辅助脚本见 `AGENTS.local.md`）。同步会把工程里的 `gradle-wrapper.properties` 盖回官方地址，需要镜像的网络要在构建副本里改回去（`npm run apk` 会自动做）。
- 模型来源：`https://alphacephei.com/vosk/models/vosk-model-small-cn-0.22.zip`，43,898,754 字节，SHA-256 `3af8b0e7e0f835ae9d414ce5df580237a3cfb08d586c9fbbb0f7ff29ad5b14ba`（官网不公布校验值，这是下载后自己算的）。地址、长度和校验值都写在 `scripts/fetch-model.mjs` 里，换模型版本时一起改，校验值不放宽。那台服务器很慢（单连接十几 KB/s），脚本分 12 段并行下载；解压时按中央目录逐个文件核对 CRC，整包先核对 SHA-256，先解到 `.part` 目录再换到正式位置。包里多出来的 README 不带进去。

**测试与走查**：

- `test-core.ts` 五步：请求形状（地址、模型、`stream=false`、Key、自定义模型、演示模式）、错误怎么说（404/401/429/模型不存在换名字再试/空结果/网络失败/哪些算“接口不支持听写”）、选路（`resolveVoiceInput` 的全部分支、`voiceUnavailableNote`、`recognizerFailure`、`shapeOfflineTranscript`、离线认出来的话本机规则认不认得）、`speechable`、`VoiceLoop`。
- 假原生桥 `Voice` 的 flags：`mic`、`recording`、`recordingSeq`、`speakingOut`、`tts`、`transcript`、`transcribeRequest`、`spoken`、`recognizer`（默认 false，像国行机）、`offline`（默认 true）、`offlineReady`、`offlineFail`、`recordingOffline`、`heard`（离线引擎“认出来”的几段）、`offlineFallbacks`。`window.__native.finishSpeech(reason, durationMs)` 推“录音停了”（离线录音时带着 `segments`），`recordingPartial(segments)`、`recordingWaiting()`、`systemResult(text)`、`systemError(code)`、`speechDone(status)`、`voiceLevel(level)`。
- 应用内走查最后两步：有 Key 时的一圈（设置里“试一下”→ 助手页一轮，模型调 `add_transaction` → 连续对话 → 没听到就停 → 结束 → 没给麦克风时说明去哪开）；没 Key 时的一圈（把“使用方式”选成只用本机规则 → 设置里的状态行和“加载一下” → 点话筒走离线引擎，边说边出字，本机规则记成待确认 → 引擎加载不了时说出原因 → 有系统识别时自动用它 → 模型接口 404 时同一段录音改用离线引擎）。
- 走查里找卡片标题要带 `{ exact: true }`，原因见第五节（0.8.1 时“计划草案”偶发匹配到两个元素就是它）。

## 十七、还没验证过的

- 真机上的提醒恢复、深色启动资源（`values-night`）和系统栏图标颜色需要在设备上核对。假桥只验证页面侧调用。
- 真实模型的实际输出质量（开发时没有可用的 Key，只用 mock 测过协议和兜底逻辑）。
- 0.5.0 依赖真实模型的部分：模型自己调 `remember` 的准确率、压摘要时会不会丢掉旧摘要里的事实、每天的建议在模型编排下是否比规则版更好——都只用 mock 测过协议和兜底。
- 规则认记忆的边界（“记住我不吃香菜”“我每周三晚上要去健身房”这类明确的说法认得准；更绕的说法宁可记不下），以及每天的建议在真实记录下排得合不合理：只在一套构造的数据和示例数据上验证过。
- 各厂商的省电策略和后台本地通知权限因机型和系统版本而异（见第十节）。
- 苹果版：Xcode 工程能生成、网页能同步、图标/plist 配好了，但**没有 Mac，完全没有编译和运行过**。第一次在 Mac 上打开时要检查：Swift Package 依赖能否解析、Signing 是否报错、通知权限弹窗、相册选图、分享导出、安全区（刘海/底部手势条）、深色主题下的状态栏。
- 真实模型识别手表或账单截图的效果只用 mock 测过，包括能否识别有效记录、是否会带出敏感号码。
- 0.8.3 在用户手机上还提不提示病毒，需要在该安全软件上复测。
- 0.8.0 的语音对话整条原生链路：录音的实际音量（不同手机的麦克风、降噪和自动增益差别很大）、1.5 秒停顿阈值的松紧、听写接口在真实网络下的延迟和报错、系统 TTS 各厂商引擎读中文的效果、“打断”时引擎是否都会回调 `onStop`。没有设备，只验证了 Java 能编译、页面这一侧调用顺序和参数（假桥走查），真机行为未验证。
- **0.8.1 内置的离线识别完全没有在真机上跑过**（没有安卓设备）：Vosk 的原生库在国行红米这类手机上加载不加载得起来、第一次解模型要多久、加载和识别各占多少内存和电、中文小模型到底认得多准（词之间带空格、没有标点、数字是汉字）、说多长会断成几段、1.5 秒的停顿和引擎自己断段的配合。只验证了：依赖能解析、Java 能编译、假桥走查里页面这一侧的时序和文字整理。第一次装到手机上时按这个顺序看：设置 → 语音对话 里“内置的离线识别”那一行点“加载一下”看能不能加载；点话筒说一句短的（“记一笔午饭二十块”），看状态栏上有没有出字、说完会不会发出去、本机规则有没有认成待确认的一笔；说不出字时把设置里“试一下”下面写的原因反馈回来。
- 手机自带的语音识别那条路同样没在真机上跑过；国行红米上多半根本没有这个服务，设置里会照实写“没有”。

## 十八、移除跨应用通知监听、悬浮窗和截屏（0.8.3）

- 0.8.2 的默认 APK 已排除通知监听服务，源码里曾有可选变体。0.8.3 删除监听服务、桥接、变体及开关、授权脚本和设置入口。
- 同时删掉屏幕助手的悬浮球和 MediaProjection 录屏链路，包括权限、前台服务、原生桥和页面。应用只处理用户主动粘贴的通知、主动选择的截图；旧待确认记录沿用原来的本地数据结构。
- Android 只构建 Release 产物 `app/build/outputs/apk/release/app-release.apk`。构建脚本把签过名的包复制到 `release/shiguang-X.Y.Z.apk`。同步 `android/app/src` 到构建副本时保留 `/MIR`，避免删除过的清单或 Java 源码滞留。
- 检查 APK 的清单、DEX、网页脚本和签名，能确认删除是否进入产物。安全软件的具体触发规则和真机结果仍需厂商或设备验证。在线查毒和提交厂商误报涉及上传 APK，未经用户授权不可代为提交。

### 1.4.1 清理旧收件箱来源

- 收件箱只记录用户粘贴、主动分享、示例或历史记录。旧字段仅在读取时用于识别固定示例和分享标签，应用名不进入新记录、模型提示词或重新导出的备份。旧待确认事项继续可用。只有用户确认全部清空才在单个事务中清空全部表。
- 两种架构的 APK 均由 `scripts/check-apk-code.mjs` 读取成品内的 DEX 和网页脚本，结合合并清单及组件检查，防止已删除的服务或桥接代码混入。检查范围仅限已知标记，不能据此判断具体报毒原因。

### 1.4.1 之后：报毒仍在，对照包定位（2026-12-14）

- 用户反馈当前安装包仍报病毒（检测名 `a.gray.BulimiaTGen.f`），并认为是通知监听引起的。核查结论：**监听通知的代码在 0.8.3 已删净，现在的包里没有**。证据：合并清单无相关权限和服务（8 个权限全是必要的）；DEX 里应用自己的类只有 5 个（MainActivity、SystemInfoPlugin、VoicePlugin、LocalModelPlugin、ShareInPlugin）；39 个敏感词全量扫描（清单、DEX、网页脚本），唯一命中的 `enabled_notification_listeners` 在 AndroidX 的 NotificationManagerCompat 内部（官方库代码，任何用它的应用都有，删不掉）。其余命中都是正常用途（AudioRecord 在自己的 VoicePlugin、BOOT_COMPLETED 在清单的提醒恢复 receiver 等）。
- 检测名出自腾讯引擎（国产手机自带手机管家多用它），属“风险应用”提示。Cromite、ReVanced、Unciv、AdAway 等正规开源应用都被同一名字报过，同包在 VirusTotal 其它引擎不报。按厂商机制，**包名+证书+权限组合会进观察名单，进了名单改代码不一定消得掉**，要靠申诉（`m.qq.com/complaint`，要开发者本人提交）或换包名/证书。材料清单和代价写进了 `docs/faq.md`（“手机仍然提示时”和“换了证书或包名”两节）。
- **对照包**（在 `release/`，名字带 test，用 1.4.1 的代码，仅用于定位）：`test-换包名` 是 `app.shiguang.assistant.test` + 原证书；`test-换证书` 是原包名 + 临时测试证书（60 天有效期，信息规范 CN=Shiguang Assistant…；不能发布用）。装法写在汇报里：C1 与现有应用并存；C2 同包名不同证书，要先卸载现有的才能装。
- **对照包的构建流程**（在一个一次性的隔离目录里做，做完即删，含密钥副本；位置记在 `AGENTS.local.md`）：robocopy 复制项目（**要带上 `node_modules/@capacitor/{android,app,filesystem,local-notifications,share}` 五个目录**——`capacitor.settings.gradle` 引用它们，漏了会在配置阶段报 "Configuring project ':capacitor-app' without an existing directory"）；改 `applicationId`、`strings.xml`、`assets/capacitor.config.json` 三处包名；`gradle-wrapper.properties` 的发行包地址要换成国内镜像（项目里写的是官方地址，这台机器连不上）；seed 共享 `gradle/wrapper` + `caches/modules-2`；`GRADLE_USER_HOME` 指向隔离目录；测试证书用 keytool 生成、密码随机写进隔离目录的文件，不进对话不进仓库。打完核对 badging 的包名和 apksigner 的指纹，复制到 `release/` 后删整个隔离目录（先 `gradlew --stop`，守护进程占着的文件 `rm -rf` 会报 busy，稍等片刻重删）。
- **对照结果（2026-12-18，用户装机验证）**：两个对照包**都不再报毒**——`test-换包名`（新包名 + 旧证书）和 `test-换证书`（原包名 + 新证书）都干净。结论：这套引擎认的是**包名 + 证书的组合身份**，不是代码；改代码消不掉，换掉身份的任一边就换了新身份。按事先定的路线走了 C2：**1.5.0 起换证书发布，包名不动**（网站、分享到拾光、文档都不用改）。新证书 `shiguang-release-2.jks`（有效期 30 年，信息规范 CN=Shiguang Assistant…，修掉了旧证书 L=City/ST=State 占位词这个特征），`keystore.properties` 指向它，旧密钥留着只签旧版本。1.4.1 及更早的安装没有覆盖升级到 1.5.0 的路，要先卸载（先导出备份）。用户已确认新的 1.5.0 包（新证书）在原来报毒的手机上是否干净——这是要在装机时最后核对的一步。申诉的路线（`m.qq.com/complaint`，开发者本人提交）仍然可走，作为备选。

## 十九、仓库、文档和 README 的截图（0.8.4 之后）

项目从这时起是一个 git 仓库，放在 GitHub 上（`github.com/waiwai304/shiguang`，分支 `main`）。公开的文档里不能带个人的信息。和仓库有关的约定：

- **不进仓库的东西**（都在 `.gitignore` 里，别加回来）：`android/keystore/`（签名密钥和密码）、`android/app/src/main/assets/models/`（离线模型，`npm run model` 下载）、`build-local.json`（这台机器的工具链位置，`build-apk.mjs` 读它）、`AGENTS.local.md`（这台机器的环境），以及 `node_modules/`、`dist/`、`release/`、`demo-shots/` 这些生成物。
- **提交身份**：git 的全局配置里是个人邮箱。这个仓库在 `.git/config` 里单独设了 `user.name`（GitHub 账号名）和 `user.email`（GitHub 的 noreply 地址），提交记录里不带个人邮箱。别在这个仓库里用全局身份提交；`--amend` 的时候带上 `--reset-author`，免得又用回全局的身份。
- **推送前先查一遍**：`git status` 看有没有多出来的文件；`git ls-files | grep -i keystore` 必须为空；再对待提交的内容搜一遍 key、密码、个人路径和邮箱（`git grep -nIiE` 配 `sk-[A-Za-z0-9]{12,}`、`password`、`secret`、`token`、`api[_-]?key`、`Users`、`@` 这些），命中了逐个看是不是误报（`vosk-model` 会被 `sk-` 匹配到，`AppIcon-512@2x.png` 会被邮箱的规则匹配到）。文档里也不要出现某台机器的盘符路径、用户的手机型号、以前对话里贴过的东西。
- **模型下载**（`scripts/fetch-model.mjs`，`npm run model`）：地址、长度、SHA-256 写在脚本里。那台服务器单连接只有十几 KB/s，所以分 12 段并行下载，每段最多试 4 次，停住 60 秒才算这一段超时；整包核对 SHA-256 之后才解压，逐个文件核对 CRC，先解到 `.part` 目录再换到正式位置。包里多出来一个 README，脚本跳过它，解出来正好 13 个文件，和以前手工放进去的那份逐字节相同。实测一次约 6 分钟。
- **文档的分工**：`README.md` 只做门面（简介、截图、功能一览、它是怎么工作的、最近更新、安装入口、隐私的一句话、文档索引）；`docs/guide.md` 是使用指南，`docs/privacy.md` 讲数据与隐私，`docs/faq.md` 是常见问题，`docs/build.md` 讲构建与发布（脚本、工具链、签名、项目结构）。功能怎么用的细节写在 guide 里，别再往 README 堆。「最近更新」写着当前版本和上一个公开版本之间的变化，每项一句话，发版时跟着改（1.4.1 之后加的）；设置首页分「我的偏好 / AI 与对话 / 数据管理」三类，README 里写了两处：功能一览的「设置分类」和安装一节的路径提示。
- **README 的截图**（`scripts/readme-shots.mjs`，`npm run shots`）：先 `npm run build`；预览服务没开时脚本自己起一个，截完关掉。时间定在 2026-12-12 09:41（`page.clock.setFixedTime`），示例数据照着“今天”生成，所以每次截出来一样。截图里只能是示例数据。几个踩过的点：
  - 提示条 3.2 秒才消失。截图前用 `quiet()` 等 `.z-[90]` 那个容器没了再截。找“已保存”要限定在提示条的容器里，否则会匹配到助手页里藏着的“已保存：”，等不到它出现。
  - 示例数据里没有“给妈妈买生日礼物”这件待办。要先在助手里说“记一个待办：给妈妈买生日礼物”并确认，后面才点得开便利贴。
  - 语音那张要在建页面**之前**给 context 装假桥（`addInitScript(installFakeBridge)`），再把 `__native.flags` 设成没有系统识别、离线引擎已加载，点话筒，推 `recordingPartial`。
  - 1.3 加了两张。`life-log.png` 是在助手里说一句“昨晚睡了七个半小时，今天跑步三十分钟，走了八千步，打卡睡前阅读”之后那张待确认的卡片：拍完不确认，后面的截图就不受它影响；对话不会自己滚到这张卡片，要用 `shootCard` 把它滚上来。`habits.png` 要先在“习惯打卡”里建两个习惯、昨天和今天各打一次卡，才拍得出连续天数；建过习惯之后“今天”页会多出一排打卡按钮，所以 `dark.png` 排在它后面截。
  - 门面图 `hero.jpg` 是一段 HTML（左边的图标和三行字，右边三台“手机”）用 Chrome 截出来的；`how-it-works.svg` 是手画的，脚本不动它。**标题“拾光”的字体候选顺序不要改**：`'Songti SC','STSong'` 要在思源宋体前面。这台机器装着一份只有 Heavy 字重的思源宋体子集，顺序反了标题会变成很粗的一版（2026-12-16 核对过：按现在这个顺序重画，和仓库里那张逐字节一致；顺序换掉就粗一档）。最后一行红字是隐私的那句话（现在“没有账号，数据默认只留在你的手机里”），改文案时只动这一行，别动版面。
  - `how-it-works.svg` 里的文字是手动排的：改完用浏览器量一下每行文字的右沿，别超出所在卡片的边框（`你的记录` 卡片只有 248 宽，原来的“账目、身体数据、习惯打卡、每日总结”一行放不下、右沿越过了边框，1.4.1 之后拆成了两行）。卡片里说“记录默认只存在本机”，右下角那个框是云端模型接口：“自己填的接口，或拾光套餐”。
  - 出错时在系统临时目录里留一张 `readme-shots-fail.png` 和页面文字。
  - 1.5.0 之前界面改版（见第二十七节）之后，这几张截图会放进推广图的手机框里，框很小，**上沿压着半行字、导航栏后面压着半行，看上去都像坏了**。所以对话那几张（`assistant`、`life-log`）用 `hideCutRows` 把被上沿切到的行藏掉（那里留成空白）；`today`、`ledger`、`assistant` 用 `clearBehindNav` 把底部导航那一段里的“行”藏掉（导航是浮在内容上的）；`ledger` 先用 `alignAboveNav` 让一个完整的行停在导航栏上面。对话短的时候页面滚不动，所以是藏，不是滚。门面图和推广图的手机框还会把导航栏下面那一条（12 像素）裁掉。
- **按“全新克隆”验证过再说“能构建”**：在另一个目录 `git clone` 一份，照 README 的步骤走一遍（`npm ci` → `npm run check` → `npm run build` → `npm run model` → `npm run apk`），再把打出来的包和原来的对比 `classes.dex` 和网页脚本的校验值。验证用的那份克隆放在本机的临时目录里（位置见 `AGENTS.local.md`），用完删掉。0.8.4 整理完之后这样验证过一次：克隆里 `npm ci` → `check`（566 项）→ `build` → `model`（13 个文件）→ `apk` 全部通过，打出来的包和原来的 `release/shiguang-0.8.4.apk` 解开后逐个相同。**在 Windows 上解 APK 会丢文件**：资源名被压缩后，`res/` 里有 12 对文件名只差大小写，`unzip` 会拿一个覆盖另一个，475 个条目只剩 463 个（之前记的“463 个逐个相同”和那次扫描，就是这么漏了 12 个）。解包、对比、扫描都要用碰到大小写冲突就另存名字的方式，并核对“解出的文件数 = 中央目录里的条目数”（1.0 发版时按 475 个重查过，0.8.4 和 1.0 都是干净的）。注意那次能签出名，是因为共享的构建副本里留着 `android/keystore/`；在全新的构建目录里打（比如发版时的隔离目录），克隆里没有密钥就会停在 `validateSigningRelease`，提示 `Keystore file not set for signing config release`，要先把另行备份的 `android/keystore/` 复制进克隆（1.0 发版时踩到）。换一台机器要先自己生成密钥。

## 二十、1.1 到 1.3：本机模型、全屏语音对话、生活记录和习惯打卡

1.1 和 1.2 没有单独发布，1.3 的 Release 一起说明了它们。各项怎么用写在 `docs/guide.md`（“三种模式”“安装本机模型”“记录睡眠、运动和生活习惯”“语音对话”）。

- **三种方式**：本机规则（默认，不联网）、本机模型（64 位 ARM 的安卓，文字对话在手机上生成）、云端接口（使用方式选“自动”并且保存了 Key 才启用）。前两种不会自己切到云端。设置里 `ai.provider` 的值是 `"auto" | "demo" | "device"`。
- **本机模型**：`core/ai/device.ts`、`android/app/src/main/java/app/shiguang/assistant/LocalModelPlugin.java` 和 `LocalModelArtifact.java`、`web/src/local-model-native.ts`、`web/src/components/DeviceModelSettings.tsx`。引擎是 `com.google.ai.edge.litertlm:litertlm-android:0.19.1`，由 Gradle 下载，所以安装包从 65 MB 左右变成 88 MB 左右。Qwen3 0.6B 的权重（约 344 MB）既不在仓库里也不在安装包里：用户在手机上点“下载模型”，或者从文件导入；应用校验文件大小和 SHA-256，对不上就不启用。`npm run model` 下载的仍然只是 Vosk 的语音识别模型。
- **语音对话**改成了全屏页（`web/src/components/VoiceConversation.tsx`）：「说完了」发送这一句，「继续说话」接着说，「结束对话」退出；气泡随音量起伏。本机模型模式下只用内置的离线听写，回答只显示文字。
- **生活记录**（`core/agent/life-log.ts`）：一句话里按分句和日期认出睡眠、运动时长、步数、饮水、体重和打卡，先列成待确认的卡片，说「确认」或者点按钮才保存（`core/agent/index.ts` 批量写入；有一条坏了，整批回滚）。说出入睡和起床两个钟点时算的是间隔，判断不了夜里醒着的时间。同一天的睡眠、步数、体重取最后一次，运动时长按次相加，饮水按单次的量记。规则认不全所有说法，所以卡片上要让人核对日期和数字。
- **习惯打卡**（`core/habit-log.ts`、`shared/habits.ts`、`web/src/components/HabitTracker.tsx`）：习惯和打卡日期存在本机的 kv 表里。同名习惯同一天只算一次；连续天数算到今天，今天还没打卡就先算到昨天；打卡不会完成同名的待办。「今天」页显示前六个习惯的快捷按钮。问「我的打卡情况」能看每项的进度。
- **备份**：习惯是独立的分组 `habits`，可以单独导出和恢复；合并时按名称和日期去重。导入不含这个分组的旧备份时，本机的打卡不会被清空。读习惯备份要用 1.3 或更新的版本。
- **每天的建议和对话前的读取**都带上了习惯：已经打过卡的习惯不再建议，运动达标的那天不再补运动目标；发给模型的摘要里有习惯名称和打卡进度，并写明“没打卡不等于没做”。
- **验证**（2026-12-13，发 1.3 之前在这台机器上重跑）：`check` 645 项、`walkthrough` 150 项、`walkthrough:native` 140 项，全部通过。和以前一样没有真机：安装、离线识别的准确率、本机模型的速度和内存占用，都没有在手机上试过。

## 二十一、1.4 日记和设置导航

- 日记目录存在 kv 的 diaryIndex 中，正文按 diaryText:<id> 单独存放，读写由 core/diary.ts 和 LocalApi 管理。写入、删除和恢复使用同一事务，不改 IndexedDB 版本。日记是独立备份分类 diary，旧文件缺少分类时不能清空本机记录。
- 日记问答由 LocalApi.agent 的可选第三个参数触发。在普通助手、待确认操作和摘要之前分流到 core/ai/diary.ts。不要把日记接入 buildInsight、历史、记忆、工具或任何自动任务。日期和分组取交集，按 id、版本和模型复核，越界或记录变化时拒绝整批。授权和临时消息仅保存在助手页，不自动续用。
- 设置首页按类别展示入口，模块按需挂载。网页走查和模拟原生走查使用 settings(模块标题) 进入详情，点底部「设置」回到首页。安卓返回键按弹层、模块、首页的顺序返回。

## 二十二、安装包按架构拆分、图标换成「日出」（1.4）

- **两个安装包**：`android/app/build.gradle` 里用 `splits { abi { enable true; reset(); include 'arm64-v8a', 'armeabi-v7a'; universalApk false } }` 替换了原来的 `ndk.abiFilters`，`assembleRelease` 的产物是 `app-arm64-v8a-release.apk` 和 `app-armeabi-v7a-release.apk`。`scripts/build-apk.mjs` 逐个核对清单、`native-code`（只能是自己这一种架构）和 v1、v2、v3 签名，再复制成 `release/shiguang-X.Y.Z.apk`（64 位，主包）和 `release/shiguang-X.Y.Z-32bit.apk`（32 位）。图标见第九节。
- **大小**（1.4.0）：64 位 78,833,633 字节（75.2 MiB），32 位 55,018,923 字节（52.5 MiB）；拆分前两种架构装在一起是 88,514,664 字节（84.4 MiB）。64 位包的构成：离线识别模型 41.85 MiB（`Gr.fst` 15.76、`final.mdl` 13.90、`final.ie` 9.08、`HCLr.fst` 2.93）、`liblitertlm_jni.so` 21.64 MiB（只有 arm64-v8a）、`libvosk.so` 9.58 MiB、代码 1.06、安卓资源 0.42、网页 0.28、其余 0.26。各部分的说明写在 `docs/build.md` 的“安装包为什么有这么大”。
- **查过、动不了的**：原生库已经 strip 干净（没有符号表和调试段）；语音模型换压缩参数不会更小（zlib 等级 9 反而大 0.33 MiB）；`.so` 在包里不压缩、按 16 KB 对齐存放（压缩能再省约 18 MiB，但装到手机上更大，还关系到 16 KB 页面的兼容），都保持原样。
- **还能减，但要动核心，没做**：语音模型改成按需下载能减 41.9 MiB，去掉本机模型引擎能减 21.6 MiB。它们正是“不依靠外部”的部分，要减得由用户来定。
- **32 位手机装 64 位的包会提示“解析软件包时出现问题”**。这是拆分带来的新情况，写进了 `docs/faq.md` 和 README 的安装一节。
- **验证**（2026-12-13）：`check` 685 项、`walkthrough` 173 项、`walkthrough:native` 143 项，全部通过。在另一个构建目录里跑的 `npm run apk`（设环境变量 `SHIGUANG_BUILD`，事先把共享 Gradle 目录的 `wrapper` 和 `caches/modules-2` 复制过去，不用重新下载）。两个包的版本、权限、`native-code`、v1/v2/v3 签名和证书指纹都对；用不丢文件的方式解包，478 / 477 个条目全部解出（12 对大小写冲突的另存了名字）；除原生库和签名文件外，两个包的 472 个文件逐个相同；包里的 10 个网页脚本和 `dist/assets` 逐个相同；`version-control-info.textproto` 是 `NO_SUPPORTED_VCS_FOUND`；个人信息扫描（本机用户名、计算机名、盘符路径、邮箱、各种 Key 的格式、签名密码）0 命中。和以前一样没有真机，两个包都没有在手机上装过。

## 二十三、回忆、周报月报、分享到拾光、目标拆步骤（1.4.1）

四项叠在 1.4 的日记和 1.4.1 的收件箱清理之上，1.4.1 打包时代码已经在了。各项怎么用写在 `docs/guide.md`（“回忆”“周报和月报”“分享到拾光”“目标”）。

- **回忆**（`core/search.ts`、`web/src/components/Recall.tsx`）：`searchRecords` 在日程、待办、账目、每日总结里按关键词找（空格分开的几个词都要出现；每类最多 20 条，总共 60 条），日记那个选项默认关着。**日记的界线不破**：时间线只读日记目录（标题、分组、字数），不读正文；只有用户自己打开“也搜日记”才搜正文，离开这一页开关就关上。给助手用的 `searchLoose`（整段找不到时拿开头、结尾各两个字再试）永远不碰日记，`search_records` 工具的说明和提示词第 16 条都写明了。
- **周报月报**（`core/report.ts`、`web/src/pages/ReportPage.tsx`）：周从周一起算，到今天为止。上一期一件事都没排时 `previousPercent` 是 `null`，不是 0。`notes` 是规则写的固定句式，数字都从报告自己的字段来，没有的数据不出句。`get_report` 工具把同一份数据交给模型措辞。本机规则里 `isReportQuery` 排在“看某一天的总结”前面；“整理周报”“周报怎么写”不算。
- **分享到拾光**（只有安卓）：`AndroidManifest.xml` 的 `MainActivity` 加了 `ACTION_SEND` + `text/plain` 的 intent-filter；`ShareInPlugin.java` 的 `take()` 交出启动意图里的文字（只交得出一次，交过就把意图换成空的），`handleOnNewIntent` 推 `sharedText`；页面这边 `web/src/native.ts` 的 `onSharedText` 先挂监听再 `take`，`App.tsx` 收到后弹 `ShareSheet`。卡片上三选一：挑出事项和时间（走 `ingestNotification`，`origin: "share"`）、存成日记、关掉。**没认出事项的立刻 `dropInbox`**：不然文字会以“已忽略”留在收件箱里，和卡片上写的“关掉就丢掉”对不上（已经加进日程的那条不许丢，日程的来路靠它）。接了云端时卡片上写明挑事项会把文字发给模型。假桥里有 `ShareIn` 的桩、`flags.sharedText`（冷启动）和 `__native.shareText()`（应用开着时）。iOS 和网页版没有这个入口。
- **目标拆步骤**（`core/goal.ts`）：目标不另存，就是助手记忆里 `kind: "goal"` 的一条；步骤是普通的日程，备注第一行是 `目标：<目标>`（`goalNote` / `goalOfNote`）。`goalProgress` 是“记忆里的目标”加上“备注里出现、记忆里没有的目标”，所以关掉或删掉记忆，进展照样算。`parseGoal` / `parseDeadline` 从一句话里取出目标（去掉“我想”“帮我拆成几步”“三个月内”这些）和期限（N 天/周/月/年内、月底、年底、今年明年、M 月 D 日前；没说按四周）；取不出目标就返回 null，请用户再说一遍，不猜。`coerceGoalSteps` 核对模型给的步骤：没有日期或日期不存在的丢掉，早于今天、晚于期限的挪到边界上，合并重复，按日期排，不足两步算失败。三条路：云端用 `plan_goal` 工具；本机模型走 `deviceGoalSteps`（只要“第几天做”，小模型算不来日历；提示词里只有目标、今天和期限的天数）；只用本机规则时拆不了，照实说并把目标记下来，不编几步。步骤一律先进待确认。
- **“拆”要认得窄**：光一个“拆”字可能是“拆装玩具 50 块”（那是一笔账）。`isGoalPlanQuery` 只认“拆成/拆一下/帮我拆/拆五步”“分成 N 步/阶段”“分阶段”“里程碑”；句首是“先别拆”的不算。
- **本机规则的路由顺序**（`runDemoAgent`）：追问 → 问记忆/历史 → 记账（是拆目标时不抢，回复里说明这句里的账没记）→ 目标（先问进展，再拆步骤）→ 查账 → 问安排 → 问身体 → 周报月报 → 看总结 → 找记录 → 本机模型分支 → 建议/规律 → 排计划。
- **对话里记下了东西要通知界面**：`api.agent` 在 `runAgent` 前后各取一次 `memoriesStamp`，变了才 `dataChanged()`。不加这一步，刚记下的目标要等查询过期（10 秒）才出现在周报里，走查里就是这么露出来的。
- **日期会把测试盖住**：月报“上一期为空时是 `null`”这个错，上周的事件落在别的月份时走的是另一条分支，到周一才被测试逮到。和“本期 / 上一期”有关的断言，要自己另起一份数据把两种日期情况都造出来，别只靠今天恰好是星期几。
- **窄栏里的字要 `whitespace-nowrap`**：回忆结果左边 44px 的日期栏里“12月 周一”折成两行，“一”看着像一道横线。改成 58px 并禁止折行。
- **走查**：网页走查加了三步（搜“风筝”：日记开关、按类别筛选、点开日记、时间线、窄屏不溢出、助手找记录不碰日记；周报按周、按月来回翻；规则模式下拆目标）。应用内走查加了分享的两步（应用开着时 `shareText`、返回键关卡片；另开一个浏览器环境，先装假桥再往 `flags.sharedText` 塞文字，模拟冷启动）。README 多了 `report.png`、`recall.png`（`readme-shots.mjs` 里搜的是“英语”）。
- **验证**（2026-12-14）：`check` 805 项、`walkthrough` 208 项、`walkthrough:native` 165 项，全部通过。`release/` 里 1.4.1 的两个包是 2026-12-13 21:01 打的，核对过：`ShareInPlugin` 在 DEX 里、`ShareInPlugin` 这个插件名登记给了 Capacitor、清单里 `MainActivity` 有 `SEND` / `DEFAULT` / `text/plain`、权限还是原来 8 个、`native-code` 各只有自己那一种、v1/v2/v3 有效、和 1.4.0 是同一张证书、478 / 477 个条目都能解出。**这两个包不含 2026-12-14 的两处改动**（月报上一期为空时的完成率、回忆日期栏的宽度），要发布得重新打包。
- **还没验证过的**：分享入口和 `ShareInPlugin` 在真机上的行为（冷启动、应用在后台时 `onNewIntent`、各家系统的分享面板会不会列出拾光），只验证到 Java 能编译、清单和 DEX 里都在、页面这一侧的时序（假桥）。本机模型拆目标的质量完全没试过（0.6B 的小模型很可能拆不好），只用固定的假回复测了核对和兜底；云端 `plan_goal` 也只用 mock 测过协议。

## 二十四、推广页和推广图（promo/）

`promo/` 是拾光的介绍页“一天的光”：跟着往下滚，底色从清晨走到夜里，右边轨道上的太阳一路升到落。纯 HTML / CSS / JavaScript，没有构建步骤，双击 `promo/index.html` 就能看；`file://` 上字体也走内嵌的那份，不联网。部署是把整个文件夹传上静态托管，只有 `og:image` 要改成完整网址。给改它的人看的说明在 `promo/README.md`。

- **谁生成什么**：`scripts/promo-shots.mjs`（`npm run promo:shots`）把应用界面转成 `promo/images/app/` 的 780 / 390 两种 WebP；`scripts/promo-posters.mjs`（`npm run promo:posters`）出 `promo/images/posters/` 的 11 张推广图和分享封面 `og-1200x630.jpg`；`promo/tools/build-font.mjs` 裁字体。顺序：`build` → `shots` → `promo:shots` → `promo:posters`。
- **没有绘图模型**：推广图不是生成的插画，是设计好的版面用本机 Chrome 渲染、里面放应用的真实截图。对外别写成“AI 生成”。
- **字体**：完整的 `SourceHanSerifCN-Heavy.otf`（上游 `release/SubsetOTF/CN/`，OFL）裁成子集，改名叫 “Shiguang Serif SC”（OFL 的保留字体名要求）。页面那份以 data 地址嵌在 `assets/fonts/face.css`（`file://` 下页面不能加载本地字体文件），推广图那份由 `promo-posters.mjs` 自己嵌。`subset-font` 用 `npm install --no-save` 装，不进依赖。
  - **别用网上裁剪过的“思源宋体”**：本机装的那份连 `，。、` 都没有，页面上的标点会凭空消失。要从上游下完整 OTF，`build-font.mjs` 会用 cmap 逐字核对，缺字直接报错。
  - 页面子集是**用浏览器算出来的**（遍历文本节点，看计算后的字体是不是标题字体，再加上每步的 `data-time`），不是手抄的字符表；推广图子集是脚本里所有非 ASCII 字符加数字字母。
- **昼夜**：底色、太阳、星星都按滚动位置算（`main.js` 的 `paintSky`）；夜里的两段字色和底色由根上的 `is-night` 一起换，顶栏字色在过半时硬切（慢慢换会有一段灰底灰字）。`is-night` 进 0.5、出 0.15 两道门槛，防止在两段交界处来回闪。
- **顶栏入口不能断档**：链接在 ≤1120 收起，菜单按钮也从 ≤1120 开始出现。曾经按钮到 ≤860 才出现，861–1120 之间（比如 1024 的窗口）既没链接也没按钮，太阳轨道那时也藏着，等于没有去各段的入口。改这两档的宽度时两边要接上；861 以上的菜单面板收成右上角 300px 的一块，不铺满一行。
- **没有脚本时的约定**：靠脚本才成立的“先藏起来再入场”都写成 `.js …`（页面头部先给 `<html>` 加 `js`）；反过来，平时由脚本维持的状态要用 `html:not(.js) …` 兜住：顶栏底色（不然滚下去字压在图上）、步骤亮度、下载段升起的日头、菜单按钮（点了没反应不如不显示）。夜里的浅色字只在 `html.is-night` 下生效，没有脚本就一直是白天的深色字。
- **截图的取景**：`--l/--t/--r/--b` 是 780×1688 截图里的百分比，写作 `style="--l:5.51;--t:20.85;--r:94.36;--b:66.2"` 这样。当前几处：建议卡 5.51/40.76/94.36/75.65，计划卡 5.51/17.54/94.36/72.45，计划卡上半 5.51/17.54/94.36/47.6，拆目标 5.51/20.85/94.36/66.2，日记正文 5.51/50.24/94.36/76。截图内容换了两边都要重量；推广图里同样的取景写在 `promo-posters.mjs` 的 `CARDS`。**1.5.0 之前的界面改版之后这几组数没有重量**（建议卡和计划卡现在是便签，位置和高度都变了）：2026-12-18 用看图的审阅把 11 张推广图过了三轮，只按审阅的意见修了手机框里的截图取景，没有改这几个百分比；再动这几张截图时要重新量。
- **卡片里文字不压图**：桌面上右侧有图的卡片按 `padding-right` 留位置（语音 262、分享 242、记忆/便利贴 242，目标卡文字限 56%），不是按百分比乱挤；≤1320 时记忆、目标、便利贴改成“文字在上，底部留 300px 给图”；≤900 全部这样；≤560 图再矮一点。图贴着底边往上长、有高度上限，不然会顶进文字。DOM 顺序就是网格顺序（目标卡排在语音后面，是为了不带出右边的空）。
- **布局不跳**：`.step__shot` 必须带 `aspect-ratio: 390 / 844`。没有它，图一张张加载时“过一天”那段一段段被顶开（手机上整页从 16735 长到 18289），截图脚本停的位置全飘。
- **截图脚本里的 `cleanTop`**：`scrollIntoView({block:"center"})` 之后把上沿挪到两行字中间（最多 240 像素，先求 8 像素空白，退到 5、3）；往回挪之前要算“还能挪多少”，输入框是浮在页面上的，挪多了卡片会滑到“参考日记”那条底下。找滚动容器要挨个试 `scrollTop` 能不能变，光看样式不为准。「目标拆步骤」那张（`goal`）不一样：1.5.0 之前对话改成了气泡，居中时上面那段话比留白长，上沿会把它拦腰截断，所以这张改成让待确认的卡片顶到最上沿，再跑 `cleanTop`。
- **验收怎么做的**（脚本是临时的，不进仓库）：360–1920 之间十几个宽度页面高度稳定、没有横向溢出；每张卡片的文字和图不重叠（126 组）；每个宽度下看得见的图都加载了（`display:none` 的不用管）；减少动态效果时 0 个隐藏元素、0 个动画；禁用脚本时整页可读、夜里两段不出现浅字压浅底；跳到夜里两段时字色和底色一起换（对比度最低 13.5）；控制台无报错。推广图另用视觉验收过了三轮，11 张全过。
- **打包**：`promo/`（约 4 MB）在工程根下，`npm run apk` 的镜像会把它一起复制，但不会打进 APK（包里的网页只有 `dist/`）。嫌复制慢可以在 `build-apk.mjs` 的 `/XD` 里加一个 `promo`。

## 二十五、拾光套餐：卡密 + 设备绑定（不用自己填 Key）

“设置 → AI 接入 → 拾光套餐”：9.9 元从激活起用 30 天，买一张卡密在这台手机上激活，之后所有走云端的地方都改用套餐的模型接口，用户不填 Key、不注册账号。换手机要另外开通。默认地址指向发行方自己的服务（`https://api.ianit.top`）：购买页 `plan.html`、开通接口 `/api/plan/{activate,validate}.php`、模型转发 `/api/llm/chat/completions.php`。**公共入口都是 `.php` 文件**（原因见下面）。卡密寄放在发卡平台上卖（现在选的是爱发电，见下面的「发卡平台」），本站不接支付。

- **文件**：`shared/plan.ts`（类型、套餐目录、默认地址、`planBuyLink`、`yuan`、协议和签名头的说明）、`core/plan.ts`（激活、换新凭证、暂停、移除、`withPlan`、`ensurePlan`、`planHeaderProvider`、用量和时钟校正）、`core/plan/signer.ts`（签名抽象：默认用 WebCrypto，安卓应用换成系统密钥库）、`core/ai/client.ts` 的 `postJson`、`chatCompletionsUrl`、`setChatHeaderProvider`、`setChatHooks`（签名头、每日用量、429 limit 的处理）、`web/src/pages/SettingsPage.tsx` 的 `PlanSettings`、`web/src/native.ts` 的 `openExternal` 和 `PlanKey` 插件包装、`android/.../PlanKeyPlugin.java`。测试在 `scripts/test-core.ts` 的套餐四步（`planServer()` 冒充服务端，真的验签）。
- **默认地址与覆盖**：默认值写在 `shared/plan.ts` 的 `PLAN_SERVICE`。要换环境，在项目根目录建 `.env.local`（`.env.*` 已 gitignore）填 `VITE_PLAN_API_BASE` / `VITE_PLAN_BUY_URL` / `VITE_PLAN_MODEL_BASE`（云端备份是 `VITE_CLOUD_API_BASE`），`web/src/main.tsx` 只在有值时覆盖。`vite.config.ts` 里设了 `envDir: here(".")`——root 是 `web/`，不设的话根目录的 `.env.local` 读不到（踩过）。**验完删掉 `.env.local` 再重新构建**，并在构建出来的脚本里搜一下，确认没有本机地址。
- **只有激活过的那台手机能用**（2026-12-16 加）。`POST {apiBase}/activate.php` 收 `{code, deviceId, publicKey}`；之后 `validate.php` 和模型接口的每个请求除了 `Authorization: Bearer`，还要带 `X-Plan-Device`、`X-Plan-Timestamp`、`X-Plan-Nonce`、`X-Plan-Signature`：用设备私钥对 `POST\n<路径>\n<时间戳>\n<随机数>\n<请求体的 SHA-256>` 签名（ECDSA P-256，DER 的 base64）。服务端用激活时登记的公钥验，时间戳允许 ±300 秒，随机数 15 分钟内不许重复（`bucket_*`）。私钥在安卓的系统密钥库里（`PlanKeyPlugin`，优先 StrongBox，没有就退回普通密钥库），导不出来——把应用数据整个拷走也拿不到。**默认用 WebCrypto 签名**（测试和浏览器），`web/src/native.ts` 里换成插件；`setPlanPlatform(isNativeApp && !isIOS)` 让网页版和 iPhone 只看到“仅安卓应用”的说明。**注意 DER 和 WebCrypto 的原始签名格式不一样**（`core/plan/signer.ts` 的 `rawToDer` / `derToRaw`）。
- **两种凭证**：`token`（访问凭证，1 小时，只用来调模型）和 `refresh`（刷新凭证，只用来换新的一对，服务器上每换一次就挪进 `plan_retired` 作废）。`ensurePlan(store)` 在每次用套餐之前调一次：访问凭证快过期（剩不到 20 分钟）就用刷新凭证换；换新被 401 就用卡密在这台设备上重新激活（用户无感）；网络不通或服务器 5xx 就沿用旧记录，用到过期为止；服务器明确拒绝（卡密到期、停用、绑在别的设备上）就记进 `lastError`，之后不再去调。几个请求同时要换新时只发一次（模块级的 `renewing`）。
- **每日上限**：每张卡每天 200 次（后台「AI 中转」页的「每张卡每天最多调用」，0 表示不限；单张卡还能单独设），按北京时间的自然日算，只有上游真正回了结果才计数。应答头 `X-Plan-Limit` / `X-Plan-Used` / `X-Plan-Remaining` 带回额度，`core/ai/client.ts` 的 `notePlan` 交给 `setChatHooks` 记进本机；用完了服务器回 429 `{code:"limit", retryAfter}`，应用记下 `exhaustedUntil`，这之前 `withPlan` 不用套餐（回到本机规则），界面如实说“今天用完了，北京时间 0 点恢复”。**429 的 `code` 是 `limit` 时不重试**（`chat()` 里的 `planLimited`）。
- **错误文案**：套餐接口自己的错误码（`limit`、`device`、`token-expired`、`replayed`、`invalid`、`wrong-kind`、`disabled`、`expired`、`signature`、`clock`、`nokey`）的 `message` 是写给用户看的，`describe()` 原样显示；别的 429 才说“调用频率或额度超限”。踩过：不这样做，用户只会看到“429”，不知道是今天的次数用完了。
- **转发只带白名单**：`RELAY_FIELDS`（`messages`、`temperature`、`top_p`、`max_tokens`、`response_format`、`tools`、`tool_choice`）；`model` 由本站定，`stream` 关掉，`max_tokens` 不超过后台设的上限（没设按 6000）。套餐的三个入口**不放跨域**（网页调不了）；云端备份的入口照旧放开。
- **手机时间不准**：服务器回 401 `{code:"clock", serverTime}`，`core/plan.ts` 记下和服务器差多少（`clockSkew`）再签一次；模型请求这条路由 `ChatHooks.onPlanClock` 记，下次就对了。
- **站点那一侧**（`api.ianit.top`，和企微机器人的授权服务同一个站点；仓库里的副本在 `relay-site/`，部署和后台的说明在 `relay-site/README.md`）：新增 `app/relay.php`（套餐和中转的逻辑）、`app/backup.php`（云端备份）、`relay-api.php`（后台接口）、`assets/relay.js`（后台里新加的两页）、`plan.html`（购买页）、`api/plan/{activate,validate}.php`、`api/llm/chat/completions.php`、`api/backup/*.php`（公共入口）。对原有代码只做了一处追加：`app/page.php` 末尾多引一个 `relay.js`。**不动** `app/core.php`、`app/check.php`、`secret.php`、`storage/app.db`——企微的授权校验、后台登录、审计完全照旧（回归过：`/api/check.php` 仍返回有效凭证）。
  - 新表 `plan_cards`、`plan_devices`、`plan_tokens`、`plan_retired`、`plan_usage` 由 `relay_migrate()` 在第一次请求时建；第一版建的老表缺的列（`daily_limit`、`conflicts`、`pubkey`、`kind`、`family`）由 `plan_ensure_column()` 补上（`PRAGMA table_info` + `ALTER TABLE`，PHP 7.4 也能跑）。上游地址、Key（加密）、模型名、每日上限存在 `settings` 表里，**Key 不下发给客户端**。
  - 上游请求由服务器用 curl 发出（一次拿回完整结果），客户端要流式时由服务器包成 SSE 再回。识图请求（content 里带 `image_url`）自动换成识图模型。
  - **nginx 对不带斜杠的目录地址会 301**（跳到 http，客户端的 POST 跟不过去），所以公共入口一律是 `.php` 文件。第一版的目录式入口（`api/plan/activate/index.php` 等）已经从服务器和仓库里删掉。客户端 `chatCompletionsUrl()` 对以 `.php` 结尾的地址原样使用，别的地址才在后面拼 `/chat/completions`；`PLAN_SERVICE.modelBase` 的默认值也是完整的 `.php` 地址。服务器里如果还存着第一版的 `https://api.ianit.top/api/llm`，`relay_public_base()` 会换成新地址再下发给客户端。单元测试里的假服务器按地址里有没有 `plan.example/api` 分流，模型的假地址别也放在这个前缀下面，否则对话请求会被送到套餐的假服务器（踩过）。
- **套餐记录**存在 kv 的 `plan` 键（`PlanRecord`），**不进备份、不进设置**：卸载就没了，换手机要重新开通。界面上只显示卡密尾号（`••••1234`），不显示凭证。
- **怎么接管云端**：`withPlan(settings, record)` 在套餐可用时把 `baseUrl/apiKey/textModel/visionModel` 换成套餐的，**只在 `provider === "auto"` 时换**——用户明确选了“只用本机规则”或“本机模型”时套餐不改这个选择。`core/api.ts` 里的 `aiSettings(store)` 就是“喂给模型的那份设置”（先 `ensurePlan` 再 `withPlan`），对话、识图、每日建议、生成总结、压缩对话、听写、测试连接都走它。界面和备份里显示、保存的仍然是用户自己填的那份（`loadSettings`）。
- **到期、暂停、用完不用联网就能判断**：`planUsable` 只看本机存的 `expiresAt`、`paused`、`lastError`，`planExhausted` 只看 `exhaustedUntil`。到期或暂停后自动回到本机规则或用户自己填的接口，不会把人卡住，也不会静默继续用套餐。快到期（≤1 天）或者上次被拒过时，进设置页会顺手 `refreshPlan` 一次，失败就算了。
- **购买页**（`relay-site/plan.html`）带 `?device=<deviceId>&plan=<planId>`；`openExternal` 在网页里开新标签页，在应用里交给系统浏览器（Capacitor 对非应用自身的地址用 `ACTION_VIEW`，界面留在原地）。页面脚本顶部有一个 `BUY` 配置：`url` 留空时显示人工发卡的办法；填了就显示「去购买」按钮，跳到发卡平台。平台名字、付款方式、卡密怎么到手（`platform` / `pay` / `how`）也写在那里，换平台只改这一处。**跳到平台时不带设备编号**：链接加了 `rel="noopener noreferrer"`，平台连来源页的地址都看不到。应用里「去购买卡密」下面那句只说“购买在浏览器里完成，拿到卡密回来激活”，不写平台的细节。
- **卡密怎么到期**（2026-12-17 加）：`plan_cards.valid_days`——0 是到期时间在生成时定死（「快速发卡」用）；大于 0 是「激活后 N 天有效」，生成时填的到期时间是**最晚激活时间**，第一次激活时（`plan_cards.activated_at` 从 0 变成那一刻）才把到期时间定下来 = 激活时刻 + N 天。之后解绑、换机、重新激活都走不到这一步，不会顺延；过了最晚激活时间还没激活的卡不能激活（403「卡密过了最晚激活的时间」）。编辑卡密时改天数，已激活的卡也不顺延。**做寄售时才发现的问题**：第一版所有卡的到期时间都是生成时定死的，放到平台上慢慢卖，卖得越晚剩的天数越少。
- **后台的寄售发卡**（`relay-site/assets/relay.js`）：`plan_create_many` 不带 `names`、带 `count`（1–500，`PLAN_BATCH_MOST`）时按数量生成，名称是「前缀-序号」（前缀默认「寄售」），返回 `validDays`。生成后弹层 `#plan-code` 有两种复制：「复制卡密（一行一个）」只要卡密；「复制成完整的话」每行是 `拾光套餐卡密：SG-…，从激活那天起 N 天有效。打开安卓版的拾光，到「设置 → AI 接入 → 拾光套餐」粘贴后点激活。`（买家在平台私信里看到的就是这一行）。卡密列表的状态多了「未激活」（`activated_at = 0`，可筛选 `status=unused`），按天数有效的卡在激活前显示「激活后 N 天（最晚 … 前激活）」；概览多了「未激活」一格（`cards.unused`）。弹层里放临时文本框复制时要放进开着的 `<dialog>` 里，页面其余部分是 inert 的。
- **发卡平台**（2026-12-17 核实，都是当天从官方页面上读到的，细节和给站点所有者的步骤写在 `relay-site/README.md`「在线购买」一节）：选了**爱发电**。首页写「爱发电服务费 + 支付平台手续费仅 6%」；官方买家常见问题写「爱发电目前的支付方式是微信支付和支付宝支付」；官方创作者指南《如何设置自动回复与自动分发》写明赞助方案的「自动随机回复」是一行一个地发不同的文本（原文就拿「激活码」举例），发完不重复，剩余为 0 时私信提醒创作者。**面包多（mianbaoduo.com）没有选**：域名在注册商处是 client hold、不解析（几家公共 DNS 都查不到），网站打不开。网页搜索工具当天配额用尽，别的平台没有逐一核实；搜出来的第三方发卡网多是二清的聚合平台，没有用。
- **假原生桥**：`scripts/fake-native-bridge.mjs` 的 `CapacitorHttp` 原来只放行 `/chat/completions`；套餐的 `activate.php` / `validate.php` 和云端备份里的 JSON 请求（`api/backup/{bind,list,commit,delete}.php`）现在直接转发给真网络，**请求头一起带过去**（`X-Backup-Id`、`Authorization`）。备份的密文分段由页面自己 `fetch`，不经原生桥。走查里用 `flags.planFake` 让假桥自己应答套餐的三个入口，**签名是真的签、真的验**（WebCrypto + `PlanKey` 桩），`flags.planCalls` 记下每次调模型的凭证、设备号、随机数和验签结果。
- **本机调试的口子**：`core/ai/endpoint.ts` 和 `core/plan.ts` 的地址检查仍然只认 https，只有 `127.0.0.1` / `localhost` 的 http 例外——本地用 PHP 内置服务器联调时要用，上线地址不受影响。
- **部署到线上时踩的**（这台机器是宝塔 + nginx + PHP 7.4，套在 Cloudflare 后面）：
  - **线上只跑过冒烟，别拿线上当测试环境。** 上一版部署后紧接着发了一轮密集请求，之后站点经 Cloudflare 回 502 → 530、FTP 的密码验证也不回话，几个小时后自己恢复；同一台机器上的默认站点一直正常。原因没查明，怀疑是主机的防护或 PHP-FPM 被短时间的大量连接卡住。之后改成一次 FTP 会话 + 十几个隔开 2.5 秒的请求，没再出现。
  - **`/assets/*.js` 被 Cloudflare 缓存 12 小时**（`max-age=43200`，地址就是缓存键）。只换文件内容，后台半天之内还在跑旧脚本。`app/page.php` 里引 `relay.js` 的地址现在带着 `filemtime`：`'/assets/relay.js' . $v . '-' . (int)@filemtime(__DIR__ . '/assets/relay.js')`。
  - **FTP 的坑**：basic-ftp 的 `ensureDir` 在这台 Pure-FTPd 上不行（先查目录、回 550），要自己一级一级 `CWD` / `MKD`，路径写完整的绝对路径。它的 `removeDir` 是**递归**的——当时的部署脚本（临时的，不进仓库）把 `api/llm/chat/` 整个删掉重建，把刚传上去的 `completions.php` 也删了。删旧文件只删具体的文件，不删还放着新文件的目录。
  - **`storage/` 目录对外可读**（部署前就是这样）：`/storage/app.db` 谁都能下载，那是授权数据库。nginx 的配置 FTP 改不到，要在宝塔面板里加 `location ^~ /storage/ { deny all; }`，已经告诉站点所有者。新加的备份密文不靠这一条（加密 + `.php` 文件头），但数据库需要。
  - 线上是 PHP 7.4，本机沙箱是 8.3：改了服务端的 PHP，先过一遍 7.x 的 `php -l`，别用 8.x 才有的函数和写法。
- **验收**（2026-12-16 晚）：`check` 952 项全过；正式构建下 `walkthrough` 215 项、`walkthrough:native` 179 项全过（云端备份那一步在正式构建里跳过，应用内的套餐步骤照跑）。站点这一侧在本地 PHP 8.3 沙箱上跑了 62 项：激活、换设备（409）、换密钥（409）、签名/设备/时间戳/重放/请求体改动全被拒、上游出错不扣次数、每日上限（含单卡上限、0 不限）、并发换新凭证、旧刷新凭证作废、后台解绑、后台列表用量，以及“绑定云备份要套餐、取回和删除不要”。（当时线上还是第一版协议，只要 token；2026-12-17 线上已经换成第二版，见下面「线上现在的状态」。两边本来就要一起换：旧应用连新站点会缺刷新凭证、新应用连旧站点激活会失败。）
- **验收**（2026-12-17，寄售卡密）：`check` 952 项全过；正式构建下 `walkthrough` 215 项、`walkthrough:native` 179 项全过。站点这一侧重写了一套本地 PHP 8.3 沙箱，61 项全过：按上一版的建表语句建库，第一次请求自动补上 `valid_days` / `activated_at`；按数量生成 100 张和 500 张（名称、卡密格式、互不相同），501 张和各种不合法的输入被拒；寄售卡激活后到期 = 激活时刻 + 30 天，同一台设备再激活、解绑后换设备激活、后台改天数都不顺延；过了最晚激活时间不能激活；上一版的固定到期卡密照常激活；带签名的换新凭证、旧刷新凭证的冲突处理照旧；「未激活」筛选和导出；后台页面在浏览器里走了一遍（生成 3 张 → 弹层里两种复制得到的文本逐行核对 → 激活一张后列表变「有效」→ 编辑改天数 → 导出的表格）。购买页的两种状态（没配地址 / 配了地址）在手机宽度下渲染核对过，跳到平台的链接不带设备编号。沙箱脚本和替身留在这台机器的工具目录里（记在本机的 `AGENTS.local.md`），没有进仓库。
- **线上现在的状态**（2026-12-17 晚）：第二版服务端已经传上去，一共 14 个文件（含 `plan.html`），一次 FTP 会话，大小逐个核对一致。线上冒烟 12 项全过：企微校验照旧；`activate.php`、`validate.php` 和模型转发入口直达，并按第二版应答（假凭证 401 `invalid`——这一步同时说明 PHP 7.4 上 `relay_migrate()` 建新表、补新列没有出错）；套餐入口不放跨域；后台接口没登录 401；备份的 `bind.php` 没有套餐凭证时 403 `need-plan`；后台登录页、新版后台脚本、新版购买页都取得到。**现在可以装新版应用了。** 购买页的 `BUY.url` 填的是 `https://ifdian.net/a/ianiit/plan`（爱发电上的方案页；`ifdian.net` 是爱发电自己的域名）。**后台还没配置上游地址和 Key，也还没发卡；爱发电的方案里也还没贴卡密**——这两步做完之前别对外说购买链接，不然有人付了款拿不到卡密。部署当天看到爱发电的主页顶部显示「未认证创作者」，认证要站点所有者自己在爱发电上完成。
- **还没验证的**：真实上游模型的额度、限流和长文本流式体验没在线上试过（没有可用的上游 Key，只用假的 OpenAI 兼容服务测过协议）。真实的安卓手机上，系统密钥库那对密钥（`PlanKey`）还没有实际跑过：Java 能编译、假桥走查和单元测试都用 WebCrypto 模拟了同样的算法，但真机的 StrongBox / Keystore 行为、以及 CapacitorHttp 把字符串按原样发出这一点，要在手机上确认。后台两个新页签在线上的实际显示没看过（`/page.php` 未登录回 404，只能确认文件都在、脚本能取到）。线上的激活、带签名的对话、备份的上传和取回都还没在线上跑过（冒烟只走到 401 / 403，没有真卡密）。寄售这条链路也没有核实到底：依据是爱发电官方 2019 年的指南，它现在的后台里「自动随机回复」还在不在（要登录，看不到）、个人实名认证和提现的具体要求、退款怎么操作、买家从付款到收到私信要多久，都不知道；整条流程（爱发电下单 → 私信里拿卡密 → 拾光里激活）要等站点所有者建好方案后自己买一张走通。

## 二十六、云端备份：打包、加密后上传，换手机用密钥找回

“设置 → 云端备份”（在“数据管理”分类里）：用户自己打开。生成一把 16 位的备份密钥（`XXXX-XXXX-XXXX-XXXX`），拾光把这台手机上的全部数据打成一个压缩包、在手机上加密后上传到发行方的服务（`https://api.ianit.top/api/backup`），服务器按用户和时间存着；换手机时在同一页输入这把密钥，列出云端的备份，选一份导入。没有账号：**身份和凭证都从密钥派生**，服务器只存凭证的哈希，后台也看不到内容。不开的话应用不为它发任何请求。

- **文件**：`shared/cloud.ts`（服务地址、常量、类型、密钥的编解码，协议写在文件头）、`core/archive.ts`（打包、加密、指纹、身份派生）、`core/cloud.ts`（绑定、备份、取回、删除、自动备份）、`core/api.ts` 的 `LocalApi`（`createCloudBackupKey` … `forgetCloudBackup`）、`web/src/pages/SettingsPage.tsx` 的 `CloudBackupSettings` 和 `ImportSheet`（文件导入和云端恢复共用同一个弹层）、`web/src/App.tsx`（自动备份的触发）。压缩用 `fflate`。单元测试在 `scripts/test-core.ts` 末尾两步，走查在两套走查的最后一步。
- **密钥**：10 个随机字节编成 16 个字符，字符表 `23456789ABCDEFGHJKMNOPQRSTUVWXYZ`（32 个：去掉 0、1 和 I、L，每个字符 5 个比特；文件里有一条长度断言——第一版少了 `O`，只有 31 个，派生时冒出了 `undefined`）。`parseBackupKey` 不分大小写、忽略空格和横线。安全性全靠密钥是随机的：`parseBackupKey` 只查格式，`AAAAAAAAAAAAAAAA` 这种也过得去，所以界面只给“生成”和“输入已有的密钥”两条路，不引导用户自己编。
- **派生**（`core/archive.ts`）：编号和凭证 = HKDF-SHA256(密钥, info `shiguang-cloud-id` / `shiguang-cloud-auth`)，各 43 位 base64url；每份备份的数据密钥 = HKDF(密钥, 这份备份自己的 16 字节盐, `shiguang-cloud-data`)。
- **包的格式**：zip 里两个文件——`manifest.json`（格式、版本、设备、时间、大小）和 `data.json`（就是现有的 `shiguang-backup`，所以取回之后走 `readBackup` / `importBackup`，和文件导入是同一个弹层、同样的“合并 / 覆盖”）。外面再套一层容器 SGBK1：46 字节的头（magic、版本、盐、nonce 基值、分段大小、明文长度）+ 每段 `[4 字节长度][AES-256-GCM 密文 + 16 字节 tag]`，1 MiB 一段；nonce = 基值的前 8 字节 + 段号，AAD = 头 + 段号。密钥不对、被改动、截断、追加、调换段的顺序都解不开，报同一句话（用户不需要分清是哪种）。
  - **类型**：WebCrypto 和 fflate 都只认 `Uint8Array<ArrayBuffer>`，`Uint8Array<ArrayBufferLike>`（`Buffer` 就是）TS 会拒；切片和拷贝走 `core/archive.ts` 的 `take()`。
- **上传**：压缩包按 2 MiB 切段，`upload.php` 一次一段，全传完再 `commit.php`，服务器核对总长度和 SHA-256 之后才合并成一份；压缩后超过 256 MB 不上传。**分段由页面 `fetch` 发**（请求体是原始字节，走浏览器的 CORS），JSON 请求走 `postJson`，在应用里是 CapacitorHttp 的原生通道。取回也是页面 `fetch`，拿到后核对 `X-Backup-Sha256`。
- **不重复上传**：指纹 = 去掉 `exportedAt` 之后 `data.json` 的 SHA-256，和 24 小时内上一次的一样就不传（“内容和上一次备份时一样”）；服务器那一边也按指纹去重。
- **记录**存在 kv 的 `cloudBackup`，不进备份、不进设置。`wipeAll` 清的是整个 kv，所以“清空这台设备上的全部数据”会连密钥和绑定一起清掉（确认框里说了）。`includeKey`（“连 AI Key 一起备份”）默认关：用户自己填的模型 Key 默认不进云端备份。
- **自动备份**：打开后 `App.tsx` 在启动 8 秒后、页面重新可见时各调一次 `api.autoCloudBackup()`；`maybeAutoBackup` 只在“开着、已绑定、距上次成功 ≥ 24 小时、距上次尝试 ≥ 30 分钟”时才真的传。失败原因写进 `lastError` 给设置页看；手动点“立即备份”的失败直接弹出来。
- **解除绑定**（“在这台手机上解除绑定”）只清本机记录，可以勾上“同时删除云端的全部备份”。密钥还在手里的话，再输入一次就重新绑定，云端的备份都还在。
- **云端备份要拾光套餐**（2026-12-16 加）：`bind.php` 和 `commit.php` 额外要 `X-Plan-Token` + 设备号 + 签名（复用 `relay.php` 的 `plan_check`，`backup_plan()` 负责取头），没有有效套餐回 403 `{code:"need-plan"}`；`list/download/delete` 只认备份密钥，到期也能拿回自己的数据。服务端把保险箱和那张卡记在 `backup_vaults.card_id`（续费换了卡就更新）。应用这一侧：`core/cloud.ts` 在 `bind`/`commit` 前调 `planProofHeaders`，没有套餐直接抛“云端备份需要拾光套餐”；`CloudPublic.planReady` 给界面用，没套餐时云端备份页只显示说明，没有生成密钥和恢复入口。
- **服务端**（`relay-site/app/backup.php`，协议、目录、限制写在 `relay-site/README.md`）：密文放 `storage/backup/v/<编号>/<UTC 时间>-<随机>.php`，文件开头一行 `<?php exit; ?>`；每次提交后按保留份数（默认 10）和空间（每个密钥 200 MB、全站 2048 MB）删最旧的，最新的一份总是留着；没传完的分段在 `storage/backup/tmp/`，超过一天自动清。后台多了「云端备份」页签：看占用、删备份、调保留份数、暂停上传，看不到内容。
- **默认地址与覆盖**：`shared/cloud.ts` 的 `CLOUD_SERVICE.apiBase`。本机联调时 `.env.local` 里写 `VITE_CLOUD_API_BASE=http://127.0.0.1:8199/api/backup` 再构建。走查里的云端步骤认的是“构建出来的脚本里有没有这个地址”（`scripts/fake-backup-server.mjs`），没有就跳过，不碰正式服务器。
- **踩过的坑**：
  - 服务端原来读 JSON 的 `text()` 只收字符串，数字会被丢掉，而 `commit.php` 的 `size`、`parts` 是数字——备份接口自己读请求体（`backup_body()` / `backup_field()`）。上传入口不能再走读 JSON 的那条（请求体是二进制），否则 400。
  - 单元测试里几个想当然的假设都错过：备忘为空时改数据，指纹不变（空数组压缩前后一样）；十六进制的字符串压缩率太高，压不到 1 MiB 以上，分段解密那条路径根本没走到；“另一个密钥的保险箱”和“已有备份”要同时成立，数据得单独造。
  - 假服务器一开始把 CORS 预检（OPTIONS）也算成一次上传。Playwright 的 `context.newPage()` 要 `await`；Windows 上动态 `import()` 一个绝对路径要先过 `pathToFileURL`。
  - 假原生桥转发真请求时**请求头要一起转发**，不然 `X-Backup-Id` 到不了服务器；应用内走查专门断言了这一点。
- **验收**（2026-12-16）：`check` 920 项全过。构建指向本机假服务时 `walkthrough` 226 项、`walkthrough:native` 172 项全过；按正式地址构建 212 项、166 项全过（云端那一步跳过），构建出来的脚本里只有 `api.ianit.top` 的四个地址、没有本机地址。站点在本地 PHP 8.3 沙箱上跑了 73 项检查：绑定、上传、去重、取回并导入，401/405/410/413/400/404，CORS 预检，`.php` 文件头，保留份数，暂停上传，后台两个新页签和原有四个页签，未登录 401/403；应用整条链路（生成密钥 → 上传 → 另开一个浏览器环境输入密钥取回 → 解除绑定 → 自动备份开关 → 查看密钥）通过，控制台无报错。线上（PHP 7.4）冒烟：预检、绑定、2 MiB 分段上传、提交、列表、取回且 SHA-256 一致、401、删除，全通过；12 个服务端文件过了 PHP 7.2 的语法检查。
- **还没验证的**：真机和手机网络上的整条流程（只在桌面 Chrome 和假桥上跑过，安卓和 iOS 设备上都没试过）；几十 MB 的备份要传多久、手机上内存够不够；线上 PHP 7.4 只跑了公共接口的冒烟，后台「云端备份」页在线上没登录看过。线上数据库里留着一行冒烟测试建的空保险箱（密文已删），不影响使用。

## 二十七、界面改版：说明收进问号、微信式对话、便签卡片（1.5.0 之前）

按“少放字、仿 iOS”的方向把界面过了一遍。约定都写在第六节，这里记做法和验证。

- **问号提示**（`web/src/components/Hint.tsx`）：按钮 `.hint-dot` + portal 到 body 的气泡 `.hint-bubble`（固定定位、自动翻转、`data-testid="hint" / "hint-bubble"`）。同时只开一个；点外面、滚动、Esc 都会关。Esc 用了会 `preventDefault()`（挂在 window 捕获阶段），弹层和便利贴看 `defaultPrevented`，安卓返回键（`App.tsx` 的 `onBack`）往 body 派发可取消的 Escape——所以**说明开在弹层里时，按返回/Esc 只收起说明，弹层不跟着关**。`Field` 的标签靠 `useId()` 连输入框，问号是按钮不能放进 label（见第五节）。
- **对话页**（`AssistantPage.tsx` + `AssistantCards.tsx`）：消息按微信的样子排（`.chat-row/-me/-other`、`.bubble/-me/-other` 带尾巴、`.chat-avatar`、`.chat-time`、`.chat-system`、`.typing`）；用户右绿左白，助手连说几句只在第一句旁放头像。推荐和建议是 `.note-card` 便签（胶带、折角、`animate-note-in` 回弹）；待确认、识图是 `Card` + `animate-card-in`。回答下面只在“这一条用的方式和现在不一样”时标「本地规则 / 本机模型 / 真实模型」（`AnswerCard` 的 `current`）；没连上的原因照实显示，不收进问号。卡片都带 testid（第五节列了）。
- **设置和各页**：`SettingsCard`/`ToggleRow`/`Field`/`SectionTitle` 的说明参数自动变成问号（`ToggleRow` 的 `hint` 后来改成可选——标题说明白的就不传）；状态行 `SystemStateRow` 加了 `hint`。去掉了各页副标题和数据/记账页标题下的小字、待确认弹层的“不限时间”小字、事件编辑器的同款、便签上的长说明等。空着的一天不再重复“让 AI 安排”的卡片（上面已有），只留两个手动添加按钮。便签上的按钮用 `variant="note"/"noteGhost"`（深色主题下 `text-ink` 在浅色便签上看不清）。
- **推广图跟着重做**：截图取景的百分比按新界面重新量过（量法见第十九、二十四节）；手机框里的截图把“被上沿切掉的半行”和“压在浮着的导航栏后面的半行”藏掉（`readme-shots.mjs` 的 `hideCutRows` / `clearBehindNav` / `alignAboveNav`），框内再裁掉导航栏下面那一条（`promo-posters.mjs` 的 `phone()` 用 101.5% 的高度）。
- **第二轮微调**（同日，用户看了截图之后）：便签从一种较深的黄换成三种浅色纸（浅黄/浅蓝/浅绿，`noteVariant` 按内容挑，见第六节）；问号再删一批（标题说明白的都不留，见第六节的新规则）。顺带修了两个改动引出的问题：账单卡片标题旁的小字太长，把 `flex-1` 的标题挤成一列竖排字（小字删掉，按钮自己说明）；`ToggleRow` 的 `hint` 改可选。
- **验证**（2026-12-18，两轮改动各验了一遍，数字是最后一轮的）：`check` 952 项全过；`walkthrough` 221 项、`walkthrough:native` 180 项全过（界面改动期间前后跑了六轮）。浅色/深色、320 窄屏、弹层、应用内各状态的截图逐张看过。APK 重打并核对：1.5.0 双包（字节数见 `release/`），v1/v2/v3 签名有效，证书指纹和之前一致，DEX 和 12 个网页脚本里没有已移除的跨应用功能标记。README 截图（15 张 + hero）、推广图（11 张）全部重新生成；推广页（promo/index.html）里三处按百分比裁的取景也按新截图重新量过。推广图用看图的审阅过了四轮：前三轮分别 2 张、1 张不通过（手机框里的截图裁到半行字）和全过，第四轮（换浅色纸、减问号之后）11 张全过（低级备注：示例数据里同一项的时间在两张图里差半小时、支出金额一处带负号——都是截图里真实的样子）。**没有验证的**：新界面和动画在真机上的手感（低端机上的回弹动画、问号气泡在窄屏的翻转），走查只到无头 Chrome 为止。

## 二十八、分辨率兼容、可拖动的记一笔、状态栏让位、对话主题（1.5.0 之前）

用户在新证书的 1.5.0 包上反馈了四件事，一次改完：

- **按钮文字折行**：窄屏（或系统字号调大）时小按钮折成两行（“去设置”“加载一下”），截图为证。根因是按钮能被挤窄；`Button` 基类加 `whitespace-nowrap`，`SystemStateRow` 的按钮再包一层 `shrink-0`。记账页空状态的话压在悬浮按钮下面，页面根节点加了 `pb-24`。
- **记一笔改成可拖动的悬浮按钮**：见第六节“悬浮按钮要 portal 到 body”。位置存 localStorage；走查里拖一次、刷新核对位置还在、清掉键回右下角。
- **页面顶到状态栏里**：edge-to-edge + 一部分机型的 WebView 里 `env()` 是 0。原生问真实高度、页面写变量，见第六节最后一条。走查（假桥）断言 `.app-shell` 的 padding-top ≥ 24px。
- **对话主题**：四种样式（仿微信 / 经典 / QQ / 纯文字），设置里新增「对话主题」模块（AI 与对话分类第三项），存 `settings.assistant.chatTheme`，旧备份没这个字段时默认仿微信。实现和坑见第六节；QQ 的蓝色是新变量 `--color-chat-qq`（两套主题都有）。
- **验证**（2026-12-18）：`check` 952 项全过；`walkthrough` 235 项（加了拖动、主题切换的断言）、`walkthrough:native` 181 项（加了状态栏让位的断言）全过。四种主题、设置预览和悬浮按钮拖动的前后都截图看过。没有真机：edge-to-edge 的让位只验到假桥，几台“其他分辨率”的手机上按钮是否还折行要装机确认。

## 二十九、1.6.0：页头吸顶、状态栏让位、对话主题、可拖动的记一笔

- **每页的页头吸顶**：`App.tsx` 的两个 `main` 都加了 `page-scroll`（flex 列里的滚动区，`overflow-y: auto`），`app-shell` 改成 `height: 100dvh; overflow: hidden`；每页把自己的头部包进 `.page-head`（`position: sticky; top: 0`，不透明的纸色底 + 一条发丝线，`padding-top: calc(var(--safe-top) + 10px)`）。要点：底色必须**完全不透明**（试过渐隐，滚上去的卡片会从页头下半截透出来）；负边距 `margin-inline: -1.25rem` 让页头铺满整宽（页面本身有 `px-5`）；底部导航是 flex 列里的吸底项，不再压内容，助手输入区的 sticky 偏移从 `--tabbar-h` 改成了 `bottom-2`；助手页的「滚到底」改成滚 `.page-scroll` 的 `scrollHeight`（`scrollIntoView(endRef)` 会让最后一张卡片被输入区盖住）。
- **状态栏让位**：见第六节最后一条（原生 `SystemInfo.safeInsets` → `--safe-area-inset-*` → `.page-head` 的 padding）。走查（假桥）断言可见页头的 `padding-top ≥ 24px`。
- **截图/走查工具跟着改**：`shotFull` 量 `main.page-scroll` 的 `scrollHeight`（文档本身不再变高）；`noOverflow` 同时量文档和滚动区的 `scrollWidth`；`promo-shots` 的 `cleanTop` 找滚动容器时会自然找到 `main`。
- **对话主题**：见第六节（`chat-wechat/classic/qq/plain`）。注意纯文字主题的「我：/拾光：」前缀和尾巴共用 `.bubble::before`，要重置 `position/border/display`。
- **记一笔悬浮按钮**：见第六节（portal 到 body）。
- **README 新截图**：`chat-theme.png`（设置里的四种预览）、`chat-plain.png`（纯文字主题的对话，新开一页只问一句才拍得干净：聊天气泡是淡入的，切主题复用长对话会拍到半透明的空白）、`header-scroll.png`（今天页向下滚 520px，验证页头吸顶）。
- **验证**（2026-12-18）：`check` 952 项全过；`walkthrough` 235 项、`walkthrough:native` 181 项全过。浅色/深色、滚到中间的今天/记账/数据/设置详情/助手页都截图看过。APK 1.6.0 双包（64 位 79,082,548 字节、32 位 55,267,840 字节），v1/v2/v3 签名有效，证书指纹 `329a717d…`（和 1.5.0 同一张），DEX 和网页脚本检查通过。**没有真机**：吸顶和状态栏让位只在无头 Chrome + 假桥里验过；不同系统的 WebView 里 sticky 的表现要装机确认。

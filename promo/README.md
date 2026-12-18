# 推广页（promo/）

拾光的介绍页，叫“一天的光”：跟着往下滚，页面底色从清晨走到夜里，右边轨道上的太阳一路升到落。纯 HTML / CSS / JavaScript，没有构建步骤，双击 `index.html` 就能看（在 `file://` 上动效、字体也都在本地，不需要联网）。

发到网上时把整个 `promo/` 文件夹原样传上去就行（任何静态托管都可以）。只有一处要改：`index.html` 里的 `og:image` 现在是相对路径，部署后要改成完整网址（`https://你的域名/promo/images/og-1200x630.jpg`），分享出去时封面图才出得来。

## 里面有什么

```
index.html                 页面结构、文案；每张截图的取景范围写在行内的 --l/--t/--r/--b 上
assets/style.css           样式；窄屏、平板、减少动态效果几档都在文件末尾
assets/main.js             昼夜底色、太阳轨道、步骤切换、导航、星星
assets/fonts/              标题用的思源宋体子集（见下）
images/app/                应用的真实界面，780 和 390 两种宽度（WebP）
images/posters/            推广图 11 张，还有 index.html 可以一页看全
images/og-1200x630.jpg     分享出去时的封面图
tools/build-font.mjs       从官方字体裁标题用的子集（生成 face.css 和两个 woff2）
```

页面里的截图都是应用自己的界面，数据是应用里的示例数据，时间停在 2026-12-12 09:41。

## 图是怎么来的

- **应用界面**（`images/app/`）：`npm run promo:shots` 用无头 Chrome 打开应用，按脚本操作界面后截图，再转成 780 / 390 两种宽度的 WebP。README 里有的那几页从 `docs/images/` 转过来，日记、设置分类、回忆、月报、分享到拾光、拆目标这几页在这个脚本里补拍。分享和拆目标用的是假的原生桥（和 `walkthrough:native` 同一个）。
- **推广图**（`images/posters/`、`images/og-1200x630.jpg`）：`npm run promo:posters` 用本机 Chrome 把排好的版面渲染成图片，里面的手机画面就是上面的真实截图。**不是绘图模型生成的**：这个环境里没有可用的绘图模型，这些图是设计好的排版加真实截图渲染出来的，所以画面上出现的每个字、每个数字都能在应用里对上。
- 要换示例内容或换了界面，按顺序重跑一遍：

  ```bash
  npm run build
  npm run shots
  npm run promo:shots
  npm run promo:posters
  ```

  `promo:shots` 需要预览服务（`npm run preview`，127.0.0.1:5180）；没开的话脚本会自己起一个，截完关掉。

## 标题的字体

标题用的是思源宋体 Heavy 的子集，改名叫 “Shiguang Serif SC”。只保留页面上和推广图里真正用到的字（页面约 100 个，推广图约 460 个），体积从十几 MB 降到 30 KB 和 144 KB。`assets/fonts/face.css` 把页面用的那份以 data 地址嵌进样式里（`file://` 下浏览器不许页面加载本地字体文件），推广图的那份由 `promo-posters.mjs` 自己嵌。

字体许可：SIL Open Font License 1.1，许可见 `assets/fonts/OFL.txt`（改了名字，这是 OFL 的保留字体名要求）。

重新生成：从上游下载**完整**的 `SourceHanSerifCN-Heavy.otf`（`adobe-fonts/source-han-serif` 仓库 `release/SubsetOTF/CN/`；别用网上那些裁剪过的“思源宋体”，有的连句号、顿号都没有），然后：

```bash
npm install --no-save subset-font
node promo/tools/build-font.mjs <SourceHanSerifCN-Heavy.otf 的路径>
```

工具会顺带核对每个字都在子集里，缺一个就报错退出。

## 改页面时要知道的

- 昼夜是滚出来的：底色、太阳、星星都跟着滚动位置变；“数据与隐私”和“最近更新”这两段在夜里，字色与底色由脚本一起换（根上的 `is-night`），没有脚本时一直是白天的深色字。
- 系统开了“减少动态效果”时，所有位移和入场都停掉，内容直接显示。
- 没有脚本也能读：入场动画、菜单、步骤切换都只是增强，字和图都在 HTML 里。
- 卡片里的图按屏幕宽度换位置（桌面上贴在卡片右侧、窄屏收到底部留出来的一条），改动卡片时别让文字压到图上。
- 文案口径和 README 一致：平实、具体，不写没有的数据；说“源码公开”（仓库还没有许可证，不说“开源”）。

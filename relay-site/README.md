# 站点那一侧：拾光套餐、AI 中转与云端备份

这些文件加到授权站点（`api.ianit.top`）的根目录，和企微机器人的授权服务放在一起。**不改**现有的校验和后台逻辑：`app/core.php`、`app/check.php`、`app/admin.php`、`secret.php`、`storage/app.db` 都不碰。对原有文件只做一处追加：`app/page.php` 末尾多引一个 `relay.js`。

## 文件放哪里

```
app/relay.php                    套餐卡密、凭证、模型转发、后台接口
app/backup.php                   云端备份：保险箱、分段上传、合并、取回、删除、后台接口
relay-api.php                    后台里新加的两页（AI 中转、云端备份）的数据接口
assets/relay.js                  后台里新加的那两页（由 page.php 引入）
plan.html                        购买页（9.9 元 / 30 天）。脚本顶部的 BUY 填购买地址；留空时页面显示人工发卡的办法
api/plan/activate.php            开通：POST {code, deviceId, publicKey}
api/plan/validate.php            换新凭证：Authorization: Bearer <refresh>，外加设备号和签名头
api/llm/chat/completions.php     模型转发：Bearer 凭证，OpenAI 兼容
api/backup/bind.php              云端备份：第一次来按编号建“保险箱”，之后验证凭证
api/backup/list.php              这个用户的备份列表
api/backup/upload.php            传一段密文（请求体是原始字节）
api/backup/commit.php            各段传完后合并成一份，核对长度和 SHA-256
api/backup/download.php          取回一份（响应是原始字节）
api/backup/delete.php            删一份（{id}）或全部（{all:true}）
```

`app/page.php` 里原来这一行：

```php
. '<script src="/assets/admin.js' . $v . '" defer></script></body></html>';
```

改成：

```php
. '<script src="/assets/admin.js' . $v . '" defer></script>'
. '<script src="/assets/relay.js' . $v . '-' . (int)@filemtime(__DIR__ . '/assets/relay.js') . '" defer></script></body></html>';
```

改之前先把远端的 `app/page.php` 下载一份备份。**`relay.js` 的地址后面要跟着文件的修改时间**：站点在 Cloudflare 后面，`/assets/*.js` 按地址缓存 12 小时（`max-age=43200`），只换文件内容、地址不变的话，后台半天之内拿到的还是旧脚本。地址里带上修改时间，每次部署缓存都会自动失效。

## 部署时注意

- **入口一律是 `.php` 文件，不要改回目录形式。** 站点的 nginx 会把不带斜杠的目录地址（`/api/plan/activate`）301 到带斜杠的地址，跳到的还是 http，客户端的 POST 跟不过去。第一版用的目录式入口（`api/plan/activate/index.php` 等）已经换成 `.php` 文件；服务器上如果还留着旧的目录和 `index.php`，删掉。
- **删旧目录时不要用递归删除。** `api/llm/chat/` 现在放着新的 `completions.php`，整个目录删掉会把刚传上去的文件一起删掉（部署时发生过一次）。只删 `index.php` 和空出来的目录。
- **这台服务器的 FTP（Pure-FTPd）不支持 basic-ftp 的 `ensureDir`**（它要先查目录在不在，服务器回 550）。要建目录就自己一级一级 `CWD`，进不去再 `MKD`。
- **别连续、密集地请求线上。** 上一版部署后紧接着做了一轮密集请求，之后站点经 Cloudflare 回 502 → 530，FTP 的密码验证也不回话，过了几个小时自己恢复了；同一台机器上的默认站点一直正常。原因没有查明，怀疑是主机的防护或 PHP-FPM 被短时间的大量连接卡住。这次的部署用一次 FTP 会话加十几个隔开 2.5 秒的请求，没有再出现。
- 新表 `plan_cards`、`plan_devices`、`plan_tokens`、`backup_vaults`、`backup_objects` 在第一次请求时自动建；已有的 `plan_cards` 会自动补上 `valid_days`、`activated_at` 两列（寄售卡密用的，见「卡密怎么到期」）。设置都在原有的 `settings` 表里。上游地址、Key（加密）、模型名、备份的保留份数和空间上限都存那里，**Key 不下发给客户端**。
- 上传时保持 `app/` 下的权限和原文件一致（644）；`storage/backup/` 由 PHP 自己建。
- **把 `storage/` 整个目录对外禁掉。** 2026-12-16 核对时，`https://<站点>/storage/app.db` 可以被任何人直接下载——那是授权数据库，现在里面还有套餐卡密和备份用户的凭证哈希。在宝塔的「网站 → 设置 → 配置文件」里，`server { … }` 内加一段：

  ```nginx
  location ^~ /storage/ {
      deny all;
  }
  ```

  这件事只能由站点的所有者在面板里做，FTP 改不到 nginx 配置。备份的密文不靠这一条保密（本来就是加密的，文件名还是 `.php`、开头一行 `exit`，直接访问只会得到空页），但授权数据库需要。
- 这个目录里没有任何 Key、密码或地址。

## 后台怎么用

登录原有后台（`/yuhuoyy.php`），顶部多出两个页签。

**AI 中转**

1. 填上游接口地址（例如智谱的 `https://open.bigmodel.cn/api/paas/v4`）、API Key、文本模型、识图模型，保存，点「测试连接」确认能通。
2. 「对外接口地址」保持默认的 `https://api.ianit.top/api/llm/chat/completions.php`。以 `.php` 结尾的地址客户端原样使用；填了别的地址，客户端会在后面拼 `/chat/completions`，在这台服务器上会被跳转，不要改。
3. 「每张卡每天最多调用」填一个数（默认 200，0 表示不限），按北京时间的自然日算。单张卡可以在「编辑卡密」里另外设。
4. 「换机间隔（小时）」是买家换手机时两次自助换绑最少隔开的时间（默认 24，0 是不许自助换机，只能在这里解绑）。重装应用不受它管：同一台手机重新激活直接生效。
5. 「最大输出 Token」是上限：客户端要得再多也只给到这个数；留空按 6000。
6. 「快速发卡」给客户生成卡密（到期时间按北京时间），或者用「批量新增」。放到发卡平台上卖的卡用「寄售发卡」（见下面「在线购买」）。
7. 客户在拾光（安卓版）里填卡密激活后，模型请求就会经过本站：本站核对设备号和签名，用服务器上的 Key 调上游，再把结果转回去。
8. 卡密列表里能看到「今日调用」和每天的额度；出现「凭证冲突」说明同一串凭证在两处在用（已经自动全部作废，并记进审计）。状态里可以筛「未激活」，看还有多少张没卖出去（或者卖出去了还没激活）。
9. **重装和换机不用人工处理**：同一台手机重装应用后重新激活，服务器认设备编号（来自系统，重装不变）自动换上新密钥；换新手机按「换机间隔」自助换绑，旧手机的凭证当场作废，审计里记一笔「套餐自助换绑」。要提前给某台手机换机、或者间隔没到买家急用，才在卡密列表里点「设备」→「解绑」。

**卡密怎么到期**

- **到期时间固定**：「快速发卡」「批量新增」默认的样子，生成时就定好到期时间。给熟人手工发卡用。
- **激活后 N 天有效**：表单里填了「激活后几天有效」的卡。生成时填的到期时间是**最晚激活时间**；买家第一次激活时，到期时间才定下来（激活那一刻 + N 天），之后解绑、换手机、重新激活都不会顺延。过了最晚激活时间还没激活的卡不能再激活。放到发卡平台上慢慢卖的卡要用这一种，不然卖得越晚、剩下的天数越少。

**云端备份**

- 概览卡片：用过备份的用户、密钥总数、备份份数、已用空间 / 全站上限，偶尔有「没传完的临时文件」。
- 「保留与空间」：每个密钥保留几份（默认 10）、每个密钥的空间（默认 200 MB）、全站空间（默认 2048 MB），以及「允许上传 / 暂停上传」。暂停只拦上传，用户照常能取回和删除。
- 「最近的备份」：最近 100 份的时间、用户、大小、设备和文件名，可以勾选删除。「按用户」：占用最多的 50 个，可以删掉某个用户的全部备份。
- 「按规则清理一次」：按现在的保留份数和空间把所有用户过一遍，并清掉临时目录。
- 后台**看不到备份内容**，也不存在能解开的钥匙：备份在用户的手机上加密，服务器只存凭证的哈希。

## 在线购买：卡密放到发卡平台上卖

自己不去接微信支付和支付宝，把卡密寄放在一个发卡平台上：买家在平台上付款，平台自动把一张卡密发给他。本站只负责两件事：后台生成卡密，购买页把人领到平台上去。

**平台选的是爱发电。** 下面几条是 2026-12-17 从爱发电官方页面上读到的，以平台当时的页面为准：

- 首页：「创作者获收入的94%」「爱发电服务费 + 支付平台手续费仅 6%」；介绍页写「粉丝发电10元，创作者可以获得9.4元」。
- 官方的买家常见问题：「爱发电目前的支付方式是微信支付和支付宝支付」。
- 官方创作者指南《如何设置自动回复与自动分发》：赞助方案可以加「自动随机回复」，「不同的发电粉丝随机回复不同『行』的文本，可以用于发放『激活码』等虚拟兑换内容。都发放完就不会再发了，不会重复回复」；保存后右上角显示剩余数量，剩余为 0 时平台给创作者发私信提醒。
- 提现：官方介绍页写「可以通过 PayPal、支付宝等方式提现」。

面包多（mianbaoduo.com）没有选用：2026-12-17 查时这个域名已处于暂停解析状态（注册记录里是 client hold），网站打不开。

**要由站点所有者在爱发电上做的事**（要实名认证，只能本人做）：

1. 注册爱发电，点「成为创作者」，按它的要求完成认证。
2. 新建一个赞助方案，价格 9.9 元，名称和说明可以照下面的写。
3. 在方案里加「自动随机回复」，把后台生成的卡密**一行一个**贴进去，保存，确认右上角的剩余数量等于贴进去的行数。
4. 把这个方案的地址（方案页，或者下单页 `https://afdian.com/order/create?plan_id=…`）填进 `plan.html` 脚本顶部的 `BUY.url`，重新上传 `plan.html`。2026-12-17 已经填好并传上去，填的是 `https://ifdian.net/a/ianiit/plan`；换方案时改这一处再传一次。
5. 自己买一张试一遍：收到私信里的卡密 → 在拾光里激活 → 后台的卡密列表里这张变成「有效」。

方案说明可以这样写：

> 拾光（安卓版个人生活助手）的按月套餐：一张卡密，激活后 30 天内可以直接用拾光配套的云端模型，不用自己申请 API Key。每张卡每天最多调用 200 次（按北京时间算），用完后应用自动回到本机规则，第二天恢复。到期不会自动续费。
>
> 付款后，卡密会通过爱发电私信发给你。打开拾光 → 设置 → AI 接入 → 拾光套餐，粘贴卡密，点「激活」。卡密和激活的那台手机绑定：重装应用后用原卡密重新激活就行，换新手机也可以直接激活换绑（两次换机要隔开一段时间）。
>
> 只能在安卓版的拾光里激活，网页版和 iPhone 版没有这个入口。

**后台这边**：「AI 中转」页的「寄售发卡」一次生成一批（1 到 500 张，默认 100 张，每张激活后 30 天有效，最晚一年内激活），生成后弹层里有两个复制按钮：「复制卡密（一行一个）」得到的就是贴进「自动随机回复」的内容；「复制成完整的话」每行连激活说明一起，买家在私信里看到的就是这一行。卡密列表按「未激活」筛选，能看到还有多少张没被激活；概览里也有「未激活」一格。

**要知道的几件事**：

- 买家要有爱发电的账号，卡密在平台私信里，不在拾光的购买页上。
- 卡密的明文存在爱发电那边。这些卡每张只值 30 天、每天有调用上限，泄露的影响有限；发现不对，在后台把没激活的那批停用，再换一批。
- 平台上快发完时爱发电会发私信提醒，回到后台再生成一批贴进去。最晚激活时间到了还没卖出的卡会作废，补货时留意日期。
- 买家退款后，在卡密列表里按卡密开头搜到那张卡，停用。
- 平台出问题或者想换一家：把 `BUY.url` 清空重新上传，购买页立刻回到人工发卡；已卖出的卡密不受影响。

## 客户端协议

所有公共入口都是 POST。**套餐的三个入口不放跨域**（`Access-Control-Allow-Origin` 不设，网页调不了）：它们只有安卓应用会调，走的是原生通道。云端备份的入口仍然放开跨域（密文由页面自己 `fetch` 上传、下载）。拒绝时都是 `{ok:false, message, code?}`。

**只有激活过的那台手机能用。** 除了凭证，每个带凭证的请求还要带：

```
X-Plan-Device     设备号（激活时那一个）
X-Plan-Timestamp  秒级时间戳（和服务器相差不超过 300 秒）
X-Plan-Nonce      16–64 位十六进制随机数（15 分钟内不能重复）
X-Plan-Signature  用设备私钥对 "POST\n<路径>\n<时间戳>\n<随机数>\n<请求体的 SHA-256>" 的签名
                  （ECDSA P-256，base64 的 DER；公钥在激活时登记，私钥在手机的系统密钥库里，导不出来）
```

```
POST /api/plan/activate.php        {code, deviceId, publicKey}
  → {ok:true, token, refresh, tokenExpiresAt, expiresAt, baseUrl, textModel, visionModel, planId, dailyLimit, usedToday}
  token 是访问凭证（1 小时）、refresh 是刷新凭证（到期时间跟着卡密走，每换一次就废掉）
  → 400 设备公钥不可用，403 卡密不存在/停用/到期，409 已绑在别的设备（或密钥对不上），429 尝试太频繁，503 后台还没配置好

POST /api/plan/validate.php        Authorization: Bearer <refresh> + 上面四个头
  → 同上（一对新凭证；旧的 refresh 从此作废，再用就按冲突处理）
  → 401 凭证/签名/时间戳不对，403 卡密已停用/到期

POST /api/llm/chat/completions.php  Authorization: Bearer <access> + 上面四个头
  → OpenAI 兼容；content 里带 image_url 时换识图模型；客户端要 stream 时本站把完整结果包成一条 SSE
  → 应答头 X-Plan-Limit / X-Plan-Used / X-Plan-Remaining 是每日额度和今天已用
  → 429 {code:"limit", retryAfter} 今天的次数用完了（Retry-After 到北京时间 0 点）
  → 只转白名单里的字段：messages、temperature、top_p、max_tokens、response_format、tools、tool_choice；
    model 由本站定，stream 关掉，max_tokens 不超过后台设的上限

POST /api/llm/chat/completions.php  Authorization: Bearer <token>
  → OpenAI 兼容；content 里带 image_url 时换识图模型；客户端要 stream 时本站把完整结果包成一条 SSE

POST /api/backup/bind.php          头：X-Backup-Id、Authorization: Bearer <凭证>
  → {ok:true, vault:{created, backups, bytes, keep}}

POST /api/backup/list.php          → {ok:true, backups:[{id, createdAt, size, name, device}]}

POST /api/backup/upload.php        请求体：一段密文；头里再加 X-Backup-Upload（16 位十六进制）、X-Backup-Part（从 0 起）
  → {ok:true, received}；单段最大 4 MiB（客户端按 2 MiB 切），一次上传最多 400 段

POST /api/backup/commit.php        {upload, parts, size, sha256, fingerprint, name, device}
  → {ok:true, backup}；内容和这个用户最新的一份相同时 {ok:true, skipped:true, backup}
  → 400 长度或校验值对不上，410 上传过期，413 超过这个用户的空间，507 全站空间用完

POST /api/backup/download.php      {id} → 原始字节，头里带 X-Backup-Sha256

POST /api/backup/delete.php        {id} 或 {all:true} → {ok:true}
```

`X-Backup-Id` 和凭证都由客户端手里的备份密钥用 HKDF 派生（43 位的 base64url），服务器只存凭证的 SHA-256。编号不存在和凭证不对都回 401，外人分不出区别。每个 IP 每小时最多新建/绑定 20 次；每个保险箱 10 分钟最多 900 个请求；激活每个 IP 10 分钟失败 30 次之后回 429；转发每个凭证 10 分钟 600 次，另外每张卡每天还有 200 次（后台可改）的额度，按北京时间的自然日算，只有上游真正回了结果才计数。

凭证分两种：访问凭证（`token`）1 小时过期、只用来调模型；刷新凭证（`refresh`）只用来换新的一对，在服务器上每换一次就挪进 `plan_retired` 作废。已经作废的刷新凭证又出现，说明同一份凭证有两处在用：这一串凭证全部作废，卡上记一次「凭证冲突」（后台看得到），手机端用卡密自动重新激活（偷凭证的人没有卡密和私钥）。

密文放在 `storage/backup/v/<随机 32 位十六进制>/<UTC 时间>-<随机>.php`，文件开头一行 `<?php exit; ?>`，后面才是密文；上传中的分段在 `storage/backup/tmp/<上传编号>/`，超过一天没传完的每小时清一次。每次提交之后按「保留份数」和「空间」删最旧的，最新的一份总是留着。

## 回滚

1. 用备份的 `app/page.php` 覆盖回去（或只删掉多出来的那行 `relay.js`）。
2. 删除 `app/relay.php`、`app/backup.php`、`relay-api.php`、`assets/relay.js`、`plan.html`、`api/plan/`、`api/llm/`、`api/backup/`。
3. `storage/backup/` 整个目录删掉。`storage/app.db` 里会多出七张表（`plan_*` 五张、`backup_*` 两张），不影响原有校验；要彻底清掉可以手动 DROP。

## 本地怎么验

需要一个带 `pdo_sqlite`、`sodium`、`curl`、`openssl`、`mbstring` 的 PHP 8，以及一个假的 OpenAI 兼容上游。站点原来的 `core.php` / `admin.php` / `check.php` / `page.php` 不在仓库里，联调时按同样的函数签名写替身（`db / run / immediate / setting_get / setting_set / text / json_out / audit / bucket_* / client_ip / via_https / derived / seal / unseal / base64url / admin_gate / admin_csrf / admin_require`），用测试用的 `secret.php`，`php -S 127.0.0.1:8099 -t <站点目录>` 起服务。替身和检查脚本都是临时的，没有进仓库；每次验都要重写一份（后台用 cookie 认、用固定的 CSRF 记号；**Node 的 WebCrypto 签出来的 ECDSA 是 64 字节的裸格式，要先转成 DER 再发**，服务器只认 DER）。

应用那一侧：项目根目录建 `.env.local`，把 `VITE_PLAN_API_BASE`、`VITE_PLAN_BUY_URL`、`VITE_PLAN_MODEL_BASE`、`VITE_CLOUD_API_BASE` 指到本机，`npm run build` 后用 Playwright 把后台两页、套餐激活 → 对话经本站转发、云端备份生成密钥 → 上传 → 换一个浏览器环境输入密钥取回，各走一遍。**验完删掉 `.env.local` 再重新构建**，否则安装包会连到本机地址。

验收过的部分见项目 `AGENTS.md` 第二十五、二十六节。

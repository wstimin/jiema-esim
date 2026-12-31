# 码屿 · 服务器部署与开店指南

本版适用于一台 Linux 服务器、单个商家管理账号。前台使用兑换码（CDK）领取临时号码和查询短信，后台独立管理卡种、通道和项目。收款、发货和售后由商家处理。没有接入支付网关或自动退款。

## 1. 安装

准备一个已解析到服务器的域名、可执行 Docker 的用户、Docker Engine、支持 `up --wait` 的 Docker Compose v2 和 OpenSSL。请将压缩包上传到服务器的非公开目录，例如 /opt/mayu。不要把项目目录作为静态站点根目录。

```sh
cd /opt/mayu
unzip mayu-server.zip
sh install.sh
```

输入域名，不要带协议或路径。按服务器情况选择以下方式。

- **独立服务器**。回答 n，确保 80、443 端口空闲且防火墙已放行。Caddy 会申请 HTTPS 证书。域名若存在 AAAA 记录，请确保 IPv6 指向本机且可访问。
- **主机已有宝塔、1Panel 或 Nginx**。回答 y，在面板中为域名启用 HTTPS，强制跳转 HTTPS，反向代理到 `http://127.0.0.1:18766`。保留 Host，覆盖 X-Real-IP 为真实客户端地址，关闭缓存。参考 [Nginx 示例](deploy/nginx.conf)。此地址供宿主机访问。如果面板的代理在独立容器内，请让代理容器加入 mayu_default 网络并使用 `http://app:3000`，不要把应用端口开放给公网。
- 如 18766 已占用，修改 .env 的 LOCAL_PORT，更新面板上游地址后重新运行安装脚本。再次运行会沿用已有 .env。若需调整域名或代理方案，请先停掉原部署再改配置。

安装首次运行会生成随机管理密码和加密密钥。请保存密码，单独安全备份项目根目录下的 .env。任何拥有该文件的人都能管理网站或解密数据库中的密钥。安装包不包含 .env 或预设密码。

打开 `https://你的域名/admin` 登录。前台入口为网站根路径，健康检查为 `/health`。如果登录后又跳回登录页，请检查 HTTPS、Host 和代理缓存。首次检查可执行以下命令。

```sh
docker compose ps
docker compose logs --tail 60
curl -fsS http://127.0.0.1:18766/health
```

## 2. 配置供应商与次数卡

1. 进入「站点设置」，填写站名、联系商家（联系方式，前台点「联系商家」时显示）、购买说明（服务价格弹窗显示）和每美元折合的人民币金额。汇率需手动维护。新套餐按取号时的汇率核算，历史订单保留原记录。
2. 在「供应商管理」中添加已获授权的上游，输入密钥、设置优先级并查询余额。首次保存自动同步目录，之后约每 6 小时更新。可单独同步或批量同步全部已启用通道，报价通常缓存 60 秒。密钥仅通过服务端请求上游。
3. 「上游项目库」展示各供应商同步回来的原始名称和代码，可按供应商、关联状态、名称或代码查找，上架前可先查报价。自动同步不会上架任何新服务。进入「前台项目 → 新增项目」，填入统一名称、分类，按需上传图标。点击「添加关联」，选择多个供应商各自的服务，可分别暂停或移除。也可在上游库点击「关联项目」添加到已有项目。一家供应商的同一个代码只允许绑定一个前台项目。关闭上架开关可以先存草稿。
   - 展开「国家与地区」可指定允许国家，留空允许所有已启用国家。在「国家管理」中可按名称或代码查找、停用或调整上游国家对应关系。前台按项目与卡种的国家范围取交集。关闭项目后不再允许新领取，已取号订单可继续查询或取消。
   - 首次从 v1.1.4 升级时，已选入专用卡种且能匹配旧目录的项目会保留原启停状态及对应的供应商关联。仅同步过、未选入专用卡种的服务留在上游项目库。此前仅使用通用卡的商家，升级后需手动上架希望销售的项目。再次启动和同步不会重置设置。
4. 在「供应商管理」顶部选择新订单分配策略。默认「最低价优先」，同价时优先库存更多的通道。选择「按优先级」时，数字小的先选，相同优先级再比价。两种策略都先排除已停用、无库存、超过限价和不在卡片范围内的选项。用户指定国家时只在该地区比选。策略不改变历史订单，停用供应商不影响当前订单查询与退号。上游结果不明时不会自动换通道重复下单。
5. 在「CDK 管理 → 生成 CDK」直接创建通用卡或指定项目的专用卡，无需选择供应商。每次生成 1 至 100 张，配置会保存为卡种。通用卡覆盖所有已上架项目，专用卡只允许指定且已上架的项目。展开「有效期与国家设置」可指定国家、开启用户手选，或将永久有效改成发码或首次成功领号时起算。一天按 24 小时计，验证卡号不计时，退号不重置有效期。到期前已开始的订单仍可完成。卡种不再单独设置采购上限：手动卡种按「站点设置 → 价格区间（全局）」的手动区间采购，自动卡种按自动区间采购。
6. 生成后关闭弹窗前导出 TXT（一行一张）并安全保管，网站无法还原完整卡密。将 TXT 导入外部发卡网。后续可「按卡种发卡」并填写本批实际整卡售价。「卡种管理」可上下架和切换手选，下架只阻止继续发卡。旧版次数卡按原通道同步过的目录匹配项目和国家，原先的固定单次卡仍沿用原通道、服务和地区。
7. 外部发卡网收款、折扣和退款均由商家处理，本站不核验实收。先确认转售授权、服务与地区规则，限制在本人或获授权的验证场景。真实取号会产生费用，建议先小额核对上游实际账单。

## 3. 兑换与退号

- 前台先验证，再选项目、国家并领取。批量模式一次最多 10 张不同卡，每张可独立选择。重复输入同一张卡会查回进行中的订单。任何持卡人均可查看有效期内的最新号码和短信，请勿公开卡密。
- 每张卡同一时刻仅允许一单，取号冻结一次。收到非空验证码后核销，明确取号失败不扣次数。上游取号结果未知则转待核对，禁止重复购买。
- 领取号码后等待短信时可点击「取消并换号」：进入 10 秒缓冲（显示「正在申请…」），缓冲期内继续查询上游，收到验证码立即核销扣 1 次；10 秒仍未收到验证码则立刻释放冻结次数并用同一张卡换一个新号码（1 次卡同样支持）。旧号不再显示在前台，只记入后台订单记录（订单详情和导出 CSV 可见号码）并进入后台「待退号」队列由系统自动处理，到达 [灰熊 V2](https://grizzlysms.com/docs/activation-api-request-a-number-v2) 返回的最早取消时间后自动向上游退号；上游确认退款（ACCESS_CANCEL / STATUS_CANCEL / STATUS_REFUNDED）后结束，长期退不掉则记入成本。未到可取消时间前手动点「取消并退号」仍会被上游拒绝，次数保持冻结。
- 等待短信超时后继续核对约两分钟，未确认则保持冻结并自动向上游查询，上游确认退款后立即自动恢复；无明确结果时后台可在「CDK 管理」按尾号查找并人工点击「已确认退款」。旧版单次卡保留原服务和地区。
- 兼容供应商需支持美元计价和 getServicesList、getCountries、getPrices、getNumberV2、getStatus、setStatus、getBalance 方法。全部项目需支持无筛选报价。详见 [接口文档](https://grizzlysms.com/cn/docs)。
- 「haha 接码」通道对接 haha66.space REST API（`https://haha66.space/api/v1`，Bearer `sk-haha-...`）。同一个 Key 下按渠道钱包独立记次：目录与国家来自 `/balance` 的 `wallets[]`（international 国际随机、us 美国实卡、vip 国际尊享、country:XX 指定国家），取号时按所选渠道传 `channel`。它不提供美元报价，添加通道时须填写「每次成本（美元）」（可按渠道用「分渠道成本」覆盖，如 `us=0.35`），用于成本与利润统计。后台「囤货 CDK」填 haha 的 CDK（每行一张），系统约每 30 秒检查一次渠道余额，低于「低余额自动充值阈值」时自动调用 `/topup` 充进同一个 Key 并移除已用 CDK。取消/换号需满 60 秒，未满时自动进入待退号队列到点重试。该通道只支持手动接码（不支持自动接码和 GPT 手机验证）。

自动接码作业结束后，`/auto` 页面和后台「自动接码任务」都能导出结果，可选 CSV 表格、sub2api 数据包（`sub2api-data` v1 JSON）、CLIProxyAPI 凭证（一账号一个 `codex-<hash>-<email>-<plan>.json`，打成一个 zip 或 JSONL 文本）、cockpit-tools 账号数组（CodexAccount JSON）。每种格式都可直接下载，或按所选格式复制到剪贴板；导出只包含已成功登录且令牌可解析的账号。

## 4. 核销账本

北京时间按收码成功入账，按整卡售价分摊收入，累计舍入到分。每次采购成本使用上游返回的实际美元成本及该笔订单汇率，折算到分。自动接码中，收到验证码但 GPT 验证未通过、由用户确认取消或继续的尝试同样已扣 1 次，按同样规则分摊计入收入（订单状态 charged）；自动接码失败且未扣次时，已经产生的手机号成本记入一条零收入支出单（订单状态 cost），只计采购成本、不计次数与收入；号码成本在未确认退款前先计入，上游确认退款后自动冲回。核销利润 = 核销收入 − 采购成本 − 手工录入的其他支出。发卡网手续费和异常扣费等需要自行记入支出。未核销部分不作为收入。旧版本缺少收码时间的历史订单按领取日期估算。

可按起止日期查询，查看按天、通道、项目和地区的汇总，或导出日报 CSV。「CDK 管理」与「订单管理」可按尾号和状态检索，主列表可选每页 10、20、50 或 100 条，并按页码跳转。财务日报、项目地区汇总和支出独立分页，合计和 CSV 导出仍按完整的查询日期范围统计。前台项目、国家、价格与最近 20 笔使用记录也会在内容较多时分页。各笔订单记录实际供应商，通道改名不会改写历史订单。

## 5. 维护和备份

首次使用安装时的管理密码。登录「站点设置 → 修改密码」，输入当前密码并两次填写 16 至 128 位新密码，保存后所有管理员登录会话失效，需用新密码重新登录。

修改后数据库保存新密码的加盐校验值，重启或更新应用不影响新密码。请妥善保管新密码。.env 的 ADMIN_PASSWORD 仍是启动配置，改密后它不再作为登录密码。勿删除 .env 或更改 DATA_KEY。恢复旧数据库备份会恢复备份当时的密码状态。建议通过反代限制后台访问范围。

更新前等活动订单处理完毕，停服并备份数据库与 .env，备份文件请放在非公开目录。以下示例将数据库目录打包到当前目录。

```sh
umask 077
docker compose stop app
docker compose run --rm --no-deps -T app tar czf - -C /data . > "mayu-db-$(date +%Y%m%d-%H%M%S).tar.gz"
docker compose up -d
```

将备份和匹配的 .env 分开保管。更新时保留 .env，解压新版本后运行 `sh install.sh`。禁止使用 `docker compose down -v` 清理在用服务，该命令会删除数据卷。恢复时在干净服务器用匹配的 .env 和空数据卷还原数据库后再启动。

## 6. 正式安装包

安装包不含测试通道、测试商品或测试数据。首次安装请先配置供应商。服务器仅运行一个实例，升级前请备份 .env 和 SQLite 数据卷。自动化测试脚本只随 Git 源码提供。

## 7. 管理入口和手动更新

首次使用后台默认入口 `/admin`。打开「站点设置 → 管理登录入口」，输入一个后缀，复制预览地址后保存。当前页面会跳转并保留登录状态，旧路径和 `/admin.html` 返回 404。使用自定义地址时前台隐藏管理入口。改回 `admin` 可恢复默认入口。忘记入口时由服务器管理员在安装目录运行以下命令查看。

```sh
docker compose exec app node -e "const db=new (require('node:sqlite').DatabaseSync)('/data/mayu.sqlite',{readOnly:true});console.log('/'+db.prepare('SELECT slug FROM entrance').get().slug)"
```

后台登录时检测最新正式发布，检测结果缓存 15 分钟。在「系统更新」也可手动检测，同一服务器两次检测需间隔 10 秒。点击「立即更新」后暂停新领取，弹窗按实际阶段报告进度。系统复核版本和 SHA-256，展开更新包，备份数据库到 /data/mayu.sqlite.before-update，再切换子进程。新版本启动成功后自动刷新。启动失败会回到旧程序，数据库不会自动回滚。备份只保存最近一次，更新前仍建议另做独立备份。

在线更新仅覆盖应用程序和前台资源。使用 Docker 数据卷保存运行版本和数据，不需要挂载 Docker 管理接口。旧版 1.0.0 需先用新版安装包覆盖程序，保留 .env 和原数据卷并重新运行安装脚本。以后如果更新涉及启动器、Node、Docker、系统依赖或网关配置，也请重新安装最新版压缩包。安装脚本完成后会显示当前的管理入口。

## 8. GitHub 自动构建

- 向 [main](https://github.com/wstimin/jiema-esim) 推送后，[Actions](https://github.com/wstimin/jiema-esim/actions/workflows/release.yml) 会按 `package.json` 的主.次版本加运行序号构建（当前为 1.2.N）。构建前会校验生成的版本高于 `package.json` 的版本，否则直接失败，所以发版前请先把 `package.json` 的版本号递增。版本只写入构建产物，不回写源码，避免重复触发。失败构建可能造成版本号跳号。
- 测试和 Docker 启动检查通过后发布 [GitHub Release](https://github.com/wstimin/jiema-esim/releases/latest)。下载 [mayu-server.zip](https://github.com/wstimin/jiema-esim/releases/latest/download/mayu-server.zip) 安装。mayu-update.json 由在线更新器使用，SHA256SUMS 供下载后核验。请勿将 GitHub 自动生成的 Source code 压缩包作为安装包。
- 自动发布不会自动升级你的服务器。服务器须能访问 api.github.com、github.com 及其 Release 下载域名。仓库必须可公开读取，仓库写权限和发布权限应仅授予受信任的维护者。

## 9. 对外 API（第三方调用）

后台「API 密钥」页可生成两种密钥，密钥形如 `myk_…`，**只显示一次**，服务端只存哈希。调用时放在请求头 `Authorization: Bearer <key>`，所有接口都在 `/api/v1/` 下，返回统一为 `{"ok":true,"data":…}` 或 `{"ok":false,"error":"…","code":"…"}`。

- **客户端密钥（client）**：只作通行证，不绑定 CDK。调用自助接码 / 自动接码 / 账号工具时在请求体里带 `code`（任意自动接码 `MY-…`、手动接码或账号工具 `TK-…` CDK 都行），照常扣这张 CDK 的次数，订单/账本与网页端一致。
- **发卡网密钥（reseller）**：绑定一个卡种。发卡网按订单号来取卡，同一个 `order_no` 重复调用返回同一张卡（幂等）；优先发该卡种下未用的现卡，没有就按卡种即时生成一张。发卡网接口（`/api/v1/reseller/cards`、`/api/v1/reseller/stock`）的对接说明只在后台「API 密钥」页展示。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/me` | 密钥信息（名称、类型、有效期、调用次数，不返回绑定卡尾号） |
| GET | `/api/v1/catalog` | 项目/国家/价格目录 |
| POST | `/api/v1/redeem` | 自助接码：`{"code":"MY-…","inspect":true,"service":"…","country":"…"}`；领取传 `"claim":true` 与 `revision`，取消传 `"cancel":true` 与 `revision`（手动接码 CDK 同样走这个接口） |
| POST | `/api/v1/auto/validate` | 自动接码：校验 CDK `{"code":"MY-…"}` |
| POST | `/api/v1/auto/jobs` | 提交自动接码 `{"code":"MY-…","accounts":[{"account":"…","password":"…","secret":"…","sms_url":"…"}]}` → `job_id`、`token` |
| GET | `/api/v1/auto/jobs/{id}?token=` | 查进度 |
| POST | `/api/v1/auto/jobs/{id}/confirm` | `{"token":"…","account_id":1,"action":"continue"|"cancel"}` |
| POST | `/api/v1/auto/jobs/{id}/cancel` | `{"token":"…"}` |
| GET | `/api/v1/auto/jobs/{id}/export?token=&format=` | `format` 为 `csv`/`txt`/`sub2api`/`cpa`/`cpa-text`/`cockpit`；`content` 为 utf8 文本（`cpa` 的 zip 返回 base64） |
| POST | `/api/v1/tools/validate` | 账号工具：校验 CDK `{"code":"TK-…"}` |
| POST | `/api/v1/tools/jobs` | `{"code":"TK-…","kind":"2fa"|"change2fa"|"email"|"login","accounts":[…]}` → `job_id`、`token`；`login` 为邮箱转换格式（邮箱登录导出 sub2api/cpa）；后台关闭 CDK 收费时 `code` 可省略 |
| GET | `/api/v1/tools/jobs/{id}?token=` | 查进度；换绑邮箱未提供新邮箱接码地址时，等待验证码的账号带 `need_code:true` |
| GET | `/api/v1/tools/jobs/{id}/export?token=&format=csv|txt|sub2api|cpa|cpa-text` | 导出；`sub2api`/`cpa-text` 为 utf8 文本，`cpa` 的 zip 返回 base64 |

调用示例：

```sh
curl -s -X POST https://你的域名/api/v1/auto/validate \
  -H "Authorization: Bearer myk_xxxxxxxx" -H "Content-Type: application/json" \
  -d '{"code":"MY-XXXXXXXX"}'

curl -s -X POST https://你的域名/api/v1/auto/jobs \
  -H "Authorization: Bearer myk_xxxxxxxx" -H "Content-Type: application/json" \
  -d '{"code":"MY-XXXXXXXX","accounts":[{"account":"a@b.com","password":"pw","sms_url":"https://example.com/code"}]}'

curl -s https://你的域名/api/v1/auto/jobs/12?token=作业token -H "Authorization: Bearer myk_xxxxxxxx"

curl -s -X POST https://你的域名/api/v1/redeem \
  -H "Authorization: Bearer myk_xxxxxxxx" -H "Content-Type: application/json" \
  -d '{"code":"MY-XXXXXXXX","inspect":true,"service":"chat"}'
```

限制：每个密钥默认 120 次/分钟；客户端密钥不能调发卡接口，发卡密钥不能调客户端接口；可在后台为密钥设置有效期与 IP 白名单，停用后立即失效。请求体上限 256 KB。

账号工具的 `kind=login`（邮箱转换格式）`accounts` 字段为 `email`、`password`（必填）、`secret`（2FA 密钥或 Refresh Token，可选，账号有 2FA 密钥就要加上）、`sms_url`（可选，填了自动读码，留空则等待手动输入验证码）；导出 `format` 支持 `sub2api` / `cpa` / `cpa-text`（`cpa` 的 zip 在 v1 返回 base64），只包含登录成功且令牌可解析的账号。

前台「API 对接文档」是独立页面 `/api-doc`（导航「API 对接文档」进入），只展示客户端公开接口，不含发卡网。后台「站点设置 → 站点信息」或「API 密钥」页的开关可启用/关闭该页面，默认开启；关闭后前台隐藏导航入口，直接访问 `/api-doc` 显示「未开放」。换绑邮箱时新邮箱接码地址可选，处理到需要验证码时在进度页手动输入收到的 4 至 10 位验证码（10 分钟未输入自动失败，等待期间让出并发名额）。账号工具与自动接码的接码地址都改为可选：填了自动读码，留空或读不到码时挂起等待手动输入。后台「站点设置 → 资源与并发」可分别设置自动接码与账号工具的并发数（资源数），进度接口返回资源数、进行中、空闲、排队。后台「站点设置 → 价格区间（全局）」可分别设置手动接码与自动接码的最低价/最高价（美元，留空不限）：对所有前台项目和国家统一生效，低于下限或高于上限的上游档位不再采购；自动接码最高价留空按 0.5 美元兜底。 账号工具新增「邮箱转换格式」类型（`kind=login`）：按 `邮箱----密码----2FA密钥(可选)----接码地址(可选)` 用邮箱密码登录并换取 Codex 令牌，成功后导出 sub2api JSON、CLIProxyAPI(cpa) zip 或 cpa jsonl；需要手机号验证的账号会失败且不扣次。它与账号工具其他类型共用同一套后台「账号工具」设置（启用入口、CDK 收费、默认售价）和同一批 TK- CDK：开启 CDK 收费后成功 1 个账号扣 1 次，失败不扣次。

# 码屿 · 服务器部署与开店指南

本版适用于一台 Linux 服务器、单个商家管理账号。前台使用兑换码（CDK）领取临时号码和查询短信，后台按供应商、服务和地区定价。收款、发货和售后由商家处理。没有接入支付网关或自动退款。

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

## 2. 不花钱先跑一单

1. 后台进入「发码与订单」，选择带「模拟」标记的商品，数量填 1，点击生成。完整 CDK 只显示一次，关闭弹窗前复制。
2. 点击「查看前台」，在单个兑换中粘贴并领取。模拟通道会分配示例号码，通常经过一至两次页面刷新后显示模拟短信。也可一次粘贴最多 10 张不同 CDK，每行一张。
3. 再次提交同一张码应查询到同一笔订单。回到后台刷新查看订单。模拟商品不出现在公开价格表中，模拟订单不计入经营概览。

## 3. 正式配置

1. 在「站点设置」填写品牌、公开的购买和客服联系说明、人民币兑美元折算参数（1 美元对应多少元人民币）。初始 7.2 仅作示例，汇率需自行维护。
2. 在「供应商」选择 GrizzlySMS，填写自有 API 密钥并保存，点击测试余额。仅输入可信上游的密钥和地址。接口地址预设为灰熊官方地址。更换同一账号的密钥可用「换密钥」，不同账号请另建供应商。
3. 在「商品定价」选择通道并填写上游服务代码和数字国家代码，代码见[灰熊文档](https://grizzlysms.com/cn/docs)。国家代码为上游编号，并非国际电话区号。查询报价后填写最高采购价、加价率和最终售价。点击保存即公开上架。库存为点击「同步库存」时取得的快照，不预占号码。
4. 示例按 0.40 美元采购上限、7.2 汇率和 50% 加价率，建议售价为 4.32 元，按上限计算的毛利为 1.44 元。加价率只用于建议售价，最终保存人民币售价。毛利按已收码订单标价减上游返回的美元成本折算，未扣退款、支付手续费、税费等。请另外核对实收和上游账单。
5. 一件商品绑定一个供应商。可为不同平台新建商品，系统不会自动切换采购渠道。调价时新建商品并下架旧商品，历史 CDK 保留原定价和汇率。停用供应商会暂停该通道的新领取，已有订单继续查询。
6. 先确认上游允许你的转售方式、地区和服务范围，明确告知客户有效期和退款条件。仅用于本人或经授权的短信验证。正式商品的首次领取会请求上游并可能产生费用，请先用小额受控订单验证返回格式、收码和账单，再开始销售。
7. 站外确认收款后从「发码与订单」生成并私下交付 CDK。任何持有该码的人都可以查询有效期内的号码与短信。后台按尾号搜索，最多返回最近 200 条匹配结果。未使用的码可作废。

## 4. 上游接口与异常订单

[GrizzlySMS V2 取号](https://grizzlysms.com/docs/activation-api-request-a-number-v2)返回激活 ID、号码、采购成本、币种及时间。按结束与开始时间之差计时，缺失时按 [FAQ](https://grizzlysms.com/cn/faq) 的 20 分钟估算。不提供永久保号。到期后不再公开号码及短信，后台任务清除对应字段。

兼容供应商需提供公网 IPv4 HTTPS 域名、标准 443 端口、美元计价，并兼容下列响应。非兼容接口需在 providers.js 增加适配器。

| 方法 | 预期返回 |
| --- | --- |
| getBalance | ACCESS_BALANCE 加冒号和美元余额 |
| getPrices | 按国家编号、服务代码嵌套，含 cost 与 count |
| getNumberV2 | 支持 maxPrice，返回 activationId、phoneNumber、activationCost、currency 840 |
| getStatus | STATUS_WAIT 系列、STATUS_OK 加冒号和短信、STATUS_CANCEL |

- 明确无库存或余额不足时，CDK 保持未使用。上游超时、异常格式、币种或金额不符、取号期间服务器重启等情况会进入待核对，避免重复扣费。根据订单时间、通道和上游单号核对。只有确认无活动订单且没有扣费或已退费才恢复兑换。已取消订单由商家核实后决定另发新码或退款。
- 上游自动过期与退款以平台账单为准。本系统没有调用主动取消或自动重购。服务器在客户关闭页面后仍会轮询等待中的订单，遇到高并发请留意上游限频。
- 本版本按单实例运行，SQLite 在 Docker 卷 mayu_db 中。不要启动多个应用副本操作同一数据库。

## 5. 维护和备份

修改 .env 中的 ADMIN_PASSWORD 后执行 `docker compose up -d --force-recreate app`，使用至少 16 位随机密码。原登录会话随进程重启失效。不要修改 DATA_KEY。建议通过反代限制后台访问范围。

更新前等活动订单处理完毕，停服并备份数据库与 .env，备份文件请放在非公开目录。以下示例将数据库目录打包到当前目录。

```sh
umask 077
docker compose stop app
docker compose run --rm --no-deps -T app tar czf - -C /data . > "mayu-db-$(date +%Y%m%d-%H%M%S).tar.gz"
docker compose up -d
```

将备份和匹配的 .env 分开保管。更新时保留 .env，解压新版本后运行 `sh install.sh`。禁止使用 `docker compose down -v` 清理在用服务，该命令会删除数据卷。恢复时在干净服务器用匹配的 .env 和空数据卷还原数据库后再启动。

## 6. 测试范围

使用 Node.js 24 执行 `npm test`，覆盖模拟接口、重复兑换、订单状态、权限和持久化。可选网页回归脚本为 `node test/ui.mjs`，需另备 Playwright 和 Edge。测试使用临时库与虚拟数据，未验证真实密钥、短信、扣费、生产服务器 Docker 环境和证书。
## 7. 管理入口和手动更新

首次使用后台默认入口 `/admin`。打开「站点设置 → 管理登录入口」，输入一个后缀，复制预览地址后保存。当前页面会跳转并保留登录状态，旧路径和 `/admin.html` 返回 404。使用自定义地址时前台隐藏管理入口。改回 `admin` 可恢复默认入口。忘记入口时由服务器管理员在安装目录运行以下命令查看。

```sh
docker compose exec app node -e "const db=new (require('node:sqlite').DatabaseSync)('/data/mayu.sqlite',{readOnly:true});console.log('/'+db.prepare('SELECT slug FROM entrance').get().slug)"
```

后台登录时检测最新正式发布，检测结果缓存 15 分钟。在「系统更新」也可手动检测，同一服务器两次检测需间隔 10 秒。点击「立即更新」后暂停新领取，弹窗按实际阶段报告进度。系统复核版本和 SHA-256，展开更新包，备份数据库到 /data/mayu.sqlite.before-update，再切换子进程。新版本启动成功后自动刷新。启动失败会回到旧程序，数据库不会自动回滚。备份只保存最近一次，更新前仍建议另做独立备份。

在线更新仅覆盖应用程序和前台资源。使用独立的 Docker 数据卷保存运行版本和数据，不需要挂载 Docker 管理接口。旧版 1.0.0 需先用新版安装包覆盖程序，保留 .env 和原数据卷并重新运行安装脚本。以后如果更新涉及启动器、Node、Docker、系统依赖或网关配置，也请重新安装最新版压缩包。安装脚本提示的 /admin 仅为初始默认值。

## 8. GitHub 自动构建

- 向 [main](https://github.com/wstimin/jiema-esim) 推送后，[Actions](https://github.com/wstimin/jiema-esim/actions/workflows/release.yml) 会按运行序号构建 1.1.N。版本写入构建产物，不自动回写源码，避免重复触发。失败构建可能造成版本号跳号。
- 测试和 Docker 启动检查通过后发布 [GitHub Release](https://github.com/wstimin/jiema-esim/releases/latest)。下载 [mayu-server.zip](https://github.com/wstimin/jiema-esim/releases/latest/download/mayu-server.zip) 安装。mayu-update.json 由在线更新器使用，SHA256SUMS 供下载后核验。请勿将 GitHub 自动生成的 Source code 压缩包作为安装包。
- 自动发布不会自动升级你的服务器。服务器须能访问 api.github.com、github.com 及其 Release 下载域名。仓库必须可公开读取，仓库写权限和发布权限应仅授予受信任的维护者。

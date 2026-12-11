# 后台手动授予订阅

更新：2026-12-11。原有 Komodo／NAS 管理命令继续可用；新增 [Element Plus 管理后台](ADMIN.md)，可通过独立鉴权页面管理用户、授权设备及手动订阅。页面当前仅本地实现，尚未部署。收款保持关闭。

## 行为

- 先让用户注册账户，再以邮箱精确查询、授予或撤销；不能凭邮箱隐式创建账户。只返回账户摘要和授予记录，不返回密码摘要、会话或恢复密钥。
- 支持月付／年付形式的一整自然月／年，起点默认当前 UTC，也可明确指定未来一年内的 UTC 起点。连续授予沿用原扣费日，1 月 31 日 → 2 月末 → 3 月 31 日；不接受历史补单、不允许与已有有效覆盖重叠。
- `countsForFallback` 必须明确填写。赠送／测试建议 `false`：到期回到原权益，不因此获得永久回退资格。明确设 `true` 才将该段计入回退资格：完整年期立即具备资格，连续 12 个自然月也具备资格，仍由真实正式版本目录确定回退版本。试用不计入。
- 手动授予使用独立台账，不生成付款、金额、订单、支付回执或退款。授予不会开启收款、自动续订或扣款。未决订单存在时拒绝新授予；授予变更后旧报价需重新核对。
- 唯一 `requestId` 用于幂等：结果不确定时用原编号和原内容重试；不能换编号反复赠送。相同编号内容不同会拒绝，撤销后重试原授予也不会重新激活。
- 操作人、原因、创建／撤销时间留存，撤销保留原记录，只撤销指定赠送段，保留其他付款账期与试用。有效设备的签名修订递增；设备联网刷新后取得新状态，已签发离线租约不会被远程瞬间抹除，最长仍为原 30 天边界。

## 访问边界

服务容器设置 `LAUNCHPAD_OPERATOR_ENABLED=1` 时，在私有数据目录创建 `operator.sock`，权限为 600。它只使用 Unix socket，不监听额外 TCP 端口；普通用户 `/v1/...` API 不存在管理／任意签发接口。关闭服务时清理此通道，遇到同名普通文件或错误归属会保留并拒绝启动。

管理命令应在用户已登录的 Komodo NAS 终端执行，仅访问本 Stack。Komodo 管理权限是此阶段的授权边界；JSON 中 `operator` 是审计备注，不能代替 Komodo 身份认证。不要把 socket／数据卷转发到公网或挂给不受信任容器，也不要在共享聊天粘贴真实账户数据。

## 命令

查询（先把示例邮箱改为已注册邮箱）：

```sh
printf '%s' '{"email":"user@example.com"}' | docker exec -i launchpad-licensing-staging-licensing-1 node licensing-service/operator.mjs inspect --data-dir /data
```

赠送一个自然月，不计入永久回退：

```sh
printf '%s' '{"email":"user@example.com","requestId":"manual-20261206-01","plan":"monthly","countsForFallback":false,"operator":"moyuu","reason":"赠送体验一个月"}' | docker exec -i launchpad-licensing-staging-licensing-1 node licensing-service/operator.mjs grant --data-dir /data
```

年期用 `"plan":"annual"`。需要预约起点时增加如 `"startsAt":"2027-01-01T00:00:00.000Z"`，时间区间以实际服务时钟为准。每次新授予用新的稳定编号，重试同一授予沿用原编号。输出的 `grant.id` 用于撤销：

```sh
printf '%s' '{"email":"user@example.com","grantId":"grant_替换成查询返回的真实编号","operator":"moyuu","reason":"体验结束，撤销本次赠送"}' | docker exec -i launchpad-licensing-staging-licensing-1 node licensing-service/operator.mjs revoke --data-dir /data
```

## 迁移与当前限制

数据库 schema 5 新增 `manual_subscriptions`，schema 1–4 可增量迁移；保留账户、会话、设备、账期和回执。升级前必须备份；schema 4 的旧镜像不能直接读取 schema 5，回滚须用匹配版本核对备份及升级后的新增记录，不能简单改回镜像并丢掉新数据。

2026-12-06 已启用独立预发布签发身份，更新后的客户端和控制端可在有效赠送订阅内使用当前 Beta 的 Pro。先前公钥为空、仅开放账户的阶段限制已替代；原开发密钥未加入客户端。后台授予后刷新账户会自动尝试激活并同步已连接电脑，仍需实际设备安装验收，收款不开放。详见 [Pro 激活](PRO-ACTIVATION.md)。

7 项专项覆盖幂等、月末、12 月资格、赠送到期、撤销／签名修订、付款记录保留、错误／重叠输入、私有管理通道、旧 schema 迁移及备份恢复。普通 API 拒绝管理方法另有 HTTP 回归覆盖。

## NAS 实际验收

2026-12-06 已部署 schema 5 和管理命令，私有 socket 权限 600、配置／原表计数与升级前快照保持、完整性及代理检查均通过。真实管理通道执行只读查询并正确返回账户不存在，没有替用户创建账户或授予订阅。数据库备份、镜像和迁移结果见 [NAS 部署记录](NAS-DEPLOYMENT.md)。

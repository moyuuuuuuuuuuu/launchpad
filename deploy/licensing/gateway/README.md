# 启动台共用网关

此配置用于已经运行 MySQL 授权服务和管理后台的部署。保留原来的本机监听与独立 edge 模式可供旧安装使用。新增监听默认关闭，必须同时设置 LAUNCHPAD_GATEWAY_BIND 和 LAUNCHPAD_GATEWAY_PEER，两个值须为不同的私网 IPv4 地址。授权接口只接受指定代理的连接、与 HTTPS issuer 匹配的 Host 和单个有效客户端 IP。管理通道继续使用 127.0.0.1:7195。

## 部署

1. 在确认网段未占用后创建外部内部网络 `docker network create --internal --subnet 172.30.235.16/29 launchpad-gateway-v2`。公共 Nginx 使用 172.30.235.18，授权和后台共享 172.30.235.19 的网络命名空间。禁止在此网络加入其他业务，不能把管理通道映射到宿主机。
2. 为原有授权镜像加入本次 HTTP 与启动文件并更新完整性清单，或正常构建完整的已验证授权包。保持原数据库、应用密钥、配置和数据卷。管理后台镜像须支持 HOST 与 TRUST_PROXY。
3. 对仓库的独立 MySQL 示例，在 compose.staging.yaml、compose.management.yaml 之后加载 compose.gateway.yaml。旧基础文件仍须提供其插值变量，含 LAUNCHPAD_EDGE_IMAGE。最终配置通过 !reset 移除 edge 服务和旧端口。使用支持该语法的 Docker Compose 并检查合并后的服务列表及网络。共享数据库部署应沿用已有专用 Compose 和数据库网络，保留其数据库连接配置，在最后一层合并本配置，避免加载独立 MySQL 服务。
4. 公共 Nginx 配置见本目录两个站点文件。按部署环境核对域名和允许的隧道来源地址，保留拒绝其他来源的规则。cloudflared 和公共网关在本次部署中通过 NAS 回环端口连接。代理重写客户端地址，不透传请求自行提供的转发链。授权和后台分别限制请求体为 16 KiB 与 24 MiB。只有后台与授权进程共享内部命名空间。
5. 生产切换须排空活动请求，避免两个实例同时持有数据目录锁。切换健康后，在网关容器内运行 verify.sh，检查输出的公开元数据是否仍与切换前一致。再验证公网登录保护、拒绝未授权 Origin、路由标记及管理通道仅本机可达。保留回退镜像与原配置，验证成功再移除旧代理。

## 验证

在独立网络的测试容器里设 LAUNCHPAD_ISOLATED_GATEWAY_TEST=1，使用 Node 24 执行 `node --test licensing-service/test/private-gateway.test.mjs`。数据库回归使用项目专属测试库。GitHub 中的启动台连接检查仍为只读，不向 NAS 推送新镜像。

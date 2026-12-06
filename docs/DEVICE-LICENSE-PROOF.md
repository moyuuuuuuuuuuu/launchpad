# 原生设备身份与授权恢复证明

- 更新日期：2026-12-05
- 状态：已完成原生身份、电脑恢复证明及隔离联调；后续已补 [Pro 设备会话与逐次签名](PRO-DEVICE-SESSIONS.md)。在线账户界面与真机安全存储验收继续开发。
- 相关：[中心授权服务](LICENSING-SERVICE.md)、[开发与上线清单](DEVELOPMENT-ROADMAP.md)。

## 1. 设备身份

每台控制设备使用独立 P-256 密钥，公钥规范 JSON 的 SHA-256 构成 `d_<64位摘要>`。身份不来自用户可填写或随配置导出的随机字符串。

- Android 使用独立 Keystore 别名 `launchpad-license-device-v1`，通过系统密钥签名，桥接口只返回公钥和签名。此别名独立于原有配置加密密钥，不替换应用签名、配对凭据或已有配置。[Android Keystore 官方说明](https://developer.android.com/privacy-and-security/keystore)介绍其密钥使用边界。
- iOS 使用独立 Keychain EC 密钥，限制为 `WhenUnlockedThisDeviceOnly`，仅导出公钥，不提供导出私钥接口。该访问属性限制解锁时使用并且不迁移到新设备，见 [Apple 属性说明](https://developer.apple.com/documentation/security/ksecattraccessiblewhenunlockedthisdeviceonly)。没有声称所有设备都使用 Secure Enclave。
- 密钥无法读取时保留原记录并报告失败，不静默删除、重新生成或清空配置。Android 卸载 / 清数据、iOS 换机等导致密钥变化后，须通过账户释放旧席位再激活新身份。
- 密钥只在需要时创建。演示模式不读取真实身份；iOS 集成测试入口拒绝访问生产身份；原生跨后台的排队请求失效。

原生 `licenseIdentity` 只支持读取公开身份与签名预定义的授权挑战，不提供任意消息签名。挑战校验用途、字段、设备、公钥对应标识、账户 / 配对格式、签名期限及服务身份类型。私钥和完整凭据不写入普通工作区备份。

## 2. 电脑端恢复流程

1. 配对后读取 `/api/license`；新控制端声明 `deviceProofSupported` 和 `licenseDeviceProof` 能力。
2. 原生端读取自己的安全身份；界面校验公钥摘要与设备 ID 一致。
3. `POST /api/license/challenge` 提交公钥、待恢复凭据，可附账户迁移前的签名撤销。
4. 电脑返回 5 分钟一次性挑战，绑定电脑 ID、配对 ID、设备 ID、随机数及**本次凭据组合摘要**。同配对最多 4 个待处理挑战，进程总计最多 256 个。
5. 界面核对当前电脑、配对和凭据摘要，再让原生密钥签名；切换电脑、连接变化、挑战被篡改时不继续激活。
6. `POST /api/license` 提交凭据、设备 ID、挑战编号和签名。电脑验签、消费挑战后才恢复授权；不接受仅携带 lp2 凭据和可复制 ID 的激活。
7. 原电脑的旧随机 ID 可在有效设备证明后迁移到新身份，已有安全设备 ID 不能直接换成另一台设备。账户迁移先保存签名撤销，再保存新账户更高修订；中途失败保留已确认的撤销，可重新取得挑战恢复。

挑战不写盘；进程重启、配对撤销或超过尝试上限后失效。已保存凭据仍保留，但旧挑战和旧请求不能重放。绑定由电脑当前配对确定，其他配对不能消费挑战。

协议共用 `agent/device-proof.mjs`，中心服务不维护另一种公钥摘要或签名格式。签名字节为 `launchpad-license-device/v1\n` 加键排序 JSON；Java 平台的 DER 签名转为固定 64 字节 P1363，Swift 使用系统 Security 签名并通过 CryptoKit 转换。

## 3. 当前边界与下一步

本节原先仅覆盖激活 / 恢复时的私钥证明，后续已由 [Pro 设备会话与逐次签名](PRO-DEVICE-SESSIONS.md)覆盖正常客户端的新 Pro 请求。

- 现有配对 token 仍按原方式访问日常免费控制；已绑定 lp2 的 Pro 状态读取和新增 / 继续后台操作现在要求短会话及逐次签名。已验证仅复制配对配置或公开会话编号不能借用缓存权益，重放和修改请求也会被拒绝。
- 中心账户登录、席位管理、主动试用与自动刷新还未接到正式界面；浏览器或旧原生端恢复 lp2 会提示更新，不退回随机 ID。
- 局域网传输加密仍待完成，不能把本次签名挑战当作全链路加密或防止局域网 token 窃取的替代。
- 未做硬件远程认证；修改过的客户端可生成新的软件密钥，不保证识别同一物理设备的所有重装 / 修改行为。
- Android 真机 Keystore 持久化、锁屏、覆盖升级，iOS Keychain 真机与完整 SDK 构建仍需验收。本轮没有安装新 App、改应用签名或清理原数据。

设备会话已首轮实现；生产账户闭环、真机存储与传输问题仍是公开收费前的门槛，不能据此开始收款。

## 4. 验证

- 5 项电脑端证明测试通过：精确凭据绑定、其他配对隔离、过期 / 容量 / 撤销、旧身份迁移、账户迁移和重启拒绝未完成挑战。
- 授权界面共 14 项通过，新增安全身份恢复、伪造摘要 / 配对拒绝、切换电脑取消和旧原生端阻止降级。
- 中心签发 + 真实本机 HTTP 电脑端完成隔离联调：模拟可信付款 → 激活 → 退款降权 → 拒绝旧修订 → 解绑 → 账户迁移试用。支付和系统控制均不是实际生产操作。
- 原生跨语言验证：12 份 Java JDK 签名经 Android 共用 DER 转换器转换、2 份 Swift Security 签名，全部被 Node 协议验证；同时检查非法 DER 和挑战拒绝。测试使用临时非持久密钥，不访问真实设备 Keychain / Keystore，Java JDK 结果不能替代 Android 真机验收。
- Android Java 编译、iOS 核心 8 组及应用 Swift 语法解析通过；没有声称完成完整 iOS SDK 构建。

命令：

```sh
node --test agent/test/device-proof.test.mjs
node tests/ui/licensing.cjs
# 需要本机已验证的 JDK 与 Apple Command Line Tools 环境变量：
node tests/native/license-proof.mjs
```

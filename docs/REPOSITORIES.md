# 启动台的代码范围与验证

公开仓库包含官网和客户端，运行客户端、构建各平台安装包和验证局域网功能都不需要克隆私有仓库。

| 目录 | 内容 |
| --- | --- |
| site | 官网和下载入口，沿用 GitHub Pages |
| desktop、agent | Windows 与 macOS 桌面程序、本机控制服务 |
| android、ios | 两个平台的原生工程 |
| web | 客户端共享界面、协议和本地交互 |
| tests | 客户端、原生桥接和界面回归 |

## 客户端验证

使用 Node 24，在仓库根目录运行以下命令。

```bash
npm ci --prefix agent --ignore-scripts
npm ci --prefix tests/ui --ignore-scripts
npm test --prefix agent
npm test --prefix tests/ui
npm run test:site --prefix tests/ui
npm run test:pro --prefix tests/ui
```

授权与版本目录的生产签发流程在服务端维护。客户端保留验证逻辑、设备身份证明和本地配对能力。测试目录使用内存生成的临时密钥构造样本，桌面安装包不包含测试目录。

## 服务端边界

授权、订阅、支付处理、管理后台、邮件接入和部署工具由维护者在独立私有仓库维护。旧记录中引用的服务端目录属于拆分前的布局。历史版本仅供核对，不能代表当前生产配置。

维护者在同一个父目录分别克隆 launchpad 和 launchpad-server 后，可以按服务端 README 执行跨仓测试。修改双方共用的账号或版本协议时，应同时核对两端的兼容性。

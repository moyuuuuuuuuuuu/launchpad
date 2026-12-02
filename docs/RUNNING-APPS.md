# 运行中应用

首页“已添加的应用”右侧新增“运行中应用”入口。页面显示当前电脑实际运行的桌面应用及图标，不要求事先把应用添加到启动台，也不采集窗口截图。

## 操作

| 布局 | 浏览 | 退出应用 | 最小化 |
| --- | --- | --- | --- |
| 层叠 | 左右拖动，松手居中；也可用方向按钮或左右方向键 | 上滑 | 下滑 |
| 平铺 | 页面上下滚动 | 左滑 | 右滑 |

点击卡片切换到应用；已最小化的应用保留卡片，点击恢复到前台。卡片右上角也有最小化与退出按钮。布局偏好自动保存。

退出发送正常的退出/关闭请求。应用需要保存、拒绝退出或继续驻留后台时，不会强制终止进程；界面显示真实结果并继续刷新。Finder、Windows 外壳、启动台自身等受保护应用不提供远程退出。

Mac 最小化和恢复窗口使用辅助功能接口。权限不足时，操作会提示在电脑控制端检查权限；不会自动修改系统授权。全屏窗口或没有可操作窗口的应用可能无法最小化。Windows 使用当前用户桌面的应用窗口，受权限限制的进程和旧式 ApplicationFrameHost 托管窗口可能不出现在列表中。

## 实现与集成

- `agent/running-apps.mjs`：配对后的应用控制服务。使用进程启动时间、PID、路径生成不透明 ID，每次操作重新核对身份，避免 PID 被新进程复用后操作错误应用。
- `agent/running-platform.mjs`、`agent/tasks-windows.ps1`、`agent/native/tasks-mac.h`：独立平台实现。Mac 只在共享 helper 主入口增加命令分发，保留声音、剪贴板、应用切换和 AV 组件。
- `web/running-apps.js`、`web/running-apps.css`：页面、两种布局和手势。切换电脑会丢弃旧请求的 UI 结果；拖动时暂停自动更新，防止列表刷新打断手势。
- `GET /api/running-apps`：返回应用列表和窗口操作能力。
- `POST /api/running-apps/action`：`{appId, action}`，action 为 `activate`、`minimize`、`quit`。不接受客户端指定的进程路径或任意系统命令。

电脑端与网页/平板端需同时更新。Mac 交付前沿用现有构建与稳定签名流程重新编译 `mac-control`；本轮验证产物位于 `work/running-apps-checks/`，未替换已安装程序或其他会话的构建产物。

## 验证

常规回归：`npm test --prefix agent`、`npm test --prefix tests/ui`。新增检查覆盖配对鉴权、失效 ID、受保护进程、并发操作、权限提示、退出未完成保留卡片、两种布局手势、最小化恢复及电脑切换期间的异步响应隔离。

Mac 显式原生验证：将 `agent/test/fixtures/task-app.m` 编译为测试 app，并将当前 helper 编译到 `work/running-apps-checks/mac-control`，再执行 `node agent/test/mac-running-smoke.mjs`。仅允许操作脚本创建的测试进程。

整页原生联调：`./desktop/node_modules/.bin/electron tests/ui/running-native.cjs`。同样只控制独立测试应用，通过真实配对 HTTP 接口读取列表、切换与退出，并检查桌面/手机宽度布局。

## 其他会话兼容检查

本轮继续使用文件传输会话新增的 File Hub、电脑端界面，以及音视频会话新增的 AV bridge。未改动电脑端面板、IPC、AV 驱动、系统扩展、稳定签名或安装流程。受保护共享文件在开始和结束时按 SHA-256 核对，记录位于 `work/running-apps-checks/other-session-baseline.json`。

核对期间检测到 `agent/av-service.mjs`、`web/av-sharing.js`、`web/av-transport.js` 的并发更新；本轮未写入这三个文件，保留了最新内容后重新运行回归。其他纳入核对的共享文件与开始时一致。

## 本轮结果

- Agent：69 项，68 通过、1 项 Windows 专用检查跳过。
- 网页/模拟 native 原有 UI、电脑端文件页面与新增应用管理检查通过。
- 真实 Chromium 触摸验证过两种布局的手势；整页真实 HTTP 配对联调通过。
- Mac 原生测试应用的列表、激活、正常退出、拒绝退出保留状态通过；arm64 / x86_64 helper 编译通过。
- 本机独立测试 helper 尚无辅助功能权限，已验证最小化被明确拒绝的分支；实际最小化成功仍需有权限的控制端验收。Windows 尚未进行真机验收。
- 未打包、发布、覆盖安装或更改签名。测试窗口均由测试脚本创建并清理。

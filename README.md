# CodeBuddy 积分余额 & WorkBuddy 签到（Orca 插件）

![CodeBuddy 积分余额封面](assets/cover.png)

在 Orca 桌面端左下角状态栏（原生“剩余”用量区域旁）显示腾讯 CodeBuddy 账户积分余额，并内置 **WorkBuddy 每日自动/手动签到**，支持 **Windows** 与 **Ubuntu** 自动读取本地登录凭证。

## 功能特性

- **左下角紧凑展示**：默认显示 `CB: 2072.83`，位于原生用量区域旁，支持低余额自动变黄 / 变红。
- **点击即刷新**：点击状态栏余额或执行命令 `刷新 CodeBuddy 积分余额` 立即拉取最新余额，内置并发去重。
- **WorkBuddy 每日自动 / 手动签到**：
  - 按**北京时间（UTC+8）0 点**判定跨天，避免跨时区或 UTC 服务器漏签。
  - 开启自动签到时：启动或跨天后自动检查并领取「Buddy 加油站」每日积分，成功后自动刷新余额并发送系统桌面通知（可在设置中关闭）。
  - 未签到时：在余额旁自动显示 **`CB签到`** 按钮，点击一键手动签到（弹出 Orca 应用内 Toast 提示），**签完自动隐藏**不占空间；也可随时在命令面板执行 `WorkBuddy 立即签到`。
  - 鼠标悬停余额项可查看今日签到状态、连签天数、账号名与上次更新时间。
- **跨平台自动读凭证**（只读不写，Token 不落盘、不写日志）：
  - **Windows**：`%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\Tencent-Cloud.coding-copilot.info`（自动兜底 `os.homedir() + \AppData\Local\...` 与 `workbuddy-desktop.info`）
  - **Ubuntu / Linux**：`$XDG_DATA_HOME/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info`（默认 `~/.local/share/...`，同样兜底 `workbuddy-desktop.info`）
- **可配置设置项**（在 Orca `Settings → Plugins → CodeBuddy 积分余额` 修改，即时生效）：
  - `refreshIntervalSeconds`：自动刷新间隔（默认 `60` 秒，范围 `15`–`3600`）
  - `warningThreshold`：黄色警告阈值（默认 `100`，设为 `0` 关闭）
  - `dangerThreshold`：红色告警阈值（默认 `20`，设为 `0` 关闭）
  - `labelPrefix`：状态栏前缀文案（默认 `CB:`，可改为 `积分:` 或留空）
  - `autoCheckin`：是否启用 WorkBuddy 每日自动签到（默认开启）
  - `notifyOnCheckin`：自动签到成功后是否发送系统桌面通知（默认开启）
  - `authFilePath`：可选自定义凭证文件路径（留空自动探测，支持 `~` 与 WSL 路径）

## 安装方式（Windows 与 Ubuntu 通用）

确保 Orca 版本 `>= 1.4.300` 且已在 `Settings → Plugins` 开启插件系统（或运行 `orca plugin system on`）。

### 1. 从 GitHub 直接安装（推荐）

```bash
# 首次运行会展示权限清单与授权指纹（approval_required）
orca plugin install ming-log/codebuddy-credits@v0.2.1

# 确认权限无误后，带上 Orca 输出的指纹完成安装：
orca plugin install ming-log/codebuddy-credits@v0.2.1 --approve <fingerprint>
```

### 2. 通过 Orca 社区插件市场安装

在 Orca 的 **Settings → Plugins → Add marketplace** 中添加社区市场 `https://github.com/stablyai/orca-community-plugins.git`（Ref: `main`），搜索 `CodeBuddy 积分余额` 即可一键安装与升级。

### 3. 从本地目录安装

```bash
orca plugin install /path/to/codebuddy-credits
# 按提示带上 --approve <fingerprint> 完成授权安装
```

## 常用验证与排障命令

```bash
# 校验插件清单与 Host API 用法
orca plugin validate /path/to/codebuddy-credits --json

# 运行单元测试
orca plugin test /path/to/codebuddy-credits --json

# 查看插件运行日志
orca plugin logs local.codebuddy-credits
```

若状态栏显示 `CB: --`，可将鼠标悬停在状态栏项上查看具体原因：
1. 确认已在对应系统的 CodeBuddy / WorkBuddy 中登录，凭证文件存在；
2. 若在 Windows 上仅在 WSL 内登录了 CodeBuddy，可在插件设置 `authFilePath` 中填写类似 `\\wsl.localhost\Ubuntu\home\<user>\.local\share\CodeBuddyExtension\Data\Public\auth\Tencent-Cloud.coding-copilot.info` 的路径。

# CodeBuddy 积分余额（Orca 插件）

在 Orca 桌面端左下角状态栏（原生“剩余”用量区域旁）显示腾讯 CodeBuddy 账户积分余额，支持 **Windows** 与 **Ubuntu** 自动读取本地登录凭证、定时后台刷新、点击手动刷新和低余额告警变色。

## 功能特性

- **左下角紧凑展示**：默认显示 `CB: 2077.83`，位于原生用量区域旁。
- **点击即刷新**：点击状态栏项或执行命令面板中的 `刷新 CodeBuddy 积分余额` 立即拉取最新余额，内置并发去重。
- **跨平台自动读凭证**（只读不写，Token 不落盘、不写日志）：
  - **Windows**：`%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\Tencent-Cloud.coding-copilot.info`（自动兜底 `os.homedir() + \AppData\Local\...`）
  - **Ubuntu / Linux**：`$XDG_DATA_HOME/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info`（默认 `~/.local/share/...`）
- **可配置设置项**（在 Orca `Settings → Plugins → CodeBuddy 积分余额` 修改，即时生效）：
  - `refreshIntervalSeconds`：自动刷新间隔（默认 `60` 秒，范围 `15`–`3600`）
  - `warningThreshold`：黄色警告阈值（默认 `100`，设为 `0` 关闭）
  - `dangerThreshold`：红色告警阈值（默认 `20`，设为 `0` 关闭）
  - `labelPrefix`：状态栏前缀文案（默认 `CB:`，可改为 `积分:` 或留空）
  - `authFilePath`：可选自定义凭证文件路径（留空自动探测，支持 `~` 与 WSL 路径）
- **缓存与优雅降级**：上次成功余额保存在插件私有存储中，重启即刻显示；网络异常时保留上次余额并在悬停提示中显示失败原因。

## 安装方式（Windows 与 Ubuntu 通用）

确保 Orca 版本 `>= 1.4.300` 且已在 `Settings → Plugins` 开启插件系统（或运行 `orca plugin system on`）。

### 1. 从 GitHub 直接安装（推荐）

```bash
# 首次运行会展示权限清单与授权指纹（approval_required）
orca plugin install ming-log/codebuddy-credits@v0.1.0

# 确认权限无误后，带上 Orca 输出的指纹完成安装：
orca plugin install ming-log/codebuddy-credits@v0.1.0 --approve <fingerprint>
```

### 2. 通过 Orca 社区插件市场安装

在 Orca 的 **Settings → Plugins → Add marketplace** 中添加社区市场 `https://github.com/stablyai/orca-community-plugins.git`（Ref: `main`），收录完成后搜索 `CodeBuddy 积分余额` 即可一键安装。

### 3. 从本地目录安装

```bash
# 先查看插件声明与授权指纹（首次会返回 approval_required 及完整命令）
orca plugin install /path/to/codebuddy-credits

# 确认权限无误后，按 Orca 输出的指纹执行授权安装：
orca plugin install /path/to/codebuddy-credits --approve <fingerprint>
```

### 4. 开发模式加载（修改代码即时热重载）

```bash
orca plugin dev load /path/to/codebuddy-credits
# 按提示确认指纹后：
orca plugin dev load /path/to/codebuddy-credits --approve <fingerprint>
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
1. 确认已在对应系统的 CodeBuddy 扩展或 CLI 中登录，凭证文件存在；
2. 若在 Windows 上仅在 WSL 内登录了 CodeBuddy，可在插件设置 `authFilePath` 中填写类似 `\\wsl.localhost\Ubuntu\home\<user>\.local\share\CodeBuddyExtension\Data\Public\auth\Tencent-Cloud.coding-copilot.info` 的路径。

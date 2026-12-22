# CodeBuddy 积分余额 & WorkBuddy 签到（非官方 Orca 插件）

![CodeBuddy 积分余额封面](assets/cover.png)

这是独立维护的非官方社区插件，与腾讯、CodeBuddy 和 WorkBuddy 无隶属或授权关系。

在 Orca 状态栏显示当前 CodeBuddy 账户积分余额，并在右侧栏管理多个 CodeBuddy CLI 账号。支持 **Windows** 与 **Ubuntu**，已保存账号可在 Orca 运行期间自动签到和续期。

## 功能特性

- **左下角余额**：默认显示 `CBC[账号名]: 2072.83`，支持低余额自动变黄 / 变红。点击余额直接打开右侧栏的 **CodeBuddy 账号管理**。
- **多账号管理**：右侧栏的 **CodeBuddy 账号** 面板可保存当前账号、导入凭证、切换 CLI 账号，并设置账号别名、分组和备注，分别查看余额、签到状态、连续签到天数和有效期。
- **积分套餐明细与到期排序**：展示付费、赠送和体验套餐的剩余额度与到期时间，支持按即将到期优先、余额、连续签到或分组排序，并高亮 7 天内到期的套餐。套餐明细默认每 30 分钟刷新一次，手动刷新立即更新。
- **每日自动 / 手动签到**：
  - 按**北京时间（UTC+8）0 点**判定跨天，避免跨时区或 UTC 服务器漏签。
  - 开启自动签到后，插件启动或跨天时检查当前账号和所有已保存账号，分别领取「Buddy 加油站」每日积分。
  - 在账号管理面板可以给未签到的账号手动签到；命令面板的 `WorkBuddy 立即签到` 为当前 CLI 账号签到。
  - 鼠标悬停余额项可查看今日签到状态、连签天数、账号名与上次更新时间。
- **凭证自动续期**：已保存的国内版 CLI 账号每 24 小时续期一次，临近到期或访问凭证被拒绝时也会尝试续期。Orca 使用插件专属加密存储保存每次续期返回的新凭证。当前账号续期成功时同步到 CLI 凭证文件。
- **跨平台凭证路径**：
  - 登录凭证仅发送至 `www.codebuddy.cn`、`codebuddy.cn`、`www.workbuddy.cn` 或 `www.workbuddy.ai` 的 HTTPS 接口。请求拒绝重定向。
  - **Windows**：`%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\Tencent-Cloud.coding-copilot.info`（自动兜底 `os.homedir() + \AppData\Local\...` 与 `workbuddy-desktop.info`）
  - **Ubuntu / Linux**：`$XDG_DATA_HOME/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info`（默认 `~/.local/share/...`，同样兜底 `workbuddy-desktop.info`）
- **可配置设置项**（在 Orca `Settings → Plugins → CodeBuddy 积分余额` 修改，即时生效）：
  - `refreshIntervalSeconds`：自动刷新间隔（默认 `60` 秒，范围 `15`–`3600`）
  - `warningThreshold`：黄色警告阈值（默认 `100`，设为 `0` 关闭）
  - `dangerThreshold`：红色告警阈值（默认 `20`，设为 `0` 关闭）
  - `labelPrefix`：状态栏标签（默认 `CBC:`，旧默认 `CB:` 自动转为 `CBC:`，留空仅显示积分）
  - `autoCheckin`：是否启用 WorkBuddy 每日自动签到（默认开启）
  - `autoRenew`：是否自动续期已保存的国内版 CLI 账号（默认开启）
  - `notifyOnCheckin`：自动签到成功后是否发送系统桌面通知（默认开启）
  - `authFilePath`：可选自定义凭证文件路径（留空自动探测，支持 `~` 与 WSL 路径）

## 添加和切换账号

1. 在终端登录 `codebuddy`，点击 Orca 状态栏的余额，进入 **CodeBuddy 账号管理**，点击 **保存当前账号**。
2. 登录下一个账号后重复保存。每次插件启动时会自动扫描 `~/.codebuddy-credits/profiles/*/Tencent-Cloud.coding-copilot.info` 并导入可识别的历史备份。
3. 先退出所有 CodeBuddy CLI 会话，再点击目标账号的 **切换** 并确认。下次运行 `codebuddy` 时使用目标账号。

在同一个账号管理面板点击 **导入凭证文件** 并选择 `.info`/JSON 备份。点击 **导出所有账号** 会把已保存账号连同别名、分组和备注打包成一个 JSON 文件，并打开系统保存对话框。凭证文件包含可续期的登录令牌，请只保存到可信位置，并通过安全渠道迁移。

状态栏入口通过 Orca CLI 打开右侧栏。若找不到 Orca CLI，可直接点击右侧栏的 **CodeBuddy 账号** 图标。

账号面板显示续期错误。续期凭证已失效时，重新登录该账号并点击 **保存当前账号** 即可更新。凭证只通过加密存储保存到插件，CLI 使用自己的本地凭证文件。导入的备份保留原样，续期后的版本由插件管理。

## 安装方式（Windows 与 Ubuntu 通用）

确保 Orca 版本 `>= 1.4.300` 且已在 `Settings → Plugins` 开启插件系统（或运行 `orca plugin system on`）。

### 1. 从 GitHub 直接安装（推荐）

```bash
# 首次运行会展示权限清单与授权指纹（approval_required）
orca plugin install ming-log/codebuddy-credits@v0.4.0

# 确认权限无误后，带上 Orca 输出的指纹完成安装：
orca plugin install ming-log/codebuddy-credits@v0.4.0 --approve <fingerprint>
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

若状态栏显示 `CBC: --`，可将鼠标悬停在状态栏项上查看具体原因：
1. 确认已在对应系统的 CodeBuddy / WorkBuddy 中登录，凭证文件存在；
2. 若在 Windows 上仅在 WSL 内登录了 CodeBuddy，可在插件设置 `authFilePath` 中填写类似 `\\wsl.localhost\Ubuntu\home\<user>\.local\share\CodeBuddyExtension\Data\Public\auth\Tencent-Cloud.coding-copilot.info` 的路径。

# CodeBuddy 积分余额 & WorkBuddy 签到（非官方 Orca 插件）

![CodeBuddy 积分余额封面](assets/cover.png)

这是独立维护的非官方社区插件，与腾讯、CodeBuddy 和 WorkBuddy 无隶属或授权关系。

在 Orca 状态栏显示当前 CodeBuddy 账户积分余额，并在右侧栏管理多个 CodeBuddy CLI 账号；可选把登录凭证同步到 WorkBuddy 桌面端（需在设置中手动开启，默认关闭）。支持 **Windows** 与 **Ubuntu**，已保存账号可在 Orca 运行期间自动签到、刷活跃、猫猫旅行和续期。

## 功能特性

- **左下角余额**：默认显示 `CBC[账号名]: 2072.83`，支持低余额自动变黄 / 变红。点击余额直接打开右侧栏的 **CodeBuddy 账号管理**。
- **多账号管理**：右侧栏的 **CodeBuddy 账号** 面板可在插件内直接登录 CodeBuddy，登录成功后会写入 CodeBuddy CLI 凭证；如已开启 `syncWorkBuddyDesktop`，也会写入 WorkBuddy 桌面端凭证。也可保存当前 CLI 账号、导入凭证、切换账号，并设置账号别名、分组和备注，分别查看余额、签到状态、连续签到天数和有效期。
- **可选的 WorkBuddy 桌面端凭证同步（默认关闭）**：只有在 Orca 设置中开启 `syncWorkBuddyDesktop` 后，插件才会在登录、切换账号、后台扫描和自动续期时写入 WorkBuddy 桌面端凭证（`~/.workbuddy/auth/workbuddy-desktop.info`，Windows 为 `%USERPROFILE%\.workbuddy\auth\workbuddy-desktop.info`），并删除同目录的 `workbuddy-desktop.info.logged-out` 登出标记；关闭时不会创建、覆盖或删除该文件。写入 WorkBuddy 的凭证不包含 refresh token，续期由插件统一负责；WorkBuddy 桌面端首次读取后会自动重新加密凭证。切换或续期后需要重启 WorkBuddy 桌面端才会应用新凭证。
- **账号套餐标签**：账号卡片直接显示当前套餐类型（体验版、标准版、高级版、Buddy One VIP 等），替代原先的 UID 哈希前缀；不同套餐类型使用不同颜色的标签样式。
- **账号邀请链接与邀请记录**：在账号卡片展开 **扩展功能**，切换到 **邀请** 按需获取该账号的 WorkBuddy 国内版邀请链接（形如 `https://www.workbuddy.cn/events/invite?inviteCode=...`），支持一键复制；链接下方直接显示 **邀请记录**（成功邀请数、累计奖励积分和好友注册/激活明细）；邀请信息只在使用时通过已保存凭证向 `www.codebuddy.cn` 获取，不写入本地缓存。
- **积分套餐明细与到期排序**：展示付费、赠送和体验套餐的剩余额度与到期时间，每页显示 5 条并可翻页；支持按即将到期优先、余额、连续签到或分组排序，并高亮 7 天内到期的套餐。套餐明细默认每 30 分钟刷新一次，手动刷新立即更新。
- **积分消耗明细**：在账号卡片「积分套餐」旁切换到 **消耗明细**，查看近 30 天请求消耗（输入摘要、模型、客户端、时间与积分），每页显示 5 条并可翻页。
- **每日自动 / 手动签到**：
  - 按**北京时间（UTC+8）0 点**判定跨天，避免跨时区或 UTC 服务器漏签。
  - 开启自动签到后，插件启动或跨天时检查当前账号和所有已保存账号，分别领取「Buddy 加油站」每日积分。
  - 在账号管理面板可以给未签到的账号手动签到；命令面板的 `WorkBuddy 立即签到` 为当前 CLI 账号签到。
  - 鼠标悬停余额项可查看今日签到状态、连签天数、账号名与上次更新时间。
- **每日自动 / 手动刷活跃**：
  - 按北京时间每天检查账号的 WorkBuddy 成长热力墙状态；今天已活跃时不再触发。
  - 今天尚未活跃且服务端已切换到当天日期时，自动通过本机 `codebuddy` CLI 使用最便宜的模型 `deepseek-v4.1-flash` 发送「你好」对话点亮活跃；若服务端未记录，会在冷却后自动重试（每天最多 4 次）。对话在独立临时配置目录中执行，仅通过子进程环境变量注入当前账号令牌，不修改 CLI 凭证。
  - 在账号管理面板可给未活跃的账号手动点击 **刷活跃**；触发失败后冷却 10 分钟再重试，避免频繁请求。
  - **活跃日历与连登奖励**：账号卡片展开 **扩展功能** 并切换到 **活跃日历**，查看当月活跃日历、连签天数、下一档距离和补签卡数量，可前后切换月份；支持按北京时间自动或手动兑换 **7 / 14 / 28 天连登奖励**（积分、能量、补登卡与抽奖次数），日历下方提供 **连登抽奖**（剩余抽奖卡、抽奖按钮与中奖记录，每页显示 5 条）。
  - **补签**：持有补签卡时，点击当月虚线断签日期并确认即可消耗 1 张补签卡补签；仅支持当前自然月内的断签，历史月份只读。补签卡可通过连签 7 / 14 / 28 天并兑换奖励获得，最多持有 4 张。
- **猫猫自动旅行**：
  - 每天自动检查账号的 Buddy 旅行状态：在家且今日未旅行时，自动选择当前可用地点派 Buddy 出门；到达后自动领取积分 / 能量奖励并刷新余额。
  - 需要先在 WorkBuddy 中领养 Buddy；没有 Buddy 时不会触发，并间隔 10 分钟再检查。旅行中会按预计到达时间安排复查，今日完成后当天不再重复请求。
  - **套餐明细、编辑、移除** 直接显示在账号卡片上（到期信息已在套餐明细中展示，不再在状态栏重复显示到期标签）；**扩展功能** 通过选项卡切换 **活跃日历 / 猫猫旅行 / 邀请**（含邀请链接与邀请记录），每次只显示当前选中的内容。在 **猫猫旅行** 中可查看 Buddy、当前状态、旅行地点与倒计时，也可以手动选择地点出发或立即领取奖励。
- **凭证自动续期**：已保存的国内版 CLI 账号每 24 小时续期一次，临近到期或访问凭证被拒绝时也会尝试续期。Orca 使用插件专属加密存储保存每次续期返回的新凭证。当前账号续期成功时写入 CodeBuddy CLI 凭证文件；如已开启 `syncWorkBuddyDesktop`，也会同步刷新 WorkBuddy 桌面端凭证。
- **跨平台凭证路径**：
  - 登录凭证仅发送至 `www.codebuddy.cn`、`codebuddy.cn`、`www.workbuddy.cn` 或 `www.workbuddy.ai` 的 HTTPS 接口。请求拒绝重定向。
  - **Windows**：`%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\Tencent-Cloud.coding-copilot.info`（自动兜底 `os.homedir() + \AppData\Local\...` 与 `workbuddy-desktop.info`）
  - **Ubuntu / Linux**：`$XDG_DATA_HOME/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info`（默认 `~/.local/share/...`，同样兜底 `workbuddy-desktop.info`）
  - **WorkBuddy 桌面端（仅在开启 `syncWorkBuddyDesktop` 时读写）**：Windows 为 `%USERPROFILE%\.workbuddy\auth\workbuddy-desktop.info`，Ubuntu / Linux / macOS 为 `~/.workbuddy/auth/workbuddy-desktop.info`（若设置 `WORKBUDDY_CONFIG_DIR`，则位于 `$WORKBUDDY_CONFIG_DIR/auth/workbuddy-desktop.info`）；同步时会删除同路径的 `.logged-out` 标记
- **可配置设置项**（在 Orca `Settings → Plugins → CodeBuddy 积分余额` 修改，即时生效）：
  - `refreshIntervalSeconds`：自动刷新间隔（默认 `60` 秒，范围 `15`–`3600`）
  - `warningThreshold`：黄色警告阈值（默认 `100`，设为 `0` 关闭）
  - `dangerThreshold`：红色告警阈值（默认 `20`，设为 `0` 关闭）
  - `labelPrefix`：状态栏标签（默认 `CBC:`，旧默认 `CB:` 自动转为 `CBC:`，留空仅显示积分）
  - `autoCheckin`：是否启用 WorkBuddy 每日自动签到（默认开启）
  - `autoActivity`：是否启用 WorkBuddy 每日自动刷活跃（默认开启，需要本机已安装 `codebuddy` CLI 并在 PATH 中）
  - `autoRedeem`：是否启用连登奖励自动兑换（默认开启，达标 7 / 14 / 28 天自动兑换积分、能量、补登卡与抽奖次数；关闭后可在活跃日历手动兑换）
  - `autoTravel`：是否启用猫猫自动旅行与自动领取奖励（默认开启，需要先领养 Buddy）
  - `autoRenew`：是否自动续期已保存的国内版 CLI 账号（默认开启）
  - `syncWorkBuddyDesktop`：是否允许把凭证同步到 WorkBuddy 桌面端（默认关闭）。开启后会写入 `workbuddy-desktop.info` 并删除其 `.logged-out` 标记；关闭时不会访问该文件
  - `notifyOnCheckin`：自动签到成功后是否发送系统桌面通知（默认开启）
  - `authFilePath`：可选自定义凭证文件路径（留空自动探测，支持 `~` 与 WSL 路径）

## 添加和切换账号

1. 点击 Orca 状态栏的余额，进入 **CodeBuddy 账号管理**，点击 **登录账号**；在打开的 CodeBuddy 国内版登录页完成登录后，插件会自动获取凭证、保存账号并写入 CodeBuddy CLI 凭证；如已开启 `syncWorkBuddyDesktop`，也会同步写入 WorkBuddy 桌面端凭证。
2. 也可以先在终端登录 `codebuddy`，再点击 **保存当前账号**；登录下一个账号后重复保存。每次插件启动时会自动扫描 `~/.codebuddy-credits/profiles/*/Tencent-Cloud.coding-copilot.info` 并导入可识别的历史备份。
3. 先退出所有 CodeBuddy CLI 会话并关闭 WorkBuddy 桌面端，再点击目标账号的 **切换** 并确认。切换会更新 CodeBuddy CLI 凭证；如已开启 `syncWorkBuddyDesktop`，也会同步更新 WorkBuddy 桌面端凭证。下次运行 `codebuddy`（或重新打开 WorkBuddy）时使用目标账号。

在同一个账号管理面板点击 **导入凭证文件** 并选择 `.info`/JSON 备份。点击 **导出所有账号** 会把已保存账号连同别名、分组和备注打包成一个 JSON 文件，并打开系统保存对话框。凭证文件包含可续期的登录令牌，请只保存到可信位置，并通过安全渠道迁移。

状态栏入口通过 Orca CLI 打开右侧栏。若找不到 Orca CLI，可直接点击右侧栏的 **CodeBuddy 账号** 图标。

账号面板显示续期错误。续期凭证已失效时，可点击 **登录账号** 重新登录并保存该账号。凭证通过插件加密存储保存，并写入 CodeBuddy CLI 的本地凭证文件；如已开启 `syncWorkBuddyDesktop`，也会写入 WorkBuddy 桌面端凭证文件（WorkBuddy 桌面端首次读取后会自行重新加密）。导入的备份保留原样，续期后的版本由插件管理。

### WorkBuddy 桌面端同步与卸载说明

- `syncWorkBuddyDesktop` 是显式 opt-in 设置，默认关闭。只有手动开启后，插件才会写入或删除 WorkBuddy 桌面端凭证文件 `%USERPROFILE%\.workbuddy\auth\workbuddy-desktop.info`（Linux / macOS：`~/.workbuddy/auth/workbuddy-desktop.info`，若设置 `WORKBUDDY_CONFIG_DIR` 则为 `$WORKBUDDY_CONFIG_DIR/auth/workbuddy-desktop.info`）及其 `.logged-out` 标记。
- 卸载插件不会自动回滚或删除此前已同步的 CodeBuddy CLI / WorkBuddy 凭证文件。如需清理，请先在 CodeBuddy CLI 与 WorkBuddy 桌面端中退出登录（或手动删除对应的 `Tencent-Cloud.coding-copilot.info` / `workbuddy-desktop.info`）；如需保持登出状态，可在凭证同目录创建同名 `.logged-out` 文件。
- 插件自身保存的账号凭据位于 Orca 的插件专属加密存储中；卸载前可在账号面板逐个 **移除** 已保存账号。

## 安装方式（Windows 与 Ubuntu 通用）

确保 Orca 版本 `>= 1.4.300` 且已在 `Settings → Plugins` 开启插件系统（或运行 `orca plugin system on`）。

### 1. 从 GitHub 直接安装（推荐）

```bash
# 首次运行会展示权限清单与授权指纹（approval_required）
orca plugin install ming-log/codebuddy-credits@v0.8.1

# 确认权限无误后，带上 Orca 输出的指纹完成安装：
orca plugin install ming-log/codebuddy-credits@v0.8.1 --approve <fingerprint>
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

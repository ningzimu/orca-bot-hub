<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

<h1 align="center">Bot Hub for Orca</h1>

<p align="center">
  多 Bot 协作时，任务陆续完成，回复却散在 Orca 的各个对话里。Bot Hub 让你在侧栏收件箱里统一查看各个 Bot 和项目工作树的新回复、待拍板请求与异常。即使其他 Bot 还在忙，也能清到 <strong>Inbox Zero</strong>。
</p>

<p align="center">
  <a href="https://orca.dev/plugins/ningzimu/orca-bot-hub"><img alt="Orca Plugins" src="https://img.shields.io/badge/Orca-Plugins-1f6feb"></a>
  <a href="https://github.com/ningzimu/orca-bot-hub/releases/latest"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/ningzimu/orca-bot-hub"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg"></a>
  <img alt="Orca ≥ 1.4.291" src="https://img.shields.io/badge/Orca-%3E%3D1.4.291-1f6feb">
  <img alt="双语界面：English / 简体中文" src="https://img.shields.io/badge/%E7%95%8C%E9%9D%A2-EN%20%7C%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-0f766e">
</p>

https://github.com/user-attachments/assets/f534de96-1bfd-4842-92de-20c78ebeb5c1

---

## 为什么需要 Bot Hub？

- **离开一会儿，回来怎么知道谁跑完了？**
  Orca 里没有一个地方能集中查看所有 Bot 完工后的回复。本机和几台配对机器上同时跑着多个 Bot，挨个翻对话很容易漏看。打开**收件箱**，一眼就能看到谁刚跑完、谁在等你拍板、谁中途出错。
- **告别层层翻找，一键回到上下文**
  **会话树**把同一台机器上的 Bot 对话和项目工作树排在一起。对话下方默认展开未完成事项。选好机器和「仅 Bot / 仅项目」后，下次打开侧栏会回到上次的范围。
- **放心清理旧旁聊，不怕误关活任务**
  聊完的旧旁聊越积越多？右键单条旁聊即可直接关闭，或在 Bot 标题行一键清理 3 天 / 7 天前的旧旁聊（批量清理前会弹窗核对机器、Bot、天数与数量摘要）。主聊、工作中和待拍板的对话都会自动受保护，历史记录也始终保留，随时可以重开。
- **一眼扫清全局状态，不漏紧急提醒**
  想挂在边上看全局节奏，就切到昼夜自适应的**森林庭院**，谁在等你、谁正在忙、谁空闲待命一目了然。不管你在面板里怎么筛选，底部状态栏始终汇总所有已连接机器的全局紧急数，不错过任何报错或拍板。

*单机开箱即用（仅本机时自动隐藏机器下拉框），配对多机后自动聚合；界面、状态栏与桌面通知支持中英文双语，默认跟随 Orca 语言自动切换。*

---

## 三个视图，对应三种日常节奏

三个视图共用机器筛选、范围切换（`全部` / `仅 Bot` / `仅项目`）、即时搜索和六项状态计数。每条 Bot 对话或项目会话只计一次，挂多少事项都不重复计数。点击任一状态即可查看对应会话。

| 视图 | 定位 | 什么时候用它 |
| --- | --- | --- |
| **1. 收件箱（Inbox）** *（默认）* | 统一分拣队列 | 集中处理待拍板、异常与新完成回复，置顶重要对话、暂缓不急的会话，一路清到 `Inbox Zero` |
| **2. 会话树（Sessions）** | 机器 → Bot / 项目树 | 查看对话及其未完成事项，直达项目工作树，安全清理旧旁聊 |
| **3. 庭院（Courtyard）** | 四区实时沙盘 | 挂在侧栏或副屏，一眼扫清谁需要你、谁已查看、谁在忙碌、谁随时待命 |

### 1. 收件箱 *（默认）*

收件箱借鉴了 [T3 Code](https://github.com/pingdotgg/t3code) 侧边栏的「注意力收件箱」（Attention Inbox）设计，把暂时不用你插手的`工作中`、`稍后处理`和`已搞定`放在底部。`工作中`的 Bot 一旦跑完、需要你拍板或中途出错，对话就会自动回到上方。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/zh-CN/screenshots/inbox-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/zh-CN/screenshots/inbox-light.webp">
  <img alt="中文界面收件箱视图：置顶与待拍板回复排在上方，工作中、稍后处理与已搞定分组沉底显示。" src="docs/zh-CN/screenshots/inbox-light.webp" width="100%">
</picture>

<details>
<summary>展开对照浅色与深色收件箱截图</summary>

| 浅色模式 | 深色模式 |
| --- | --- |
| [![收件箱浅色模式](docs/zh-CN/screenshots/inbox-light.webp)](docs/zh-CN/screenshots/inbox-light.webp) | [![收件箱深色模式](docs/zh-CN/screenshots/inbox-dark.webp)](docs/zh-CN/screenshots/inbox-dark.webp) |

</details>

- **该拍板的置顶，不打扰的沉底**：置顶对话排在最前，紧接着是需要拍板、异常中断和新完成的回复；全部处理完即回到 `Inbox Zero`。
- **切换机器或范围**时，各组仍停在底部，数量随筛选范围更新。`已搞定`默认折叠。只有搜索或点击顶栏状态时，匹配的底部分组才会提到上方。
- **待拍板跟着对话走**。只要有一条事项需要你拍板，对话就会被唤醒，并显示最新问题和待拍板数量。全部处理完后，对话恢复原有状态。有关联任务正在执行时，对话显示`工作中`。计划中、等待中或没有实际运行的事项保持静音。
- **所有条目都能置顶**，其中`工作中`和`待拍板`的条目不能收起。对已结束的会话点`搞定`会收起本轮回复，有新回复时会重新出现。
- **稍后处理**适用于除`待拍板`外的所有条目。移入`稍后处理`分组时，可选 30 分钟后、1 小时后、3 小时后或明早 9:00 提醒。仍在运行的任务在顶栏、状态栏、**会话树**、**庭院**和关闭旁聊保护中仍计为`工作中`。正常完工会静默等到提醒时间，出现新的待拍板或异常才会提前唤醒。
- **防误点保护**：后台刷新导致列表位移时，刚移动的行会短暂锁定，避免刚抬手点击却点偏到相邻对话。

### 2. 会话树

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/zh-CN/screenshots/tree-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/zh-CN/screenshots/tree-light.webp">
  <img alt="中文界面会话树视图：按本机与工作室等配对机器展示 Bot 对话与项目工作区树。" src="docs/zh-CN/screenshots/tree-light.webp" width="100%">
</picture>

<details>
<summary>展开对照浅色与深色会话树截图</summary>

| 浅色模式 | 深色模式 |
| --- | --- |
| [![会话树浅色模式](docs/zh-CN/screenshots/tree-light.webp)](docs/zh-CN/screenshots/tree-light.webp) | [![会话树深色模式](docs/zh-CN/screenshots/tree-dark.webp)](docs/zh-CN/screenshots/tree-dark.webp) |

</details>

- **Bot → 对话 → 未完成事项**。未完成事项默认展开，显示编号、标题和状态。和工作树一样，点左侧箭头即可收起或展开。点事项可直达所属对话。原对话已关闭或缺失时，事项归到该 Bot 的主聊下。若主聊也不可用，面板会提示你到 Orca 事项中查看待拍板问题。
- **按项目名和图标辨认工作区**。三个视图都显示 Orca 项目名、项目色和本地图标。外链图片用彩色徽章代替，插件不会下载外链图片。
- **一键直达与跨机预览**：点击本机对话或终端立即跳转；点击配对机器的对话时优先尝试远端聚焦，若无法直接定位子标签页，则在本机打开镜像工作区并在底部给出摘要与短 ID 方便切换。
- **安全关闭旁聊与批量清理** *（需本机与目标机器的 Orca 均为 `1.4.321+`）*：右键单条旁聊即可直接关闭，或在 Bot 标题行右键按 **3 天** / **7 天**批量清理旧旁聊（批量操作前会弹窗核对机器、Bot、天数与数量摘要）。主聊、活跃与待拍板会话都会自动受保护，关闭后的历史记录随时可在 Orca 重开。

### 3. 庭院

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/zh-CN/screenshots/courtyard-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/zh-CN/screenshots/courtyard-light.webp">
  <img alt="中文界面森林庭院视图：按状态将 Bot 分布到静思亭、忘忧亭、中庭广场与青青草坪四个区域。" src="docs/zh-CN/screenshots/courtyard-light.webp" width="100%">
</picture>

<details>
<summary>展开对照浅色与深色庭院截图</summary>

| 浅色模式 | 深色模式 |
| --- | --- |
| [![庭院浅色模式](docs/zh-CN/screenshots/courtyard-light.webp)](docs/zh-CN/screenshots/courtyard-light.webp) | [![庭院深色模式](docs/zh-CN/screenshots/courtyard-dark.webp)](docs/zh-CN/screenshots/courtyard-dark.webp) |

</details>

- **昼夜自适应森林庭院**：随 Orca 浅色 / 深色主题自动切换日光与夜景插画背景。
- **四区状态一目了然**：**静思亭 · 待处理**（一键**全已阅**与**重试异常**）、**忘忧亭 · 已看**（离开后自动归位，也可一键**清空**）、**中庭广场 · 工作中**（实时展示忙碌中的 Bot 与项目任务）、**青青草坪 · 就绪**（空闲待命的 Bot）。
- **每条活跃会话都有独立入口**。名称过长时，鼠标悬停或键盘聚焦即可滚动看全称。开启「减少动态效果」时名称保持静止，悬停仍可看完整提示。
- **青青草坪**在选择「仅项目」或范围内没有 Bot 时显示空闲项目。未休眠且未完成的工作树最多出现一次，已结束的委派会话不占位。要回看全部空闲会话，可切到会话树或点击顶栏「空闲」。
- **拥挤时自动分页**：条目较多时自动分页，区域计数与批量操作仍覆盖符合当前筛选的全部页面。

---

## 快速安装

### 运行前提
- **Orca 桌面端**（`>= 1.4.291`；使用关闭旁聊功能需本机与目标机器均为 **`1.4.321+`**）。
- 单机开箱即用，配对多机为可选项。

*（Linux 请将下方命令中的 `orca` 替换为 `orca-ide`，Windows 请使用 `orca.exe`。）*

### 方式 A：通过 Orca 社区插件市场安装 *（推荐）*
打开 **Orca → Settings → Plugins**，直接搜索 **Bot Hub for Orca** 一键安装（插件详情页：[orca.dev/plugins/ningzimu/orca-bot-hub](https://orca.dev/plugins/ningzimu/orca-bot-hub)），或通过 CLI 安装：

```sh
orca plugin install ningzimu.bot-hub --catalog community
```

### 方式 B：直接从 GitHub 安装

```sh
orca plugin install https://github.com/ningzimu/orca-bot-hub
```

### 方式 C：从本地克隆安装

```sh
git clone https://github.com/ningzimu/orca-bot-hub.git
cd orca-bot-hub
orca plugin install .
```

首次安装时，Orca 会提示你确认插件权限（在桌面端市场点击安装时直接于弹窗中批准即可；通过 CLI 安装时按提示附带 `--approve <fingerprint>` 确认）。日常查看、更新或卸载：

```sh
orca plugin list
orca plugin update ningzimu.bot-hub
orca plugin uninstall ningzimu.bot-hub
```

> [!NOTE]
> 如果你从本地安装（`local.bot-hub`）切换到 GitHub 或社区目录安装（`ningzimu.bot-hub`），建议先卸载旧副本以免收到重复通知。

---

## 常用操作与快捷键

| 位置 | 操作 | 效果 |
| --- | --- | --- |
| 任意收件箱 / 会话树条目 | **左键点击** | 直接跳转并聚焦到对应会话或终端 |
| 收件箱 / 会话树中的会话 | **右键点击** | 置顶、搞定*（工作中与待拍板不可用）*、暂缓（`30分` / `1时` / `3时` / `明早 9:00`，*待拍板不可用*）、异常续跑、复制 ID / 最新回复 / 路径 / 分支，或关闭旁聊 |
| 会话树 Bot 标题行 | **右键点击** | 批量清理 **3 天前** 或 **7 天前** 的旧旁聊 |
| 已聚焦的收件箱条目 | `Enter` / `Space` | 打开选中的会话 |
| 右键菜单 | `↑` / `↓`、`Enter` | 切换并执行菜单项 |
| 面板任意位置 | `Escape` | 关闭右键菜单、暂缓选择条、确认框或底部跨机预览栏 |
| Orca 命令面板 | **Open and refresh Bot Hub** / **Refresh Bot Hub** | 快速打开侧栏或手动刷新 |

---

## 常用设置

可在 **Orca 设置 → Plugins → Bot Hub for Orca** 中随时调整：

| 设置项 | 默认值 | 作用 |
| --- | --- | --- |
| **Language**（`language`） | 跟随 Orca（`auto`） | 切换跟随 Orca 语言、英文或简体中文 |
| **Hide names and session details in notifications**（`hideNotificationDetails`） | 关闭 | 隐藏机器名、Bot 名与标题，仅显示短状态词（如「待拍板」「中断」「完成」）与通用会话数 |
| **Notify on interruptions and requests for input**（`notifyOnNeedsYou`） | 关闭 | 有会话需要你拍板或发生异常中断时弹桌面通知 |
| **Notify when a top-level bot finishes**（`notifyOnDone`） | 关闭 | 顶层 Bot 完成工作时弹桌面通知（暂缓期间自动静音） |
| **Include paired machines**（`includeRemoteEnvironments`） | 开启 | 聚合已配对机器上的 Bot 与项目 |
| **Paired machine names**（`remoteEnvironmentsFilter`） | 留空（全部） | 只看指定几台配对机器时填写机器名（英文逗号分隔、区分大小写） |
| **Show custom bot avatars**（`preferCustomAvatar`） | 开启 | 三个视图都显示自定义头像和 Orca 吉祥物。关闭后统一显示圆角机器人图标。 |
| **Fetch avatars over SSH**（`fetchRemoteAvatars`） | 关闭 | 可选开关：开启后通过免密 SSH 拉取配对机器的自定义头像（以机器名作为 SSH 别名） |
| **Refresh interval**（`pollIntervalSeconds`） | `5` 秒（`3`–`60`） | 后台自动刷新间隔，配对机器多时可适当调大 |
| **Orca CLI executable**（`orcaCliPath`） | 自动探测 | 自定义 Orca CLI 绝对路径（一般无需填写） |

*两类桌面通知默认关闭，升级后保留已保存的选择。本机通知显示「名称 · 状态」（如 `Atlas · 完成`），配对机器会在末尾加上机器名，正文显示会话标题或「主聊」。*

---

## 隐私与安全简述

- **默认只读**：后台刷新只读取本机与已配对机器的 Orca 状态，不会擅自发消息、切窗口或关会话。
- **零外部服务器、零统计遥测**：插件自身不向任何开发者服务器或第三方分析平台发送数据。
- **远端 SSH 头像默认关闭**：除非你手动开启 **Fetch avatars over SSH**，否则绝不会调用 `ssh`。
- **所有操作都等你亲自点击**：跳转会话、续跑中断任务、关闭旁聊、复制内容，全部仅在你显式点击后执行。

完整的权限说明、本地存储范围、网络边界与安全漏洞上报流程，请参阅 [SECURITY.md](SECURITY.md)。

---

## 常见问题

- **为什么看不到「全部机器」下拉框？**
  正常设计：只有本机时会自动隐藏，配对其他机器后自动出现。
- **为什么有的会话暂时只读？**
  偶尔刷新超时时，Bot Hub 会保留上次核实的状态并自动重试。点击「刷新」可以立即检查所有 Bot 和事项。机器离线、无法获取 Bot 列表、CLI 报错或连续刷新失败导致状态滞后时，面板会显示提醒。找不到对应会话和主聊的待拍板事项会始终提示。
- **头像从哪里来？**
  优先显示你上传的图片、Emoji 或选好的吉祥物与装扮。没有设置头像或暂时取不到时，Bot Hub 会从 Orca 当前可选的 19 款吉祥物里随机分配一款，配上柔和的底色。同一台机器上的同一个 Bot 刷新、重启后都保持原样。找不到本机原画时显示圆角机器人图标。
- **为什么远端 Bot 显示吉祥物，和它自己的头像不同？**
  默认使用本机 Orca 的吉祥物，无需 SSH。要显示远端 Bot 自己的头像，可在插件设置中开启 **Fetch avatars over SSH**，并确保对方机器已安装 Python 3，且本机执行 `ssh <机器名>` 无需交互确认。
- **为什么点「关闭旁聊」提示需要升级？**
  关闭旁聊功能依赖 Orca **`1.4.321+`** 新增的能力，需要本机与目标配对机都升级到 `1.4.321` 或更高版本；其他功能不受影响。
- **点击配对机器的旁聊时，打开了工作区但没自动切到对应子标签？**
  本机窗口有时无法直接确认远端精确标签页聚焦。此时底部会弹出预览栏显示摘要和 8 位短 ID，对照 Orca 顶栏一键点选即可。
- **提示找不到 Orca CLI 怎么办？**
  前往 **Settings → Plugins → Bot Hub for Orca**，在 **Orca CLI executable**（`orcaCliPath`）中填入 CLI 路径，保存后点击**刷新**。Windows 请选 Orca 安装目录下的 `resources\bin\orca.exe`。Linux 可尝试 `~/.local/bin/orca-ide` 或 `~/.orca/cli/bin/orca`。

---

## 致谢与相关文档

产品交互与文档结构参考了以下社区项目的设计思路：

- [**`catalinatCore/orca-bot-tabs`**](https://github.com/catalinatCore/orca-bot-tabs)（MIT）— 启发了跨机 Bot 对话快速聚焦跳转
- [**`rmrfmybrain/orca-session-tree`**](https://github.com/rmrfmybrain/orca-session-tree)（MIT）— 启发了项目 / Worktree 会话树结构
- [**`renzheng0415/orca-bot-garden`**](https://github.com/renzheng0415/orca-bot-garden)（MIT）— 启发了四区可视化状态总览
- [**`pingdotgg/t3code`**](https://github.com/pingdotgg/t3code)（MIT）与 **Linear Inbox** — 启发了收件箱分拣工作流及`工作中`/`稍后处理`/`已搞定`沉底分组
- [**`CherryLover/orca-usage-panel`**](https://github.com/CherryLover/orca-usage-panel)（MIT）— 参考了双语 Orca 插件文档与隐私透明度结构

**延伸文档：**
- 安全模型与隐私细节：[SECURITY.md](SECURITY.md)
- 视觉素材来源说明：[docs/ASSETS.md](docs/ASSETS.md)
- 版本变更记录：[CHANGELOG.md](CHANGELOG.md)
- 参与贡献与本地测试：[CONTRIBUTING.md](CONTRIBUTING.md)
- 给 AI 编码助手的工程规范：[AGENTS.md](AGENTS.md)

### 开源协议

[MIT](LICENSE) © 2026 ningzimu

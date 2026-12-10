<div align="center">

# OmO Web

**[OmO Native](https://github.com/code-yeongyu/oh-my-openagent) 的本机浏览器工作台。**
在终端发起会话，在浏览器继续工作，随时交回终端。

[![npm 版本](https://img.shields.io/npm/v/omo-web?style=flat-square&logo=npm)](https://www.npmjs.com/package/omo-web)
[![GitHub 发行版](https://img.shields.io/github/v/release/NekoCCN/OmO-Web?style=flat-square&logo=github)](https://github.com/NekoCCN/OmO-Web/releases/latest)
[![MIT 许可证](https://img.shields.io/badge/license-MIT-2f81f7?style=flat-square)](LICENSE)
[![Bun >= 1.3](https://img.shields.io/badge/Bun-%E2%89%A51.3-fbf0df?style=flat-square&logo=bun&logoColor=14151a)](https://bun.sh)
[![支持平台：Linux | Windows](https://img.shields.io/badge/platforms-Linux%20%7C%20Windows-57606a?style=flat-square)](#平台支持)

[English](README.md) · **简体中文**

[快速上手](#快速上手) · [会话续接与交接](#会话续接与交接) · [工作台能力](#工作台能力) · [GenUI 互动卡片](#genui-互动卡片) · [移动端体验](#移动端体验) · [后台服务与安全](#后台服务与远程安全) · [平台支持](#平台支持) · [文档与开发](#文档与开发)

</div>

![深色桌面模式下的 OmO Web 工作台：左侧按工作区分组列出会话，中间是 Release readiness 对话与已成功的 render_genui 卡片（展示 MathML 极限公式与第 2 步分步推导），底部输入框包含模型、思考档、发送方式与提示词库，右侧停靠的运行详情面板展示上下文用量、上下文组成文本体积与自动压缩阈值控件](docs/images/readme-v040-overview.webp)

<p align="center">
  <sub>真实浏览器截图（1440×900，深色模式），运行于 Native <code>5.1.99</code> / 引擎 <code>2026.12.5</code>，采用本机确定性模拟模型与隔离演示工作区。图中展示分组会话、<code>render_genui</code> 推导卡片、上下文用量、上下文组成采样与自动压缩阈值（非独立 Extra 管理或运行时 DAG 截图）。</sub>
</p>

OmO Web 直接连接本机安装的 OmO Native CLI，把多项目会话、对话历史、提问答复、子代理、DAG 与互动卡片放进同一个浏览器窗口。模型服务商、凭据、工具执行与会话归属仍留在本机，由 OmO Native 负责。

## 能力总览

| 模块 | 你可以直接做什么 |
| --- | --- |
| **Web / TUI 会话续接** | 终端与浏览器共享原生会话日志，支持「在 Web 继续」「转到 CLI」交接、只读「跟随 CLI」、「CLI 实时」控制，以及不改动原会话的分支与复制。 |
| **项目、历史与文件** | 按工作目录分组的会话侧栏、按本地文件去重并标出已验证别名的会话管理器、长对话向前分页、本机目录浏览、图片附带，以及支持断点续传的 `send_file` 文件下发。 |
| **运行、上下文与工具** | 流式输出、「引导当前轮」与「本轮后发送」、对话内答复原生提问、按探测分组展开的工具账本、实时上下文用量、一方上下文组成采样、待办、分支记忆与 `AGENTS.md` 规则。 |
| **子代理、路由与 DAG** | 并排展示普通原生模型与 ACP 绑定的路由目录、同文档悬浮子代理阅读器，以及支持混用原生与 ACP 路由的结构化 DAG 编辑器（派发不改主会话模型）。 |
| **Web 专属 GenUI v2 卡片** | 36 种声明式块类型，覆盖教学讲解（MathML 公式、分步推导、连线流程图、算法轨迹、小测、闪卡）、数据图表、工作流清单与表单。状态留在本地，绝不自动发送。 |
| **可选 Extra 扩展集成** | 当 `extra-omo-extension` 可用时，工作台直接提供提示词库、实时会话模式、模型级自动压缩阈值、路由编辑与 ACP 后端管理；不装 Extra 也能用全部一方能力。 |
| **移动端、后台服务与安全** | 适配手机触控操作；Linux 与 Windows 支持用户级后台服务（`omo-web service`）；默认仅监听本机回环，按需开启密码、HTTPS 与反向代理。 |

## 快速上手

### 前提条件

- **[Bun 1.3+](https://bun.sh/docs/installation)**（`>=1.3.0`），用于运行 Web 服务。
- **[OmO Native](https://github.com/code-yeongyu/oh-my-openagent)**（本机 `omo` Native CLI，不是旧版 OpenCode 插件），且已配置可用模型。
- **Node.js 18+**，仅在使用 npm 全局终端启动器（`omo-web`）时需要。

### 安装与启动

```sh
npm install -g omo-web
cd /path/to/your/project
omo-web
```

用浏览器打开终端打印的地址（默认 `http://127.0.0.1:4317`）。交互启动器跟随系统语言（简体中文 / English，其余默认英文）；无交互终端时会直接启动服务。用于脚本或自动化时请使用 `omo-web serve`，它不读取启动器保存的设置，改由环境变量配置。

如果需要从源码运行或下载带 SHA-256 校验的 Bun 发行包，见[安装与发版](docs/install-release.md)与[分发选型](docs/distribution.md)。

## 会话续接与交接

当 Web 与本机 CLI 使用同一个 OmO profile 时，两者默认共享同一套原生会话日志目录。

1. 运行 `omo-web`，用方向键选择工作目录、检查「**访问设置**」，再选择「**启动 Web**」（Linux 与 Windows 也可在「**后台服务**」里管理独立后台实例）。
2. 打开页面后，在侧栏进入「**会话管理**」：选择工作目录与对应的 CLI 记录，点「**在 Web 继续**」（若该会话仍在原终端打开，先在终端退出）；想从头开始则点「**新会话**」。
3. 需要回到终端时，等当前回合与所有待答事项处理完毕，在「**会话管理 → 转到 CLI**」释放会话，并在终端运行页面给出的命令。

| 目标 | 使用方式 | 实际行为 |
| --- | --- | --- |
| 把终端里的会话接到浏览器继续 | **在 Web 继续** | 接管共享会话日志；需先在原终端退出该会话，通过原生持有者检查。 |
| 只观察正在运行的终端会话 | **跟随 CLI** | 只读镜像已授权工作区中唯一可核验的本机 CLI 对话，不接管、不发送。 |
| 向已开启原生控制的终端发消息 | **CLI 实时** | 显式连接本机 TUI，查看实时文本、发送普通消息或停止本轮；审批与私密输入仍留在终端。 |

交接只在会话空闲且无待答问题时放行。CLI 历史预览只读取最后一次保存的分支；从 Web、历史或实时视图发起的分支与复制都会创建独立 Web 会话，不会修改原会话。自定义 `sessionDir` 布局不受支持，Web 仅发现当前 profile 下按工作目录分桶的默认日志布局。

## 工作台能力

### 会话历史、工作区与文件

- **多项目会话栏与单一文件视图。** 侧栏按工作目录分组展示当前打开的会话。**会话管理**仅按本机 CLI 日志文件列出一份清单（不与独立 Web 列表混排），同名但不同的日志文件各自保留，已关联 Web 会话的记录以服务端验证的别名标记；浏览不会删除任何本地文件。
- **长对话分页与清理。** 长对话优先渲染最近消息，可通过「**加载更早消息**」向前翻页。「**暂停**」停止当前回合并清空队列，保留条目与草稿；「**从 Web 移除**」移出侧栏并保留原日志。在 Linux（以及 x64 + 本地 NTFS 的 Windows）上，可在会话管理多选后执行「**从 CLI 删除**」，选中日志会移至 `.omo-web-trash/` 以便本地恢复。
- **目录浏览、图片附带与产物下载。** 用「**打开目录**」浏览本机路径，用「**用于会话**」授权某个目录用于新建或恢复会话。单条消息最多附带 4 张 PNG、JPEG、GIF 或 WebP 图片（每张约 2 MiB）。助手回复支持 Markdown、TeX 公式、代码高亮、表格、脚注与任务列表；在 Web 会话中，助手还可通过 `send_file` 把当前工作区内的文件下发为可下载附件，支持 HTTP 断点续传（`send_file` 为 Web 专属，普通 CLI 不加载）。

### 运行控制、上下文与工具

助手回复实时流式呈现。回合实际运行中，「**引导当前轮**」调整当前执行方向，「**本轮后发送**」排入队列等待当前轮结束；若当前轮已停止或会话空闲，保持这两种模式发送会直接开启普通新一轮。原生确认、选择、文本输入与结构化问题均可直接在对话内答复，私密输入只走本机 CLI、不经浏览器转发。OmO Web 不设置工具审批模式，工具权限由 OmO Native 决定。

工作台把高频操作直接放进对应面板，不在输入框底部堆砌命令按钮：

| 界面位置 | 提供的能力 | 来源 |
| --- | --- | --- |
| 输入框「**选项**」（*宽屏直接与模型控件并列*） | 模型、思考档、发送方式（普通 / 引导当前轮 / 本轮后发送），以及**提示词库** | Native 一方 + Extra（提示词库） |
| **会话管理 → 运行设置** | 快速模式（模型支持时）、会话级自动压缩开关、手动压缩，以及**会话模式**（`omo`、`standard`、`bot`） | Native 一方 + Extra（会话模式） |
| **运行详情 → 概览** | **上下文**用量、**自动压缩**阈值（预览、保存阈值、恢复默认；保存不会立即压缩），以及**上下文组成**（最近一次活跃 Native 回合采样：条数／可用工具数与 UTF-8 文本体积，**不是**分项 token 归因）。下方为缓存命中率、token 与费用、队列及会话树。 | Native 一方 + Extra（自动压缩阈值） |
| **运行详情 → 子代理** | **角色与分类**目录（普通原生模型与 ACP 绑定并排展示）、下方独立 **ACP 代理**派发区，以及本会话子代理记录（同文档悬浮 Markdown 阅读器打开）。 | Native 一方 + Extra / ACP |
| **运行详情 → DAG** | **新建 DAG** 结构化编辑器，以及下方的只读波次图与历史记录。 | Native 一方 + Extra / ACP |
| **运行详情 → 待办 / 后台** | 当前待办、只读历史、当前分支记忆、项目规则（`AGENTS.md`）与后台任务。 | Native 一方 |
| **运行详情 → 能力** | **ACP 后端**管理，下方列出当前会话已注册的原生命令、扩展与 MCP 服务。 | Extra / ACP + Native 一方 |

同一轮中连续成功的只读探查工具会在对话里自动分组折叠，展开可逐项查看回执与原始参数。输入框底部没有命令控件，概览页也不放命令表。在空输入框键入 `/` 或 `$`，用方向键选择后按 Enter、Tab 或点击先填入草稿再手动发送；如需显式查找命令或进入命令模式，可展开默认收起的「**会话管理 → CLI 兼容**」。

<details>
<summary>常用内置斜杠快捷命令</summary>

| 需求 | 命令 |
| --- | --- |
| 新建、恢复或重命名会话 | `/new`、`/resume`、`/rename` |
| 查看会话详情或分支树 | `/session`、`/tree` |
| 从当前位置分支或复制 | `/fork`、`/clone` |
| 切换模型、思考档或手动压缩 | `/model`、`/thinking`、`/compact` |
| 打开当前会话运行设置 | `/settings`（别名 `/setting`） |
| 查看待办、子代理、DAG 或规则 | `/todo`、`/tasks`、`/dag`、`/rules` |
| 打开命令与快捷键说明 | `/help`、`/hotkeys` |

</details>

### 子代理、模型路由与 DAG

<details>
<summary>查看运行中的 DAG 与工具输出</summary>

![OmO Web 早期桌面截图：分组工具输出旁是正在运行的两波 DAG](docs/images/readme-desktop.webp)

此图为早期桌面实拍；当前输入框与 DAG 编辑器以以下说明为准。

</details>

- **角色与分类目录。** 在**运行详情 → 子代理**中，**角色与分类**以分页目录并排展示普通原生模型路由和 ACP 绑定。编辑期间通过常驻选择器保持目录可切换；普通原生路由支持从 Native 模型目录选择或手动输入模型 ID，并支持**新建路由**。
- **ACP 代理与悬浮阅读器。** 下方独立的 **ACP 代理**分区可直接运行外部代理或已绑定 ACP 的原生角色。最下方列出本会话子代理记录，点击后在对话旁的同文档悬浮阅读器中查看 Markdown 输出，而不是另开浏览器窗口。
- **混合结构化 DAG。** **运行详情 → DAG → 新建 DAG** 打开结构化编辑器，为每个节点选择路由、模型、任务说明与前置依赖。同一张 DAG 可混用普通原生路由与 ACP 路由（不支持覆盖模型的路由会标明「路由继承」），派发时不会改动主会话模型，也不会覆盖聊天草稿。已有运行保留在下方只读波次图与历史区。
- **ACP 管理与实际派发的边界。** 在**运行详情 → 能力 → ACP 后端**中，可以启停后端、搜索模型目录、执行免费预检、运行需二次确认的可能计费模型验证，以及设置外部角色默认模型。管理界面与实际运行任务是两件事：派发 ACP 任务仍需本机具备兼容的 ACP 运行时，并在终端提前准备好后端登录与 `OMO_EXTERNAL_SUBAGENTS_MANIFEST`。
- **会话忙碌时只读不改。** 生成期间仍可查看上下文用量、刷新上下文组成、查看已保存的自动压缩阈值、检索与查看角色路由（含探测）、浏览 ACP 代理并填写新建 DAG 表单；所有保存修改与启动派发操作都会等到会话空闲后再执行。

### 可选 Extra OmO Extension 集成

Extra 是 OmO Web 的一项可选对等集成，而不是使用前提。全部一方能力（多项目会话、CLI 交接／跟随／实时、上下文组成采样、待办／记忆／`AGENTS.md`、只读子代理与 DAG、Web 专属 GenUI）不安装 Extra 同样可用。

- **Extra 带来的能力。** 在工作台对应位置直接提供**提示词库**（`/prompts`）、实时**会话模式**（`omo`、`standard`、`bot`）、模型级**自动压缩**阈值（`/auto-compact`）、**角色与分类**路由及 ACP 绑定编辑（`/subagent-model`）、**ACP 后端**管理（`/acp-model`），以及混合 ACP / DAG 派发。
- **版本范围与启动自动启用。** 接口以 [`NekoCCN/extra-omo-extension` 提交 `ffc0bcc`](https://github.com/NekoCCN/extra-omo-extension/tree/ffc0bcceaae9945079583c72633a84a319129057) 为准。每次启动（前台或后台服务）时，Web 会优先复用本机 Native 配置目录中已有且通过校验的检出；缺失时尝试自动安装该固定版本。若当前离线、设置了离线环境变量（`OMO_OFFLINE`、`SENPI_OFFLINE`、`PI_OFFLINE`）或安装失败，Web 照常启动、暂不显示 Extra 入口。自动启用不会替你安装或登录 ACP 后端，也不会生成 ACP 清单。
- **仅限终端的范围。** 需要独立启动的受限会话模式（`liner`、`chat`、`pure`、`purechat`，Web 仅提示 `omo-session --session-mode <mode>`）、**Herdr**（Web 仅在已有快照时只读展示）、CLI 脚本与非交互输出、账号／密钥／模型服务商配置，以及 ACP 后端登录与运行时构建均留在终端。详见 [Extra OmO Extension 与 ACP 指南](docs/extra-omo-extension.md)。

## GenUI 互动卡片

![浅色桌面对话中的 GenUI 互动流程图 Can we release?：顶部是包含 Open change、Checks pass?、已选中的 Fix failures（带虚线 Rerun 回环）和 Ready to merge 的 SVG 流程图，下方是对应的交互式节点卡片与 Fix failures 详情区中的 Rerun 跳转按钮](docs/images/readme-v040-genui-flow.webp)

<p align="center">
  <sub>浅色桌面对话截图（1440×900），展示交互式 <strong>「Can we release?」</strong> GenUI 流程图：走 Fail 分支后选中 <strong>3 · Fix failures</strong>，下方显示 <code>Rerun → 2. Checks pass?</code> 跳转控件。图中为 <strong>GenUI 流程图卡片</strong>，而非运行时 DAG。</sub>
</p>

GenUI v2（`render_genui`）让助手直接在回复中渲染结构化互动卡片，包含 **36 种块类型**、**5 种图表模式**（`bar`、`line`、`area`、`stacked-bar`、`scatter`）、**11 种表单字段类型**与 **10 组已校验示例**：

| 场景分类 | 包含的块类型 |
| --- | --- |
| **教学与技术讲解** | 离线 KaTeX MathML 公式（`math`）、分步推导（`derivation`）、交互式连线流程图（`flowchart`，支持 SVG 箭头、回环标记与分支跳转）、算法轨迹（`algorithm-trace`）、单选小测（`quiz`）与闪卡（`flashcard`）。 |
| **数据分析与决策** | `metrics`、`chart`、`donut`、`heatmap`、`score-matrix`、`histogram`、`range`、`gauge`、`progress`、支持搜索／排序／筛选的 `table`、`comparison`、`callout`、`facts`、`ranked-list`、`quote`、`code`、`diff` 与实时回显 `preview`。 |
| **工作流、布局与表单** | `stepper`、`checklist`、`kanban`、`schedule`、`timeline`、响应式 `columns`、`tabs`、`section`、`group`，以及草稿表单（`submitLabel`）、仅本地预览表单（`previewOnly: true`）与 `choices`。 |

**GenUI 边界说明：**

- **仅限 Web 端。** `render_genui` 只注入到 OmO Web 托管的私有 Native 子进程中。工具结果附带纯文本，供无法渲染卡片的界面阅读；普通 CLI 会话不会加载该工具。Web 会在卡片有帮助时鼓励使用，也尊重纯文本要求。
- **纯声明式与本地状态。** 卡片不执行脚本、不运行代码或数学求值器、不发起外链请求。标签页、推导步骤、流程图选中节点、算法帧、核对清单和表单填写等交互状态仅保存在当前浏览器，刷新后可恢复。
- **绝不自动发送。** 6 种教学块、核对清单、`previewOnly` 预览表单与 v2 选项永远不会写入草稿；只有显式提交草稿表单或点击旧版 v1 选项时，才会将内容追加到当前会话草稿，仍由你核对后手动发送。

完整字段规范、体积限制与可复制示例见 [GenUI 说明](docs/genui.md)与 [genui-examples.json](docs/genui-examples.json)。

## 移动端体验

<div align="center">
<table>
  <tr>
    <th align="center">互动卡片与紧凑输入框（浅色）</th>
    <th align="center">覆盖在对话上的会话抽屉（深色）</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/readme-v040-mobile-genui.webp" width="300" alt="手机浅色模式下的 OmO Web：Can we release? GenUI 流程图选中 Fix failures，下方垂直堆叠无障碍节点控件，底部为带选项、附件与发送按钮的紧凑输入框" /></td>
    <td align="center"><img src="docs/images/readme-v040-mobile-sessions.webp" width="300" alt="手机深色模式下的 OmO Web：会话抽屉覆盖在变暗的对话上，列出 Release Studio 下的四个演示会话，选中的 Release readiness 带有对勾标记" /></td>
  </tr>
</table>
</div>

<p align="center">
  <sub>真实移动端视口截图（390×920 CSS 像素，2× DPR，触控模拟），展示同一会话的浅色与深色布局。</sub>
</p>

在手机和窄屏设备上，侧栏收进顶栏按钮，对话区保持完整宽度，**运行详情**以覆盖式抽屉展开。**模型**、**思考档**、**发送方式**与**提示词库**（Extra 可用时）在窄屏收在输入框的「**选项**」里，宽屏桌面则直接与模型控件并列展示。外观（浅色 / 深色 / 跟随系统）、五套配色与语言（简体中文 / English）统一在顶栏「**外观与语言**」切换。

## 后台服务与远程安全

### 当前用户的后台服务

安装 npm CLI 后，可以将 OmO Web 注册为当前登录用户的后台服务，无需 `root` 或管理员提权：

```sh
omo-web service register    # 注册、立即启动，并配置当前用户登录后自动启动
omo-web service status      # 查看操作系统服务管理器中的注册与运行状态
omo-web service restart     # 重启服务，重载启动器设置或就地升级后的程序
omo-web service stop        # 停止服务（保留注册项与用户数据）
omo-web service unregister  # 移除服务注册（绝不删除 OMO_WEB_DATA 与 OmO profile）
```

Linux 底层使用 `systemd --user`；Windows 使用当前用户的任务计划程序（Task Scheduler）交互式登录任务，而非 Windows SCM 的 `SYSTEM` 系统服务。注意：网页里的「**重启 OmO**」只重启背后的 OmO Native 引擎子进程，不会重启 OmO Web 本身；更新版本或应用新的访问设置请执行 `omo-web service restart`（Windows 升级建议先 `stop`、再安装、后 `start`）。详见[用户服务管理](docs/service.md)。

### 访问设置与安全边界

默认仅监听本机回环地址 `127.0.0.1:4317`，不设密码。在启动器的「**访问设置**」中（或通过环境变量给 `omo-web serve`），可选择监听本机、指定 IPv4 网卡或 `0.0.0.0`，独立开关密码认证（可用 `omo-web password-file` 生成私密密码文件，远程访问建议至少 20 字符）与 HTTPS，生成 90 天自签证书（需 `PATH` 上有 OpenSSL 1.1.1+），或配置用于内网穿透／反向代理的对外 HTTPS 入口（`OMO_WEB_PROXY_ORIGIN`）。非本机监听若使用明文 HTTP，启动时会给出警告。

使用前请留意三条边界：

- **单人工作台。** 密码认证与 HTTPS 用于阻挡未授权访问，不是多用户权限隔离系统。
- **密钥不出本机。** 浏览器接触不到 API 密钥、控制 socket 或私密 CLI 提示；模型与服务商流量由本机 OmO Native 管理。
- **远程访问必须手动开启。** 只要不改监听地址，服务就一直停留在回环接口。详细配置见[密码与远程访问](docs/usage.md#密码与远程访问)、[内网穿透与反向代理](docs/usage.md#内网穿透与反向代理)与[环境变量](docs/usage.md#环境变量)。

## 平台支持

| 平台 | 支持状态 | 已验证范围与已知限制 |
| --- | --- | --- |
| **Linux** | 已验证 | 已用 Bun `1.4.5` 与 OmO Native `5.1.83`（Senpi `2026.11.23`）验证，并在隔离的 Native `5.1.99`（引擎 `2026.12.5`）上验证了 GenUI、Extra 管理与上下文采样。交互启动器、CLI 交接／实时／跟随、`systemd --user` 服务与批量删除 CLI 日志均已验证。 |
| **Windows** | 部分支持（CI 已验证） | CI 覆盖 npm 安装与启服、本地与远程 Web 访问、直连 HTTPS 与代理入口、私有 ACL 密码文件及任务计划程序用户服务。基于 TUI socket 的 **CLI 实时**与**跟随 CLI** 不适用于 Windows；交互式启动器菜单与原生 CLI 交接尚未实测；批量删除 CLI 日志要求 x64 且为本地 NTFS。 |
| **macOS** | 未验证 | 保留普通 Web 启动路径，但不在当前测试矩阵内，尚未在 macOS 实机验证。 |

## 文档与开发

### 从源码构建与测试

```sh
bun install --frozen-lockfile
bun run check          # TypeScript 类型检查
bun test               # 回归测试套件
bun run build          # 构建浏览器资源（dist/app.js）
bun run serve          # 跳过构建直接启动
```

打包命令：`bun run release:pack` 生成 Bun 发行包（`.tar.gz` + `.sha256`），`bun run npm:pack` 在 `dist/npm/` 下生成可安装的 `.tgz`。升级时请保留 `OMO_WEB_DATA`（默认 `~/.omo-web`）与原有 OmO profile。

### 文档索引

| 文档 | 内容范围 |
| --- | --- |
| [使用详解](docs/usage.md) | 工作区与文件浏览、环境变量、密码／HTTPS／代理配置、CLI 互操作、命令与排查 |
| [GenUI 说明](docs/genui.md) 与 [示例 JSON](docs/genui-examples.json) | 36 种 v2 块类型、11 种表单字段、教学块、校验限制与已校验示例 |
| [Extra OmO Extension 与 ACP](docs/extra-omo-extension.md) | 一方能力、Extra 与仅限终端边界、启动自动启用、上下文组成采样与 ACP 配置 |
| [用户服务管理](docs/service.md) | `omo-web service` 命令、配置快照规则、Linux / Windows 行为差异与升级步骤 |
| [安装与发版](docs/install-release.md) | 源码安装、GitHub Releases 发行包、npm 启动器与维护者发版流程 |
| [分发选型](docs/distribution.md) | npm、GitHub Releases 与各渠道权衡说明 |
| [Web API](docs/web-api.md) 与 [对话分页说明](docs/transcript-paging.md) | 内部 HTTP / SSE 接口、认证 token 与有界历史分页 |
| [CLI 功能对照矩阵](docs/parity/local-cli-web-matrix.md) 与 [界面约定](DESIGN.md) | 本机 CLI 到 Web 的能力盘点与界面设计规范 |
| [发行说明](https://github.com/NekoCCN/OmO-Web/releases/latest) | 版本更新记录与发行资产下载 |

## 致谢与许可证

OmO Web 为 [OmO Native](https://github.com/code-yeongyu/oh-my-openagent)（基于 [Senpi](https://github.com/code-yeongyu/senpi) RPC）构建，会话与扩展分层思路参考了 [PI WEB](https://github.com/jmfederico/pi-web)，并可选集成 [Extra OmO Extension](https://github.com/NekoCCN/extra-omo-extension)。

本项目采用 [MIT 许可证](LICENSE)。打包产物保留所用第三方组件的许可原文（包括 `markdown-it`、`KaTeX`、`highlight.js`、`Zod`、`Teenyicons` 等）。

<div align="center">

# OmO Web & Extra OmO Extension

**面向 [OmO Native](https://github.com/code-yeongyu/oh-my-openagent)（当前目标 `5.1.108`）的浏览器工作台与扩展套件。**
在浏览器里继续终端会话，用专用面板管理提示词、会话模式、压缩阈值、子代理路由与 ACP 后端，并在桌面与手机端实时查看 DAG 与 GenUI 互动卡片。

[![npm 版本](https://img.shields.io/npm/v/omo-web?style=flat-square&logo=npm)](https://www.npmjs.com/package/omo-web)
[![GitHub 发行版](https://img.shields.io/github/v/release/NekoCCN/OmO-Web?style=flat-square&logo=github)](https://github.com/NekoCCN/OmO-Web/releases/latest)
[![Extra OmO Extension](https://img.shields.io/badge/Extra-NekoCCN%2Fextra--omo--extension-0f766e?style=flat-square&logo=github)](https://github.com/NekoCCN/extra-omo-extension)
[![MIT 许可证](https://img.shields.io/badge/license-MIT-2f81f7?style=flat-square)](LICENSE)
[![Bun >= 1.3](https://img.shields.io/badge/Bun-%E2%89%A51.3-fbf0df?style=flat-square&logo=bun&logoColor=14151a)](https://bun.sh)
[![支持平台：Linux | Windows](https://img.shields.io/badge/platforms-Linux%20%7C%20Windows-57606a?style=flat-square)](#平台支持)

[English](README.md) · **简体中文**

[快速上手](#快速上手) · [架构与边界](#架构与边界) · [会话接力](#会话续接与交接) · [工作台](#omo-web-工作台能力) · [Extra 联合指南](#extra-omo-extension-联合指南) · [GenUI](#genui-互动卡片) · [手机端](#移动端体验) · [后台与远程](#后台服务与远程安全) · [实机验收](#平台支持) · [文档](#文档与开发)

</div>

![深色桌面模式下的 OmO Web 工作台：左侧按工作区分组列出会话，中间是 Release readiness 对话与已成功的 render_genui 卡片（展示 MathML 极限公式与第 2 步分步推导），底部输入框包含模型、思考档、发送方式与提示词库，右侧停靠的运行详情面板展示上下文用量、上下文组成文本体积与自动压缩阈值控件](docs/images/readme-v040-overview.webp)

<p align="center"><sub>OmO Web 桌面工作台：左侧按项目切换会话，中间看对话与 GenUI，右侧查看运行详情与 Extra 管理控件。</sub></p>

OmO Web 为本机 [OmO Native](https://github.com/code-yeongyu/oh-my-openagent) 提供完整的浏览器工作台，[Extra OmO Extension](https://github.com/NekoCCN/extra-omo-extension) 则提供提示词库、会话模式、按模型设定的自动压缩阈值、子代理路由编辑、ACP 后端管理与终端界面增强。两者配合使用时，模型凭据、工具权限与会话日志依然留在本机，浏览器提供可视化管理面板，终端保留等效的斜杠菜单与命令行工具。

## 能力总览

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>会话跨端接力</strong><br/>
      用「<b>在 Web 继续</b>」接管 CLI 会话，在 Linux 上用「<b>跟随 CLI</b>」和「<b>CLI 实时</b>」查看或控制终端会话，用「<b>转到 CLI</b>」交回终端，或通过「<b>分支</b>」「<b>复制</b>」另开思路。 <a href="#会话续接与交接">查看详情</a>
    </td>
    <td width="50%" valign="top">
      <strong>Extra：8 个包内扩展选用 7 个</strong><br/>
      OmO Web 从 Extra 的 8 个扩展中加载 7 个（排除 <code>herdr-status</code>）：其中 5 个通过结构化 RPC 映射为工作台管理面板，2 个聚焦终端界面并保留只读查询。 <a href="#extra-omo-extension-联合指南">查看详情</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>项目、文件与流式交互</strong><br/>
      按工作区整理会话、向前翻阅长历史、附带最多 4 张图片、通过 <code>send_file</code> 断点续传下载助手产物、流式引导或排队，并在对话内直接回答原生提问。 <a href="#omo-web-工作台能力">查看详情</a>
    </td>
    <td width="50%" valign="top">
      <strong>子代理、路由与混合 DAG</strong><br/>
      在网页端编辑与新建原生角色/分类路由、配置 ACP 绑定与思考档覆盖、编排原生与 ACP 混合 DAG，并在悬浮阅读器查看子代理 Markdown 输出。 <a href="#子代理模型路由与-dag">查看详情</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>GenUI v2 互动卡片</strong><br/>
      支持 63 种块类型、5 种图表模式、11 种表单字段与互动教学，全部交互仅在浏览器本地执行。 <a href="#genui-互动卡片">查看详情</a>
    </td>
    <td width="50%" valign="top">
      <strong>移动端、主题与后台服务</strong><br/>
      窄屏抽屉式交互、5 套配色与浅色/深色/跟随系统主题，以及 Linux <code>systemd --user</code> 和 Windows 无弹窗任务计划程序的用户级后台服务。 <a href="#后台服务与远程安全">查看详情</a>
    </td>
  </tr>
</table>

## 架构与边界

![OmO Web 与 Extra 三层协同架构图：浏览器工作台、本地 Bun Web 服务与私有原生宿主、以及目标 5.1.108 的 OmO Native 与 Extra 7/8 扩展分层](docs/images/readme-architecture-zh.svg)

<p align="center"><sub>三层架构：OmO Web 负责浏览器前端界面，Bun 服务端运行私有 stdio RPC 宿主，OmO Native 与 Extra 管理本机模型、权限和扩展逻辑。</sub></p>

## 快速上手

### 前提条件

- **[Bun 1.3+](https://bun.sh/docs/installation)**（`>=1.3.0`），用于运行 OmO Web 服务端。
- **[OmO Native](https://github.com/code-yeongyu/oh-my-openagent)**（本机 `omo` Native CLI，不是旧版 OpenCode 插件；当前目标版本 **5.1.108**），且已配置可用模型。
- **Node.js 18+**，仅在使用 npm 全局终端启动器（`omo-web`）时需要。

### 1. 安装并启动 OmO Web

```sh
npm install -g omo-web
cd /path/to/your/project
omo-web
```

在启动器里选好工作目录，点「**启动 Web**」，再打开终端给出的地址（默认 `http://127.0.0.1:4317`）。需要明确打开菜单时运行 `omo-web tui`；编写脚本或无交互启动时运行 `omo-web serve`，通过环境变量指定监听地址、端口与工作区。

如果需要从源码检出运行，或下载带 SHA-256 校验的 Bun 发行包，见[安装与发版](docs/install-release.md)与[分发选型](docs/distribution.md)。

### 2. 启用 Extra OmO Extension

根据你从浏览器还是终端进入，有两种启用方式：

- **OmO Web 自动复用与安装：** Web 每次启动都会检查 Native 配置目录（依次读取 `OMO_WEB_CLI_AGENT_DIR`、`OMO_CODING_AGENT_DIR`、`SENPI_CODING_AGENT_DIR`、`PI_CODING_AGENT_DIR`，或默认 `~/.omo/agent`）。若该目录已存在通过来源与清单校验的 `NekoCCN/extra-omo-extension` 检出，Web 直接复用且不覆盖 CLI 扩展筛选设置；若缺失，Web 仅尝试在约 22 秒启动预算内安装[固定版本 `cc9331c`](https://github.com/NekoCCN/extra-omo-extension/tree/cc9331cdfb1e5aca9e4bf77cdf8b5219893cff1b)，不会自动安装新版 ACP 适配器。
- **OmO CLI / TUI 独立安装：** 在终端执行以下命令，然后重启 OmO 或在空闲会话运行 `/reload`，即可加载 [`package.json`](https://github.com/NekoCCN/extra-omo-extension/blob/main/package.json) 里的全部 8 个扩展：

```sh
omo install git:github.com/NekoCCN/extra-omo-extension
```

如果只想在终端 CLI 加载其中某一个扩展，可在 Native `settings.json` 的包配置里显式指定路径：

```json
{
  "packages": [
    {
      "source": "git:github.com/NekoCCN/extra-omo-extension",
      "extensions": ["extensions/agent-detail-style/index.js"]
    }
  ]
}
```

> [!NOTE]
> 若设置了离线环境变量（`OMO_OFFLINE`、`SENPI_OFFLINE`、`PI_OFFLINE`）、另一启动实例持有 `web-extra-install.lock`、来源校验未通过或安装超时失败，OmO Web 仍会正常启动，仅暂不显示 Extra 入口。会话接力、文件浏览、上下文组成采样与 GenUI 均可独立工作。

## 会话续接与交接

![会话接力与 ACP 派发边界对比图：展示终端与浏览器之间的共享日志交接以及 ACP 配置生效与派发流程](docs/images/readme-continuity-acp-zh.svg)

当 Web 与本机 CLI 使用同一个 OmO profile 时，两者共享同一套原生会话日志目录：

1. 运行 `omo-web`，选择工作目录、检查「**访问设置**」，然后点击「**启动 Web**」（Linux 和 Windows 也可在「**后台服务**」管理独立后台实例）。
2. 打开网页后进入侧栏「**会话管理**」，选中工作目录与对应 CLI 记录，点击「**在 Web 继续**」（若该会话仍在终端打开，先退出终端会话以通过原生持有者检查）；若要新建对话则点「**新会话**」。
3. 需要回到终端时，等待当前回合和所有待答问题结束，点击「**会话管理 -> 转到 CLI**」释放会话，再在终端执行页面给出的命令。

| 目标 | 操作入口 | 实际行为 |
| --- | --- | --- |
| 把终端会话接到浏览器继续 | **在 Web 继续** | 接管共享会话日志；需先退出原终端中的该会话以通过原生持有者检查。 |
| 在 Linux 上查看终端里的对话 | **跟随 CLI** | 只读查看已授权工作区中正在运行的终端会话。 |
| 在 Linux 上控制实时终端会话 | **CLI 实时** | 连上已开启 Native 控制的终端，查看回复、发消息或停止当前轮；私密提示仍在终端处理。 |
| 保留原会话另试其他思路 | **分支 / 复制** | 从已有消息处开分支，或复制当前分支到独立 Web 会话，原会话保持不动。 |

交接前请先完成当前回合并答复待处理提问。超出默认按工作区目录分桶布局的自定义 `sessionDir` 覆盖路径不支持共享发现。

## OmO Web 工作台能力

### 会话历史、工作区与文件

- **找回所需对话：** 侧栏按工作目录分组展示会话；「**会话管理**」按真实 CLI 日志列出记录，同名会话也能区分开。先预览再恢复，长对话可通过「**加载更早消息**」向前分页翻阅。
- **整理侧栏与清理历史：** 「**暂停**」停止当前回合并清空队列，同时保留草稿；「**从 Web 移除**」仅把条目移出侧栏。Linux 与本地 NTFS 的 Windows x64 上，可用「**从 CLI 删除**」将空闲日志移入 `.omo-web-trash/` 以便找回。
- **浏览目录与收发文件：** 用「**打开目录**」浏览本机文件夹，再点「**用于会话**」加入当前工作区列表。每条消息可附带最多 4 张 PNG、JPEG、GIF 或 WebP 图片（每张约 2 MiB）。在对话里让助手使用 `send_file` 发送工作区产物，即可点击下载并支持 HTTP 断点续传。
- **临时网页：** 配置允许访问的本机或局域网 HTTP 服务后，可通过 [`send_link`](docs/usage.md#临时网页-send_link) 在登录后的工作台打开交互预览。默认关闭，OmO Web 重启后链接失效。
- **可读的对话排版：** 回复支持 Markdown、TeX 公式、代码高亮、表格、脚注与任务列表。连续的只读探查调用会自动折叠为分组卡片，展开即可查看每次调用的参数与结果。

<table align="center">
  <tr><th>会话历史预览</th><th>上下文与压缩阈值</th><th>后台任务</th></tr>
  <tr>
    <td><img src="docs/images/readme-session-preview.webp" width="250" alt="会话历史预览，可点击加载更早消息" /></td>
    <td><img src="docs/images/readme-context-threshold.webp" width="250" alt="上下文用量条与自动压缩阈值滑杆及数字输入框" /></td>
    <td><img src="docs/images/readme-background-jobs.webp" width="250" alt="后台面板列出 Shell 任务与监视器状态" /></td>
  </tr>
</table>

<details>
<summary>查看中文界面下的工具账本与工作台全貌</summary>

<p align="center"><img src="docs/images/tool-ledger.webp" width="420" alt="中文界面的分组探查工具卡片、Todo 初始化列表与 Bash 输出" /></p>
<p align="center"><img src="docs/images/workbench-showcase.webp" width="760" alt="中文深色桌面工作台：左侧包含 CLI 实时、CLI 历史与跟随 CLI，中间显示工具账本与 Todo，右侧展示三波次 DAG 运行图" /></p>

</details>

### 实时运行、上下文与斜杠命令

助手回复实时流式输出。回合真正运行时，「**引导当前轮**」调整当前执行方向，「**本轮后发送**」排入队列等待当前轮结束；若当前轮已停或会话空闲，保持这两种模式发送会直接开启普通新一轮。原生确认、单选/多选、文本输入与结构化问题均可直接在对话内回答，私密凭据或终端审批仍留在本机 CLI。OmO Web 不改动工具审批权限，工具行为仍由 OmO Native 控制。

| 打开位置 | 包含功能 |
| --- | --- |
| 输入框「**选项**」 | 切换模型与思考档、选择发送方式、打开**提示词库**（宽屏直接与模型控件并列展示）。 |
| **会话管理 -> 运行设置** | 切换实时会话模式、模型支持的快速模式、会话级自动压缩开关与手动压缩。 |
| **运行详情 -> 概览** | 查看上下文使用率与压缩触发线；展开**上下文组成**查看当前分支按采样文本 UTF-8 体积计算的各部分大小、条数与活跃工具数（非分项 token 计费）；以及 Extra **自动压缩**阈值调节。 |
| **运行详情 -> 子代理 / DAG** | 搜索与编辑原生角色/分类及 ACP 绑定、派发 ACP 代理、在悬浮阅读器查看输出、查看或新建混合 DAG。 |
| **运行详情 -> 待办 / 后台** | 查看当前与历史待办、Shell 后台任务、监视器、分支记忆以及当前项目的 `AGENTS.md`。 |
| **运行详情 -> 能力** | 查看当前会话注册的命令、扩展与 MCP 服务，以及集中管理 **ACP 后端**。 |

在空输入框输入 `/` 或 `$` 可即时检索命令与技能，按 Enter 或 Tab 填入草稿；需要完整命令选择器或切换命令模式时，打开**会话管理 -> CLI 兼容**。

<details>
<summary>常用内置斜杠快捷命令</summary>

| 需求 | 命令 |
| --- | --- |
| 新建、恢复或重命名会话 | `/new`、`/resume`、`/rename`（别名 `/name`） |
| 查看会话详情或分支树 | `/session`、`/tree` |
| 从当前位置分支或复制 | `/fork`、`/clone` |
| 切换模型、思考档、快速模式或手动压缩 | `/model`、`/thinking`、`/fast`、`/compact` |
| 打开当前会话运行设置或复制最后回复 | `/settings`（别名 `/setting`）、`/copy` |
| 查看待办、子代理、DAG 或项目规则 | `/todo`、`/tasks`、`/dag`、`/rules` |
| 打开命令与快捷键参考 | `/help`、`/hotkeys` |

</details>

### 子代理、模型路由与 DAG

<table align="center">
  <tr><th>Native 与 ACP 路由</th><th>混合 DAG 编辑器</th><th>子代理输出阅读器</th></tr>
  <tr>
    <td><img src="docs/images/readme-acp-routes.webp" width="250" alt="角色与分类列表并排展示 Native 模型与 ACP 绑定" /></td>
    <td><img src="docs/images/readme-dag-editor.webp" width="250" alt="DAG 编辑器为 ACP 节点与 Native 节点分别指定路由和模型" /></td>
    <td><img src="docs/images/readme-agent-reader.webp" width="250" alt="子代理悬浮阅读器显示最终回复与工具调用活动" /></td>
  </tr>
</table>

<details>
<summary>查看运行中的两波次 DAG 与工具输出</summary>

![OmO Web 桌面截图：左侧分组工具输出与右侧两波次运行中 DAG](docs/images/readme-desktop.webp)

</details>

- **配置路由与模型：** 在**运行详情 -> 子代理 -> 角色与分类**搜索并排展示的原生模型与 ACP 绑定，直接修改原生模型、思考档与描述，配置或清除 ACP 绑定，或点击「**新建路由**」创建自定义角色与分类。
- **编排混合 DAG：** 在**运行详情 -> DAG -> 新建 DAG** 为每个节点设置路由、模型、任务描述与前置依赖。同一张图可混用原生路由与 ACP 路由，且不改动主会话模型或当前聊天草稿；不支持覆盖模型的路由会显示为沿用路由配置。
- **忙碌可读、空闲派发：** 会话生成期间仍可查看概览、上下文组成、角色与分类、ACP 代理并填写新 DAG 表单；所有保存、清除与派发操作都等待当前回合结束再执行。
- **同屏阅读子代理输出：** 从「**ACP 代理**」派发外部代理或在运行记录中点击任务，即可在同页悬浮阅读器中查看 Markdown 输出与工具执行记录。

## Extra OmO Extension 联合指南

### 8 个包内扩展与 Web 的 7 选分界：管理面 vs 终端 UI

![Extra OmO Extension 8 个扩展与 Web 7 选分界图：5 个管理与配置扩展映射为 Web 工作台面板，2 个终端界面扩展保留只读命令查询，1 个 herdr-status 未接入 Web](docs/images/readme-extra-matrix-zh.svg)

`extra-omo-extension` 的 `package.json` 一共声明了 **8 个扩展**。OmO Web 启动时会从这 8 个里显式选用 **7 个**（`acpagent`、`agent-detail-style`、`auto-compact`、`planning-guide`、`prompts`、`sidebar-density`、`subagent-model`），并排除 `herdr-status`。在已选用的 7 个扩展中，**5 个管理与配置扩展**通过结构化 Native RPC（`omo.web.extra` 与 Web ACP/Extra 桥接）直接成为工作台面板；另外 **2 个终端界面扩展**的 `pi-tui` 视觉渲染仍留在 CLI，由 Web 用浏览器原生视图替代，同时保留只读状态查询命令。

| 扩展名 | Web 启动选用 | 归属与分工 | 在 OmO Web 的呈现 | 在 OmO TUI / `omo-ext` CLI 的呈现 |
| --- | --- | --- | --- | --- |
| `prompts` | 已选用 | **管理面板（RPC）** | 输入框「**选项**」-> **提示词库**（宽屏与模型控件并列） | `/prompts` 菜单与 `omo-ext prompts` |
| `planning-guide` | 已选用 | **管理面板（RPC）** | **会话管理 -> 运行设置 -> 会话模式**（`omo`/`standard`/`bot`；受限模式仅提示终端命令） | `/mode`、`omo-ext mode` 与 `omo-session --session-mode` |
| `auto-compact` | 已选用 | **管理面板（RPC）** | **运行详情 -> 概览 -> 自动压缩** 滑杆与预览 | `/auto-compact` 选择器与 `omo-ext auto-compact` |
| `subagent-model` | 已选用 | **管理面板（RPC）** | **运行详情 -> 子代理 -> 角色与分类**（编辑、新建路由、ACP 绑定） | `/subagent-model` 菜单与 `omo-ext subagent-model` |
| `acpagent` | 已选用 | **管理面板（RPC）** | **运行详情 -> 能力 -> ACP 后端**、**子代理 -> ACP 代理** 与 **DAG** 选模 | `/acp-model`（「模型列表」）、`acp_models` 工具与 `omo-ext acp-model` |
| `agent-detail-style` | 已选用 | **终端 UI + 只读查询** | 由 Web 自带悬浮子代理阅读器与分组工具折叠承载；`/agent-detail` 可在 CLI 兼容只读查询 | `pi-tui` 下固定尺寸 **AGENTS** 滚动弹窗及长回复/工具组分别折叠 |
| `sidebar-density` | 已选用 | **终端 UI + 只读查询** | 由 Web 自带侧栏与「**待办 / 后台**」标签页承载；`/actions` 与 `/background` 可只读查询 | `pi-tui` 下紧凑工具/TODO 行、最多 8 个 **AGENTS** 及 **BACKGROUND** / `/actions` 弹窗 |
| `herdr-status` | **未选用** | **仅终端 UI** | Web 启动清单不加载该扩展（Web 侧 Herdr 仅在存在快照时做只读状态展示） | 当 `HERDR_ENV=1` 时在 Herdr 窗格应用已安装的 `sakura-nocturne` 主题 |

### 提示词库（`prompts` / `/prompts`）

- **按 profile 跨项目共享：** 提示词保存在 agent 配置目录下的 `prompts.json` 中，跟随 OmO profile 共享，不绑定单个 Git 仓库。
- **默认停用与两种注入时机：** 新增条目默认停用。开启后可选「**会话首轮及每次压缩后的第一轮**」（`start-and-compact`）或「**每个正常回合**」（`always`）。子代理与后台投递轮不会注入这些提示词。
- **清晰边界：** 启用后的提示词追加到宿主系统提示中，不会改写 `AGENTS.md`、不会授予权限，也不会为管理提示词库而调用模型；同时与 `planning-guide`（`/mode`）互相独立。

### 会话模式与受限启动模式（`planning-guide` / `/mode`）

在**会话管理 -> 运行设置 -> 会话模式**或 `/mode` 中，可以在运行中的会话里即时切换 **`omo`**（规划检查点与编排指引）、**`standard`**（纯指令模式，不附加规划覆盖）与 **`bot`**（将工作区编辑与命令行执行委派给原生任务）。

另外四种受限模式必须使用独立进程启动（`omo-session --session-mode <mode>` 或 `omo --session-mode <mode>`），启动时会绕过 ACP overlay 与自动加载的用户扩展、禁用 OmO 可选插件，并使用隔离的启动设置副本。在 OmO Web 中选择这四种模式时，页面仅提示对应的终端命令，不会改写当前 Web 会话：

| 受限模式 | 允许使用的代理工具 | 启动资源限制 |
| --- | --- | --- |
| `liner` | 除 `eval` 外的常规内置工具；禁止原生 Task、DAG、workpool 与 ACP 派发 | 禁用命令 Hook 与规则 Hook；保留原生 MCP 与普通 Skill |
| `chat` | 仅只读与搜索工具（`read`、`grep`、`find`、`ls`，以及已注册的 `web_search`、`webfetch`）；拒绝直接 Shell 输入 | 可加载原生 Hook、MCP 与普通 Skill |
| `pure` | 常规内置编程工具（含 Shell 与文件编辑） | 禁用 MCP、Skill、命令 Hook 与规则 Hook |
| `purechat` | 与 `chat` 相同的只读/搜索上限并拒绝 Shell | 与 `pure` 相同的无外部资源启动限制 |

### 按模型配置自动压缩（`auto-compact` / `/auto-compact`）

在**运行详情 -> 概览**顶部可查看当前模型的自适应基准上限，并用滑杆或数字框设置 `40%` 到该基准上限之间的整数百分比，预览预留 token 数，使用 Native 文件锁保存到用户配置或恢复默认。保存配置不会立即执行压缩，项目级配置仍可能覆盖用户级设置。Web 把它放在**上下文组成**下方（按当前分支最近一次活跃回合采样系统提示、消息与工具结果的 UTF-8 文本体积，而非分项 token 归因）。

### 子代理路由、ACP 后端与单次派发（`subagent-model` 与 `acpagent`）

- **manifest 开关与原生角色注册相互独立：** 在**能力 -> ACP 后端**（`/acp-model`）启用或禁用后端只修改 ACP manifest 中的 `disabledBackends`，不会修改 `omo.json` 的角色注册。被禁用的后端仍保留在 manifest 中，因此直接外部角色（`external-*`）与绑定到该后端的原生角色/分类会直接 fail-closed，绝不回退到原生路由；`/subagent-model` 会阻止新建指向已禁用后端的绑定，但仍允许查看或清除已有绑定。
- **三层互不覆盖的路由规则：**
  1. **直接外部角色默认模型（`managedModels`）：** 通过 `/acp-model` `set` 或 **ACP 后端**面板为已声明托管的外部角色设置默认模型。
  2. **原生角色与分类显式绑定（`roleBindings`、`categoryBindings`）：** 通过 `/subagent-model` 或**子代理 -> 角色与分类**绑定到外部后端、模型与可选思考档覆盖。
  3. **单次 Task / DAG 选模派发：** 在单次 Task、批量 Task 或 DAG 节点传入 `model: "acp:<external-role>/<exact-model-id>"`（或在 Web **ACP 代理** / **DAG 编辑器**直接选择）。模型 ID 中的斜杠与冒号原样保留，切换不同模型时自动丢弃原绑定的 Thinking，不写入 manifest 也不会污染主 `/model` 列表。
- **模型发现与 `acp_models` 工具：** TUI 中打开 `/acp-model` 会进入跨后端可搜索的「**模型列表**」；会话中模型也可在用户要求时调用只读工具 `acp_models`（`runs: "brain"`）。列表仅包含适配器在预检中实际通告的模型，不会加入主会话模型选择器。
- **免费预检与确认后实跑：** `list`、`models`、`acp_models` 与默认 `health` 不发送任何模型请求；只有显式确认验证（RPC/CLI 同时传 `verify: true` 与 `confirm: true`，或在 Web/TUI 弹窗确认）才会发送一次真实请求，可能产生费用或额度消耗。
- **manifest 修改需重启生效：** 保存配置后回执标记 `scope: "next_staged_runtime"` 与 `restartRequired: true`，需重启 staged OmO 运行时才对后续任务生效，运行中的会话与任务保持启动时配置。
- **预设与 staged 运行时准备：** Extra 内置 Qoder CLI、Qoder CLI CN 与终端版 CodeBuddy Code 预设（不含 WorkBuddy 桌面端；直接外部角色不要配置 `prompt`）。要真正派发 ACP 任务，需按 [Extra 与 ACP 指南](docs/extra-omo-extension.md) 准备兼容运行时与 `OMO_EXTERNAL_SUBAGENTS_MANIFEST`。固定版本 `cc9331c` 适配 Native `5.1.108`。外部 ACP 派发仍需单独准备运行环境与清单。若默认配置目录 `~/.omo/agent` 下存在匹配且通过校验的 TUI ACP 运行时，Web 会自动尝试复用；也可在 `omo-web tui` -> **「Native 运行时」** 选择启动器与清单，或在 `omo-web serve` 设置 `OMO_WEB_BIN` / `OMO_WEB_NATIVE_SCRIPT`。

### 无头命令行（`omo-ext`）与原生 RPC

在完成依赖安装的 `extra-omo-extension` 检出目录中，无需进入 TUI 即可调用同样的数据接口与只读查询：

```sh
node bin/omo-ext.js mode
node bin/omo-ext.js prompts --data '{"action":"list"}' --json
node bin/omo-ext.js auto-compact --data '{"action":"preview","percent":45}'
node bin/omo-ext.js subagent-model --data '{"kind":"external"}' --json
node bin/omo-ext.js acp-model --data '{"action":"models"}' --json
node bin/omo-ext.js acp-model --data '{"action":"health","role":"external-example"}' --json
```

Native RPC 调用方可通过 `prompt` 发送带 `--json` 的斜杠命令并解析 `OMO_EXT_V1 ` 通知回执。完整字段、错误码与回执结构见 Extra 的[接口参考文档](https://github.com/NekoCCN/extra-omo-extension/blob/main/docs/interfaces.md)。

## GenUI 互动卡片

![浅色桌面对话中的 GenUI 互动流程图 Can we release?：顶部是包含 Open change、Checks pass?、已选中的 Fix failures（带虚线 Rerun 回环）和 Ready to merge 的 SVG 流程图，下方是对应的交互式节点卡片与 Fix failures 详情区中的 Rerun 跳转按钮](docs/images/readme-v040-genui-flow.webp)

<p align="center"><sub>浅色模式下的 GenUI 互动流程图：沿失败分支查看修复步骤，再在卡片内直接跳回检查节点。</sub></p>

GenUI v2 提供 **63 种块类型**、**5 种图表模式**、**11 种表单字段**与 **15 组示例**。Web 助手可直接在段落之间写 `genui` JSON 代码块，也可调用 `render_genui`（每张卡片上限 16 KiB）。

| 场景分类 | 包含的块类型 |
| --- | --- |
| **视觉讲解** | [结构与关系](docs/genui-relations.json)、[视觉排版](docs/genui-studio.json)、[互动练习](docs/genui-practice.json)、[数理和计算机图解](docs/genui-diagrams.json)。 |
| **教学与技术讲解** | 离线 KaTeX MathML 公式（`math`）、分步推导（`derivation`）、交互式 SVG 流程图（`flowchart`，支持连线、回环与分支跳转）、算法轨迹（`algorithm-trace`）、单选小测（`quiz`）与闪卡（`flashcard`）。 |
| **互动探索** | 用 `sequence` 追踪消息顺序，用 `snapshot` 查看状态变化，用 `experiment` 切换参数样本并对比结果。 |
| **数据分析与决策** | `metrics`、`chart`、`donut`、`heatmap`、`score-matrix`、`histogram`、`range`、`gauge`、`progress`、支持搜索/排序/筛选的 `table`、`comparison`、`callout`、`facts`、`ranked-list`、`quote`、`code`、`diff` 与实时回显 `preview`。 |
| **工作流、布局与表单** | `stepper`、`checklist`、`kanban`、`schedule`、`timeline`、响应式 `columns`、`tabs`、`section`、`group`，以及草稿表单（`submitLabel`）、仅本地试算表单（`previewOnly: true`）与 `choices`。 |

直接在 Web 对话里尝试这句提示：

> 用 GenUI 做一张发布验收卡：先给通过和失败数，再放一张能按平台筛选的失败表。发布清单让我在浏览器里勾；另加一个草稿表单，选平台、写跟进事项，填好后我自己检查再发。

标签切换、表格筛选、勾选清单、推导步进、流程图跳转与 `previewOnly` 试算全部在浏览器本地运行，不执行代码也不自动发消息。草稿表单只会把整理好的文本填回输入框，等你核对后再点**发送**。

<p align="center"><img src="docs/images/readme-genui-charts.webp" width="580" alt="GenUI 发布验收卡，带标签页、每周吞吐面积图与发布进度堆叠条形图" /></p>

完整规范、校验限制与可复制示例见 [GenUI 说明](docs/genui.md)与 [genui-examples.json](docs/genui-examples.json)。

## 移动端体验

<div align="center">
<table>
  <tr>
    <th align="center">互动卡片与紧凑输入框（浅色）</th>
    <th align="center">覆盖在对话上的会话抽屉（深色）</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/readme-v040-mobile-genui.webp" width="300" alt="手机浅色模式下的 OmO Web：Can we release? GenUI 流程图选中 Fix failures，下方堆叠节点控件，底部为紧凑输入框" /></td>
    <td align="center"><img src="docs/images/readme-v040-mobile-sessions.webp" width="300" alt="手机深色模式下的 OmO Web：会话抽屉覆盖在变暗的对话上，列出 Release Studio 的会话条目" /></td>
  </tr>
</table>
</div>

<p align="center"><sub>真实移动端视口截图（390x920 CSS 像素，2x DPR，触控模拟），展示同一会话的浅色与深色布局。</sub></p>

在手机和窄屏设备上，左右侧栏收进顶栏按钮，对话区保持全宽，**运行详情**以覆盖抽屉展开。**模型**、**思考档**、**发送方式**与**提示词库**（Extra 可用时）在窄屏收在输入框「**选项**」内，宽屏桌面则直接与模型控件并列。浅色/深色/跟随系统外观、5 套配色以及简体中文/English 语言切换统一放在顶栏「**外观与语言**」弹窗。

## 后台服务与远程安全

### 当前用户的后台服务

安装 npm CLI 后，可以将 OmO Web 注册为当前登录用户的后台服务，无需 `root` 或管理员权限：

```sh
omo-web service register    # 注册服务、立即启动，并配置当前用户登录后自动启动
omo-web service start       # 启动已注册的服务
omo-web service status      # 查看操作系统服务管理器中的注册与运行状态
omo-web service restart     # 重启服务并重载启动器设置或就地升级后的程序
omo-web service stop        # 停止服务（保留注册项与用户数据）
omo-web service unregister  # 移除服务注册（保留 OMO_WEB_DATA 与 OmO profile）
```

Linux 使用 `systemd --user`，Windows 使用当前用户的任务计划程序且启动时不弹出控制台窗口。浏览器里的「**重启 OmO**」只重启 Native 引擎子进程，更新 Web 程序或重新读取访问设置请运行 `omo-web service restart`。如果旧的 Windows 任务仍直接调用 `node.exe`，升级后请按[服务升级步骤](docs/service.md#修改配置与版本升级)重新注册，以切换为无弹窗启动器。

### 从其他设备访问

默认监听地址为 `127.0.0.1:4317`，仅限本机浏览器访问。要从手机或另一台电脑连接时，在「**访问设置**」选择监听网卡、开启访问密码，并选择直连 HTTPS 或反向代理。用 `omo-web password-file <路径>` 可生成私密密码文件；反向代理设置 `OMO_WEB_PROXY_ORIGIN`，直连 TLS 则配置 `OMO_WEB_ORIGIN`、`OMO_WEB_TLS_CERT` 与 `OMO_WEB_TLS_KEY`。完整配置示例见[远程访问与反向代理配置](docs/usage.md#密码与远程访问)。模型密钥与工具权限始终保留在宿主机。

## 平台支持

| 平台 | 目标基线与已记录实测证据 |
| --- | --- |
| **Native 目标** | 当前 OmO Native 适配目标为 **5.1.108**（Senpi `2026.12.12`）。Web 首次缺包自动安装固定到 `cc9331c`，支持为 `5.1.108` 构建 ACP 运行环境。详情与 `bwrap` 联调复现命令见 [Extra 与 ACP 指南](docs/extra-omo-extension.md)。 |
| **Linux** | 交互式启动器、会话接力、**CLI 实时**与**跟随 CLI**、`systemd --user`、日志批量清理到 `.omo-web-trash/` 与 GenUI。已在 Native `5.1.108` / Senpi `2026.12.12` 上确认通过实时上下文组成采样、普通原生任务路由、Extra 管理操作，以及配合新版适配器的「普通任务 -> ACP -> 普通任务」混合 DAG 联调（使用本地模拟后端，不代表厂商账号已验证）。 |
| **Windows 11 x64** | 在基线 `0.1.41`（`a654bbe`）与 OmO Native `5.1.99` / Senpi `2026.12.5` 上完成端到端验收：npm 启动器、无弹窗任务计划程序后台服务、首次会话、流式回复、重启恢复与 CLI 交接；Chrome 扩展回归 **163 项通过**，覆盖会话管理与总览、目录浏览、附件与下载、运行详情、子代理、DAG、GenUI 及桌面/手机布局。见 [Windows 实机验收](docs/windows-acceptance.md)。 |
| **Extra 历史实测基线** | 早期 TUI 扩展（`agent-detail-style`、`sidebar-density`、`subagent-model`、`auto-compact`、`planning-guide`、`herdr-status`）于 OmO Native `5.1.81` / Senpi `2026.11.19-5` 验证；`/prompts`、ACP overlay 构建、Web Extra 管理面板、上下文采样与 Task/DAG 于隔离的 Native `5.1.99` / Senpi `2026.12.5` 与本地测试后端验证。 |

## 文档与开发

### 从源码构建与测试

**OmO Web：**

```sh
bun install --frozen-lockfile
bun run check          # TypeScript 类型检查
bun test               # 回归测试套件
bun run build          # 构建浏览器资源（dist/app.js）
bun run serve          # 跳过构建直接启动
```

使用 `bun run release:pack` 生成 Bun 发行包（`.tar.gz` + `.sha256`），或用 `bun run npm:pack` 在 `dist/npm/` 生成可安装的 `.tgz`。升级时请保留 `OMO_WEB_DATA`（默认 `~/.omo-web`）与原 OmO profile。

在 Windows 上打包后，可运行 `pwsh -NoProfile -File scripts/verify-windows-installed.ps1` 用隔离 profile 验证安装后的启动器、任务计划程序完整生命周期与首次 Native 会话创建（需 `PATH` 上有 `omo.exe`，不发送模型请求）。

**Extra OmO Extension（本地检出）：**

```sh
bun install
bun run test           # 使用本地夹具运行，不调用模型
```

将 `OMO_EXTERNAL_SUBAGENTS_TEST_SOURCE` 设为已安装 `omo-ai` 包的绝对路径，可连同 Native 构建与 RPC 集成测试一起运行。

### 文档索引

| 文档 | 内容范围 |
| --- | --- |
| [使用详解](docs/usage.md) | 工作区与文件浏览、环境变量、密码/HTTPS/代理配置、CLI 互操作、命令与排查 |
| [Extra OmO Extension 与 ACP](docs/extra-omo-extension.md) | 一方能力、Extra 与仅限终端边界、启动自动启用、上下文组成采样与 ACP 配置 |
| [GenUI 说明](docs/genui.md) 与 [示例 JSON](docs/genui-examples.json) | 63 种 v2 块类型、11 种表单字段、教学块、校验限制与已校验示例 |
| [用户服务管理](docs/service.md) 与 [Windows 实机验收](docs/windows-acceptance.md) | 服务命令、配置与升级步骤；实测范围与复跑命令 |
| [安装与发版](docs/install-release.md) 与 [分发选型](docs/distribution.md) | 源码、GitHub Releases、npm 启动器、各分发渠道权衡与维护者发版流程 |
| [Web API](docs/web-api.md) 与 [对话分页说明](docs/transcript-paging.md) | 内部 HTTP / SSE 接口、认证 token 与有界历史分页 |
| [CLI 功能对照矩阵](docs/parity/local-cli-web-matrix.md) 与 [界面约定](DESIGN.md) | 本机 CLI 到 Web 的能力盘点与界面设计规范 |
| [Extra 接口参考](https://github.com/NekoCCN/extra-omo-extension/blob/main/docs/interfaces.md) 与 [ACP 桥接指南](https://github.com/NekoCCN/extra-omo-extension/blob/main/extensions/external-subagents/README.md) | `omo-ext` CLI、Native RPC 回执、受限模式、`/acp-model`、`acp_models` 与单次派发 |
| [发行说明](https://github.com/NekoCCN/OmO-Web/releases/latest) | 版本更新记录与发行资产下载 |

## 致谢与许可证

OmO Web 为 [OmO Native](https://github.com/code-yeongyu/oh-my-openagent)（基于 [Senpi](https://github.com/code-yeongyu/senpi) RPC）构建，会话与扩展分层思路参考了 [PI WEB](https://github.com/jmfederico/pi-web)，并与 [Extra OmO Extension](https://github.com/NekoCCN/extra-omo-extension) 集成。

本项目采用 [MIT 许可证](LICENSE)。打包产物保留所用第三方组件的许可原文（包括 `markdown-it`、`KaTeX`、`highlight.js`、`Zod`、`Teenyicons` 等）。

<div align="center">

# OmO Web

**在浏览器里继续你的 [OmO Native](https://github.com/code-yeongyu/oh-my-openagent) 会话。**
从一个窗口管理多个项目，边聊边看工具、子代理和任务进度。需要时，回到终端接着做。

[![npm 版本](https://img.shields.io/npm/v/omo-web?style=flat-square&logo=npm)](https://www.npmjs.com/package/omo-web)
[![GitHub 发行版](https://img.shields.io/github/v/release/NekoCCN/OmO-Web?style=flat-square&logo=github)](https://github.com/NekoCCN/OmO-Web/releases/latest)
[![MIT 许可证](https://img.shields.io/badge/license-MIT-2f81f7?style=flat-square)](LICENSE)
[![Bun >= 1.3](https://img.shields.io/badge/Bun-%E2%89%A51.3-fbf0df?style=flat-square&logo=bun&logoColor=14151a)](https://bun.sh)
[![支持平台：Linux | Windows](https://img.shields.io/badge/platforms-Linux%20%7C%20Windows-57606a?style=flat-square)](#平台支持)

[English](README.md) · **简体中文**

[快速上手](#快速上手) · [会话接力](#会话续接与交接) · [工作台](#工作台能力) · [GenUI](#genui-互动卡片) · [手机端](#移动端体验) · [后台服务](#后台服务与远程安全) · [实机验收](#平台支持) · [文档](#文档与开发)

</div>

![深色桌面模式下的 OmO Web 工作台：左侧按工作区分组列出会话，中间是 Release readiness 对话与已成功的 render_genui 卡片（展示 MathML 极限公式与第 2 步分步推导），底部输入框包含模型、思考档、发送方式与提示词库，右侧停靠的运行详情面板展示上下文用量、上下文组成文本体积与自动压缩阈值控件](docs/images/readme-v040-overview.webp)

<p align="center"><sub>桌面工作台：左侧切换项目，中间看对话，右侧看运行详情。</sub></p>

OmO Web 直接连接你已经在用的本机 OmO Native。浏览器负责界面，Native 继续管理模型、凭据、工具权限和会话日志。

## 能力总览

| 模块 | 你可以直接做什么 |
| --- | --- |
| **会话接力** | 在终端和浏览器之间接着同一份会话工作，也可以从已有消息开分支或复制整条会话。 |
| **项目与文件** | 按目录切换项目、翻阅长对话、浏览本机目录、附图，或直接下载助手交付的文件。 |
| **对话与运行详情** | 看流式回复，随时引导当前轮或排队下一条消息。展开工具调用、待办、分支记忆、项目规则和上下文读数。 |
| **子代理与工作流** | 在对话旁读子代理输出，查看 DAG 的执行波次，也可按任务配置角色、模型和依赖。 |
| **GenUI 互动卡片** | 在回复里操作图表、核对清单、筛选表单、公式推导和算法演示。 |
| **提示词与高级设置** | [Extra 提供的工作台能力](#extra-提供的工作台能力)包括提示词库、会话模式、自动压缩阈值、路由编辑和 ACP 管理。 |
| **桌面、手机与后台** | 桌面停靠布局、手机抽屉、浅色与深色主题。Linux 和 Windows 都可把 Web 注册成用户级后台服务。 |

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

在启动器里选好工作目录，点「**启动 Web**」，再打开终端给出的地址（默认 `http://127.0.0.1:4317`）。需要明确进入菜单时用 `omo-web tui`；写脚本时用 `omo-web serve`，通过环境变量指定地址、端口和工作区。

如果需要从源码运行或下载带 SHA-256 校验的 Bun 发行包，见[安装与发版](docs/install-release.md)与[分发选型](docs/distribution.md)。

## 会话续接与交接

当 Web 与本机 CLI 使用同一个 OmO profile 时，两者默认共享同一套原生会话日志目录。

1. 运行 `omo-web`，用方向键选择工作目录、检查「**访问设置**」，再选择「**启动 Web**」（Linux 与 Windows 也可在「**后台服务**」里管理独立后台实例）。
2. 打开页面后，在侧栏进入「**会话管理**」：选择工作目录与对应的 CLI 记录，点「**在 Web 继续**」（若该会话仍在原终端打开，先在终端退出）；想从头开始则点「**新会话**」。
3. 需要回到终端时，等当前回合与所有待答事项处理完毕，在「**会话管理 → 转到 CLI**」释放会话，并在终端运行页面给出的命令。

| 目标 | 使用方式 | 实际行为 |
| --- | --- | --- |
| 把终端里的会话接到浏览器继续 | **在 Web 继续** | 接管共享会话日志；需先在原终端退出该会话，通过原生持有者检查。 |
| 在 Linux 上看终端里的对话 | **跟随 CLI** | 从浏览器查看已授权工作区里的实时会话。 |
| 在 Linux 上控制实时会话 | **CLI 实时** | 连上已开启 Native 控制的终端，查看回复、发消息或停止本轮；私密提示仍在终端处理。 |

交接前先结束当前回合，并处理完待答问题。只想试另一条思路时，用「**分支**」从消息处另开一条会话，或用「**复制**」保留当前分支。原会话不动。

## 工作台能力

### 会话历史、工作区与文件

- **找回之前的工作。** 侧栏按目录整理当前会话；「**会话管理**」按实际日志列出记录，同名会话照样能分开选。先预览，再决定续接、分支或复制。长对话先显示最近消息，需要时再点「**加载更早消息**」。
- **收拾侧栏和历史。** 「**暂停**」停止当前回合并清空队列，保留草稿；「**从 Web 移除**」只清理侧栏。Linux 或本地 NTFS 的 Windows x64 上，可以批量「**从 CLI 删除**」，把日志移进 `.omo-web-trash/`，需要时可找回。
- **从工作区收发文件。** 用「**打开目录**」浏览文件，再点「**用于会话**」把目录加入工作台。每条消息可附 4 张图片，每张约 2 MiB，支持 PNG、JPEG、GIF 和 WebP。要收文件，可以直接说「把验收报告用 `send_file` 发给我」，回复中会出现支持断点续传的下载附件。
- **直接读输出。** 对话支持 Markdown、TeX、代码高亮、表格、脚注和任务列表。连续的只读工具调用折成一组，展开就能看每次调用的参数和回执。

### 运行控制、上下文与工具

助手回复实时流式呈现。回合实际运行中，「**引导当前轮**」调整当前执行方向，「**本轮后发送**」排入队列等待当前轮结束；若当前轮已停止或会话空闲，保持这两种模式发送会直接开启普通新一轮。原生确认、选择、文本输入与结构化问题均可直接在对话内答复，私密输入只走本机 CLI、不经浏览器转发。OmO Web 不设置工具审批模式，工具权限由 OmO Native 决定。

常用操作可以从这些面板直接打开：

| 从哪打开 | 能做什么 |
| --- | --- |
| 输入框「**选项**」 | 换模型和思考档，选发送方式，打开提示词库。宽屏上这些控件就在输入框旁边。 |
| **会话管理 → 运行设置** | 切换会话模式，开关自动压缩，手动压缩，或启用模型支持的快速模式。 |
| **运行详情 → 概览** | 看上下文用了多少、离压缩线还有多远。达到触发线或窗口满时，用量条会变色。展开「上下文组成」可按采样文本的 UTF-8 体积查看各部分，并查看条数、工具数。 |
| **运行详情 → 子代理 / DAG** | 查角色与分类，派发 ACP 代理，在浮窗里读子任务输出，或展开任务的执行波次。 |
| **运行详情 → 待办 / 后台** | 翻待办和后台记录，读分支记忆和当前项目的 `AGENTS.md`。 |
| **运行详情 → 能力** | 查当前会话的命令、扩展、MCP 服务，也可管理 ACP 后端。 |

习惯用命令的话，在空输入框键入 `/` 或 `$` 搜索，按 Enter 或 Tab 填入草稿，再发送。「**会话管理 → CLI 兼容**」也能查命令或切换命令模式。

<table align="center">
  <tr><th>会话历史预览</th><th>上下文与压缩阈值</th><th>后台任务</th></tr>
  <tr>
    <td><img src="docs/images/readme-session-preview.webp" width="240" alt="会话历史预览，可继续加载更早的消息" /></td>
    <td><img src="docs/images/readme-context-threshold.webp" width="240" alt="上下文用量条，下方可用滑杆和数字调整自动压缩阈值" /></td>
    <td><img src="docs/images/readme-background-jobs.webp" width="240" alt="后台面板列出命令行任务和监视器的状态" /></td>
  </tr>
</table>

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

<table align="center">
  <tr><th>Native 与 ACP 路由</th><th>混合 DAG 编辑器</th><th>子代理输出</th></tr>
  <tr>
    <td><img src="docs/images/readme-acp-routes.webp" width="240" alt="角色与分类目录并排列出 Native 模型和 ACP 绑定" /></td>
    <td><img src="docs/images/readme-dag-editor.webp" width="240" alt="DAG 编辑器为 ACP 与 Native 节点分别指定路由和模型" /></td>
    <td><img src="docs/images/readme-agent-reader.webp" width="240" alt="子代理浮窗显示最终回复和工具运行记录" /></td>
  </tr>
</table>

<details>
<summary>查看运行中的 DAG 与工具输出</summary>

![OmO Web 早期桌面截图：分组工具输出旁是正在运行的两波 DAG](docs/images/readme-desktop.webp)

运行中的任务按执行波次排列，工具输出仍留在主对话里。

</details>

- **先选谁来做。** 在「**子代理 → 角色与分类**」按角色查找 Native 模型和 ACP 绑定。可以从模型目录选，也可以填模型 ID；需要自定义角色时用「**新建路由**」。
- **把任务分开跑。** 在「**DAG → 新建 DAG**」给每个节点选角色、模型和前置任务。例如让「查代码」和「跑测试」并行，再让「汇总」等两边都完成。Native 和 ACP 节点可以放在同一张图，主会话的模型和草稿保持原样。
- **随时看结果。** 从「**ACP 代理**」派发一个外部代理，或在子代理清单点开已有任务。Markdown 结果就在对话旁打开，还能回到波次图看依赖和进展。运行中可以读结果、查路由、填下一张 DAG；会话空闲后再保存设置或派发。
- **管理 ACP。** 在「**能力 → ACP 后端**」查模型、做免费预检、设置外部角色的默认模型。要用真实模型验证时，界面会先确认；派发前按 [ACP 配置指南](docs/extra-omo-extension.md) 准备兼容运行时和 `OMO_EXTERNAL_SUBAGENTS_MANIFEST`。

### Extra 提供的工作台能力

Extra 的日常操作已经放进对应的工作台面板。平时可以直接点，也可用熟悉的命令找到同一个功能：

| 想做什么 | 在哪操作 | 对应命令 |
| --- | --- | --- |
| 把发布检查、审稿或项目约定存成提示词 | 输入框 → **提示词库**（窄屏收在「选项」） | `/prompts` |
| 切换 `omo`、`standard` 或 `bot` | **会话管理 → 运行设置 → 会话模式** | `/mode` |
| 用滑杆或精确百分比调整当前模型的压缩阈值 | **运行详情 → 概览 → 自动压缩** | `/auto-compact` |
| 给角色或分类选模型、设思考档或绑定 ACP | **运行详情 → 子代理 → 角色与分类** | `/subagent-model` |
| 搜 ACP 模型、预检或管理后端 | **运行详情 → 能力 → ACP 后端** | `/acp-model` |

启动时优先复用 Native profile 里的 Extra；尚未安装时会尝试安装[固定版本 `ffc0bcc`](https://github.com/NekoCCN/extra-omo-extension/tree/ffc0bcceaae9945079583c72633a84a319129057)。会话、文件、上下文采样和 GenUI 可以独立使用。要配置 ACP 账号、运行时或清单，按 [Extra 与 ACP 指南](docs/extra-omo-extension.md) 操作。

## GenUI 互动卡片

![浅色桌面对话中的 GenUI 互动流程图 Can we release?：顶部是包含 Open change、Checks pass?、已选中的 Fix failures（带虚线 Rerun 回环）和 Ready to merge 的 SVG 流程图，下方是对应的交互式节点卡片与 Fix failures 详情区中的 Rerun 跳转按钮](docs/images/readme-v040-genui-flow.webp)

<p align="center">
  <sub>在卡片里沿失败分支查看修复步骤，再跳回检查节点。</sub>
</p>

GenUI v2（`render_genui`）让助手直接在回复中渲染结构化互动卡片，包含 **36 种块类型**、**5 种图表模式**（`bar`、`line`、`area`、`stacked-bar`、`scatter`）、**11 种表单字段类型**与 **10 组已校验示例**：

| 场景分类 | 包含的块类型 |
| --- | --- |
| **教学与技术讲解** | 离线 KaTeX MathML 公式（`math`）、分步推导（`derivation`）、交互式连线流程图（`flowchart`，支持 SVG 箭头、回环标记与分支跳转）、算法轨迹（`algorithm-trace`）、单选小测（`quiz`）与闪卡（`flashcard`）。 |
| **数据分析与决策** | `metrics`、`chart`、`donut`、`heatmap`、`score-matrix`、`histogram`、`range`、`gauge`、`progress`、支持搜索／排序／筛选的 `table`、`comparison`、`callout`、`facts`、`ranked-list`、`quote`、`code`、`diff` 与实时回显 `preview`。 |
| **工作流、布局与表单** | `stepper`、`checklist`、`kanban`、`schedule`、`timeline`、响应式 `columns`、`tabs`、`section`、`group`，以及草稿表单（`submitLabel`）、仅本地预览表单（`previewOnly: true`）与 `choices`。 |

在聊天框里直接试：

> 用 GenUI 做一张发布验收卡：先给通过和失败数，再放一张能按平台筛选的失败表。发布清单让我在浏览器里勾；另加一个草稿表单，选平台、写跟进事项，填好后我自己检查再发。

切换标签、筛选、勾选和试填都在浏览器完成。需要把结果发回会话时，草稿表单可以先填好消息，由你核对后发送。

<p align="center"><img src="docs/images/readme-genui-charts.webp" width="580" alt="GenUI 发布验收卡，带标签页、进度趋势图和堆叠条形图" /></p>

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

Linux 用 `systemd --user`，Windows 用当前用户的任务计划程序；新注册的 Windows 服务在后台启动，不弹命令行窗口。浏览器里的「**重启 OmO**」只重启 Native，更新 Web 本身或重新读取访问设置用 `omo-web service restart`。如果旧 Windows 任务还在直接调用 `node.exe`，更新后按[服务升级步骤](docs/service.md#修改配置与版本升级)重新注册，会话和设置会保留。

### 从其他设备访问

默认地址是 `127.0.0.1:4317`，适合这台机器上的浏览器。想从手机或另一台电脑打开时，在「**访问设置**」里选择监听网卡、开启密码，再选直接 HTTPS 或反向代理。用 `omo-web password-file` 可生成私密密码文件；代理入口用 `OMO_WEB_PROXY_ORIGIN` 指定。跟着[远程访问与反向代理配置](docs/usage.md#密码与远程访问)设置即可。模型密钥和工具权限仍由本机 Native 管理。

## 平台支持

| 平台 | 实机走过的流程 |
| --- | --- |
| **Linux** | 交互启动器、会话交接、CLI 实时与跟随、`systemd --user`、日志批量清理，以及 GenUI、Extra 管理和上下文采样。 |
| **Windows 11 x64** | **从安装到日常使用的端到端验收**：npm 启动器、无弹窗后台服务、首次会话、流式回复、重启恢复和 CLI 交接。Chrome 回归 163 项通过，覆盖会话管理与总览、目录浏览、附件与下载、运行详情、子代理、DAG、GenUI，以及桌面和手机布局。见 [Windows 实机验收](docs/windows-acceptance.md)。 |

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

Windows 下打包后可运行 `pwsh -NoProfile -File scripts/verify-windows-installed.ps1`，用隔离 profile 检查安装后的启动器、任务计划程序完整生命周期，以及首次 Native 会话创建。需要 `PATH` 上已安装 `omo.exe`，不会发送模型请求。

### 文档索引

| 文档 | 内容范围 |
| --- | --- |
| [使用详解](docs/usage.md) | 工作区与文件浏览、环境变量、密码／HTTPS／代理配置、CLI 互操作、命令与排查 |
| [GenUI 说明](docs/genui.md) 与 [示例 JSON](docs/genui-examples.json) | 36 种 v2 块类型、11 种表单字段、教学块、校验限制与已校验示例 |
| [Extra OmO Extension 与 ACP](docs/extra-omo-extension.md) | 一方能力、Extra 与仅限终端边界、启动自动启用、上下文组成采样与 ACP 配置 |
| [用户服务管理](docs/service.md) 与 [Windows 实机验收](docs/windows-acceptance.md) | 服务命令、配置和升级步骤；实测范围与复跑命令 |
| [安装与发版](docs/install-release.md) | 源码安装、GitHub Releases 发行包、npm 启动器与维护者发版流程 |
| [分发选型](docs/distribution.md) | npm、GitHub Releases 与各渠道权衡说明 |
| [Web API](docs/web-api.md) 与 [对话分页说明](docs/transcript-paging.md) | 内部 HTTP / SSE 接口、认证 token 与有界历史分页 |
| [CLI 功能对照矩阵](docs/parity/local-cli-web-matrix.md) 与 [界面约定](DESIGN.md) | 本机 CLI 到 Web 的能力盘点与界面设计规范 |
| [发行说明](https://github.com/NekoCCN/OmO-Web/releases/latest) | 版本更新记录与发行资产下载 |

## 致谢与许可证

OmO Web 为 [OmO Native](https://github.com/code-yeongyu/oh-my-openagent)（基于 [Senpi](https://github.com/code-yeongyu/senpi) RPC）构建，会话与扩展分层思路参考了 [PI WEB](https://github.com/jmfederico/pi-web)，并可选集成 [Extra OmO Extension](https://github.com/NekoCCN/extra-omo-extension)。

本项目采用 [MIT 许可证](LICENSE)。打包产物保留所用第三方组件的许可原文（包括 `markdown-it`、`KaTeX`、`highlight.js`、`Zod`、`Teenyicons` 等）。

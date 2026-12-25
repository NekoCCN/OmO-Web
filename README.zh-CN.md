<h1 align="center">OmO Web</h1>

<p align="center"><strong>OmO Native 的自托管开发工作台</strong><br>在浏览器中接续终端会话，调度多个代理，预览开发机上运行的应用。</p>

<p align="center">
  <a href="https://www.npmjs.com/package/omo-web"><img alt="npm 版本" src="https://img.shields.io/npm/v/omo-web?style=flat-square&amp;logo=npm&amp;color=cb3837"></a>
  <a href="https://github.com/NekoCCN/OmO-Web/releases/latest"><img alt="GitHub 最新发行版" src="https://img.shields.io/github/v/release/NekoCCN/OmO-Web?style=flat-square&amp;logo=github&amp;color=3468b5"></a>
  <a href="#快速开始"><img alt="Bun 1.3 及以上" src="https://img.shields.io/badge/Bun-1.3%2B-f2ceab?style=flat-square&amp;logo=bun"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-137c70?style=flat-square"></a>
</p>

<p align="center"><a href="#快速开始"><strong>快速开始</strong></a> · <a href="#功能特色">功能特色</a> · <a href="#目录">目录</a> · <a href="#本地开发">本地开发</a> · <a href="README.md">English</a></p>

<table align="center" width="100%">
<tr>
<td width="33%" align="center"><a href="#会话与工作区"><strong>会话接续</strong></a><br>终端与浏览器共享历史</td>
<td width="34%" align="center"><a href="#子代理与-dag"><strong>任务编排</strong></a><br>原生与 ACP 节点并行执行</td>
<td width="33%" align="center"><a href="#通过同一入口访问开发服务器"><strong>应用预览</strong></a><br>手机直达开发机上的页面</td>
</tr>
</table>

![搜索请求的竞态修复、测试结果与并行任务图](docs/images/tour-zh-desktop.webp)

## 功能特色

一次代码变更从提出问题到验证结果，通常要在终端、编辑器和浏览器之间往返。OmO Web 将会话、执行记录和应用预览放在同一工作区，保留每项任务所用的模型、工具调用及其输出。

| 能力 | 典型用途 |
| --- | --- |
| [多工作区管理](#会话与工作区) | 按目录检索、预览和批量整理 CLI 历史，在同一项目中并行维护多条会话 |
| [会话树、分支与复制](#会话与工作区) | 从历史节点取回提问，或复制完整上下文，分别验证不同实现 |
| [终端与浏览器接续](#目录浏览与终端连接) | 两端沿用同一份原生日志；Linux 还支持只读跟随与实时控制 |
| [运行中干预](#消息与命令) | 在当前回合补充复现条件、处理权限请求，或将后续任务排入队列 |
| [工具调用记录](#消息与命令) | 连续搜索与文件读取合并显示，可逐次核对调用参数、执行结果与错误 |
| [子代理管理](#子代理与-dag) | 分别查看各代理的输出与实际执行模型，定向发送消息或取消单项任务 |
| [DAG 编排](#单次派发与后台任务) | 在同一任务图中组合原生与 ACP 节点，按依赖并行执行、汇总结果 |
| [后台任务与待办](#单次派发与后台任务) | 跟踪开发服务器、测试进程与事件监视器，查阅当前及历史任务清单 |
| [ACP 与模型路由](#acp-后端与上下文管理) | 按角色或分类绑定后端、模型与思考档位，单次派发可临时覆盖默认模型 |
| [提示词库与会话模式](#模型与提示词) | 按回合或压缩时机注入项目约定，在输入区切换 `omo`、`standard`、`bot`、`senpi` 和 `chat` |
| [上下文与用量](#acp-后端与上下文管理) | 按模型设置自动压缩阈值，对照 token 占用、缓存命中率与估算费用 |
| [双向文件传输](#文件与网页预览) | 上传复现数据，通过 `send_file` 接收报告和构建产物，在正文中预览本地图片 |
| [应用反向代理](#通过同一入口访问开发服务器) | 通过 `send_link` 访问本机、局域网和公网应用，支持深层路由、WebSocket、SSE 与 Vite 热更新 |
| [GenUI 交互报告](#genui) | 用 63 种组件组合图表、表单与时序图，在回复中逐步检查算法状态 |
| [移动端与外观](#移动端与外观) | 在手机上审阅补丁和任务进度，独立设置明暗模式、五种配色及中英文界面 |
| [自托管与远程访问](#远程访问与常驻运行) | 支持直连 HTTPS、反向代理与内网穿透，可在 Linux 和 Windows 上注册常驻服务 |

## 目录

| | 章节 |
| --- | --- |
| 安装 | [快速开始](#快速开始) · [离线安装](#离线安装) · [源码运行](#本地开发) |
| 会话 | [工作区与历史](#会话与工作区) · [终端连接](#目录浏览与终端连接) · [消息与命令](#消息与命令) |
| 执行 | [子代理与 DAG](#子代理与-dag) · [派发与后台任务](#单次派发与后台任务) · [模型与提示词](#模型与提示词) · [ACP 与压缩](#acp-后端与上下文管理) |
| 结果 | [文件传输](#文件与网页预览) · [应用预览](#通过同一入口访问开发服务器) · [来源授权](#来源授权与有效期) · [GenUI](#genui) · [移动端与外观](#移动端与外观) |
| 运维 | [远程访问](#远程访问与常驻运行) · [直连 HTTPS](#直连-https) · [反向代理](#反向代理与内网穿透) · [服务与升级](#服务管理与升级) · [环境变量](#环境变量) |
| 开发 | [本地开发](#本地开发) · [接口与事件流](#接口与事件流) · [测试与打包](#测试与打包) · [常见问题](#常见问题) |

## 快速开始

运行环境为 Bun 1.3 及以上版本，以及已配置模型凭据的 OmO Native CLI（`omo`）。通过 npm 安装时还需要 Node.js 18 或更高版本。

Linux 兼容目标为 Native `5.1.164` / Senpi `2026.12.19-12`。首次安装包含[配套 Extra 适配器](docs/extra-omo-extension.md)。已安装 Extra 的用户在升级 Native 后，请更新 Extra 并重新生成覆盖层，以使用外部 ACP 派发和单会话记忆开关。

```sh
npm install -g omo-web
omo-web
```

在项目目录中执行 `omo-web`，通过启动器选择工作目录和访问方式。默认地址为 [http://127.0.0.1:4317](http://127.0.0.1:4317)，仅供本机访问。脚本中可直接使用 `omo-web serve`，配置由环境变量提供。

已有 OmO 会话时，在浏览器中选择相应工作目录和历史记录即可继续。终端仍持有该会话时，可先释放会话，或在 Linux 上使用只读跟随模式查看进度。

首次运行可以从一个只读任务开始，例如「列出项目的测试入口，说明每项检查覆盖的范围」。在运行详情中核对模型与工具记录，再选择是否执行测试。模型凭据由原生 CLI 管理，Web 访问密码仅用于登录工作台。

### 离线安装

从 [Releases](https://github.com/NekoCCN/OmO-Web/releases) 下载同版本的 `.tar.gz` 与 `.sha256`。以下以 Linux 上的 0.1.45 为例，先校验再解压。发行包已包含浏览器资源，无须在目标机器安装项目依赖。

```sh
VERSION=0.1.45
ARCHIVE="omo-web-$VERSION.tar.gz"
sha256sum -c "$ARCHIVE.sha256" &&
tar xzf "$ARCHIVE" &&
OMO_WEB_WORKSPACES="$HOME/projects" bun --no-env-file "omo-web-$VERSION/dist/server.js"
```

将 `$HOME/projects` 改为已有项目目录。需要交互启动器时，可下载同版本 `.tgz`，校验后运行 `npm install -g ./omo-web-0.1.45.tgz`。

## 会话与工作区

工作目录确定相对路径的起点，OmO profile 决定使用哪份模型配置和会话记录。同一项目可以保留多条独立会话，例如分别处理功能开发、代码审查和故障复现。

会话总览按目录汇集 CLI 历史，支持预览、跨目录多选和批量整理。从 Web 移除会话只影响侧栏。删除 CLI 记录时，系统先核实日志是否空闲，再将其移入原目录下的 `.omo-web-trash/`。

![按工作目录整理会话记录](docs/images/tour-zh-sessions.webp)

| 操作 | 适用场景 |
| --- | --- |
| 分支 `/fork` | 取回历史提问，修改后重新提交 |
| 复制 `/clone` | 保留现有上下文，分别验证两种实现 |
| 会话树 `/tree` | 定位之前的提问、命令输出或分支摘要 |
| 转到 CLI | 释放当前会话，在终端接续同一份日志 |

运行期间，补充说明可交给当前回合处理，也可排入下一回合。消息队列按会话管理，未发送的文字草稿保存在当前浏览器。

### 目录浏览与终端连接

侧栏支持按标题和路径搜索。目录浏览器接受开发机上的绝对路径，可逐级浏览、新建文件夹或一次上传至多 16 个文件。常用工作区在 Linux 上以 `:` 分隔，在 Windows 上以 `;` 分隔。

浏览器访问的是开发机上的目录。选定新目录不会改变已有会话的工作路径。临时目录在服务重启后失效，常用目录可以通过 `OMO_WEB_WORKSPACES` 预置。

![浏览开发机目录、新建文件夹及批量上传](docs/images/tour-zh-workspace.webp)

Linux 下，跟随模式只读显示可确认的 CLI 会话。若终端已启用原生控制，实时连接还可向正在运行的会话发送消息或停止当前回合，无须转移会话所有权。

### 消息与命令

长会话优先加载最近的消息，向上滚动时再读取历史。连续的读取和搜索合并显示，展开后可逐次核对参数与结果。回复支持 Markdown、代码高亮、表格、脚注、任务列表和 TeX 公式。暂停会停止当前回合并清空队列，草稿与会话记录仍然保留。

输入 `/` 检索当前命令，`$` 检索技能。命令补全只写入草稿。若要发送以斜杠开头的普通文本，可在行首先输入空格。

| 命令 | 用途 |
| --- | --- |
| `/new`、`/resume`、`/rename` | 新建、恢复、重命名会话 |
| `/session`、`/tree`、`/fork`、`/clone` | 查看会话详情与历史，建立分支或副本 |
| `/model`、`/thinking`、`/fast` | 调整当前模型、思考档位和快速模式 |
| `/settings`、`/compact` | 运行设置与手动压缩 |
| `/tasks`、`/dag`、`/todo`、`/rules` | 查看子代理、任务图、待办与项目规则 |
| `/copy`、`/help`、`/hotkeys` | 复制最近一次回复，查看命令与快捷键 |

[返回目录](#目录)

## 子代理与 DAG

以一次前端回归为例，类型检查与浏览器测试可以并行执行。若汇总报告需要两者的结果，只需将这两项任务设为报告节点的前置依赖。任务图按依赖关系排列，节点详情记录配置模型、实际执行模型和输出。

![前端回归任务的并行分支与汇合节点](docs/images/tour-zh-agents.webp)

子代理有独立的活动记录。主会话仍在运行时，可以查看某个代理执行过的命令、读取测试输出，或只向该代理补充复现条件。

![浏览器测试代理的运行记录与回归代码](docs/images/tour-zh-files.webp)

### 单次派发与后台任务

单次任务可直接指定角色、分类或 ACP 后端。临时选择的模型只作用于本次派发，不改写默认路由。

![角色、分类与单次派发](docs/images/tour-zh-subagents.webp)

DAG 编辑器支持在同一张图中组合原生节点与 ACP 节点。每个节点独立指定任务、依赖和模型。运行中的图保持只读，此时仍可编写并检查下一张图，待会话空闲后再执行。

![原生节点与 ACP 节点的依赖配置](docs/images/tour-zh-dag-editor.webp)

后台面板按状态列出 Shell 进程和监视器，可区分持续运行的开发服务器、已结束的测试和仍在等待事件的监视器。待办面板保留当前清单与历史记录。

![开发服务器、测试进程与监视器](docs/images/tour-zh-jobs.webp)

[返回目录](#目录)

## 模型与提示词

主会话的模型、思考档位和快速模式可独立调整。子代理则按角色或分类选择模型，也可将某个角色绑定到指定的 ACP 后端。例如，代码审查与浏览器回归可以使用不同的执行环境，主会话仍沿用原模型。

![角色与 ACP 后端的模型绑定](docs/images/tour-zh-bindings.webp)

提示词库适合保存项目约定、审查标准和发布流程。每条提示词可以在每个普通回合注入，也可以只在首次提问及上下文压缩后的首个回合注入。

![提示词库中的代码审查、测试与发布约定](docs/images/tour-zh-prompts.webp)

提示词保存在 profile 的 `prompts.json`。新增条目需启用后才生效，子代理与后台投递不会重复注入。宽屏下入口位于输入框旁，手机上位于「选项」中。

### ACP 后端与上下文管理

使用兼容的 ACP 运行时时，在启动器的「Native 运行时」中指定启动程序与清单。能力面板管理后端开关和默认模型，角色与分类面板定义任务路由、描述和思考档位。停用后端会保留已有绑定，不会自动改派给其他模型。清单变更在相应运行时重启后生效。

能力面板列出 ACP 后端及默认模型，也显示当前加载的技能、扩展和 MCP 工具。查询模型目录与默认健康检查不调用模型，显式验证会发出实际请求。修改绑定需要等待会话空闲，已开始的任务继续使用原配置。

![ACP 后端、扩展与 MCP 服务](docs/images/tour-zh-backends.webp)

运行概览同时显示上下文占用、最近一次与累计缓存命中率、工具调用次数及估算费用。自动压缩按会话启用，触发阈值按模型设定。修改阈值不会立即压缩；需要手动压缩时，可以用 `/compact` 指定应保留的信息。

![上下文用量、压缩阈值与缓存统计](docs/images/tour-zh-context.webp)

加载兼容的 Extra 后，等会话空闲，在输入区或**管理 → 运行设置**中选择模式。`omo` 提供规划和编排引导，`standard` 保留工具但不叠加规划提示，`bot` 将编辑和命令执行交给子任务。`senpi` 适合直接编码，`chat` 仅供问答和只读检索。切换不会清空历史或卸载插件。

![会话模式、自动压缩与终端交接](docs/images/tour-zh-modes.webp)

[返回目录](#目录)

## 文件与网页预览

普通附件在发送时写入当前工作目录的 `.omo_web/attach_file/<UUID>/`，同名文件互不覆盖。CLI 收到文件路径，浏览器显示附件。助手可通过 `send_file` 回传报告、补丁或构建产物，下载内容为发送时的副本。

![上传请求时序数据并接收回归报告](docs/images/tour-zh-attachments.webp)

正文中的文件路径仅在确认可访问后生成下载链接。本地 PNG、JPEG、GIF 和 WebP 可以嵌入回复。文件失效后，原位置保留文件名和不可用状态。

| 类型 | 传输与保存 |
| --- | --- |
| 粘贴的图片 | 每条消息最多 4 张，作为图像输入提交给模型 |
| 普通附件 | 每个文件最多 8 MiB。可将 `.omo_web/attach_file/` 加入 `.gitignore` |
| 正文图片 | 本地预览上限 12 MiB，不自动加载远程图片 |
| 回传文件 | 支持断点续传，切回页面时重新核验文件状态 |

### 通过同一入口访问开发服务器

假设 Vite 在开发机上监听 `127.0.0.1:5173`。手机直接访问该地址时，连接的是手机自身。`send_link` 由 OmO Web 服务端访问目标，再通过已登录的 `/link/<UUID>/` 页面提供预览。开发服务器可以继续只监听本机。

![在会话中预览构建监控页面](docs/images/tour-zh-preview.webp)

### 来源授权与有效期

启用密码保护后即可使用 `send_link`。默认可以分享服务器能访问的 HTTP 和 HTTPS 站点，包括内网服务。如需仅允许指定的本地 HTTP 服务，可设置：

```sh
export OMO_WEB_LINK_ORIGINS='http://127.0.0.1:5173,http://192.168.1.20:8080'
```

可选列表只接受 IPv4 回环和私网 HTTP 来源。每条链接覆盖整个来源及其写操作。预览支持表单、WebSocket、SSE 和 Vite 热更新。独立页面可保留路由、查询参数和锚点，便于在另一台已登录设备上复现相同页面状态。

![预览入口与链接有效期](docs/images/tour-zh-link.webp)

链接创建后 30 分钟内有效，首次打开和手动续期均重新计时，最长不超过创建后 8 小时。关闭链接或重启 Web 服务会撤销预览，目标进程继续运行。

例如，要求助手「用 `send_link` 发送 `http://127.0.0.1:5173/settings`」。卡片链接指向首次分享的页面；浏览器地址栏则保留后续访问的路径、查询参数和锚点。返回聊天不会关闭链接。

## GenUI

构建耗时的变化趋势适合用曲线表示，单个路由的延迟分布则适合用分位数比较。GenUI 可以将两组数据放在同一条回复中，保留表格供逐项核对。

![构建耗时趋势及各路由的延迟分位数](docs/images/tour-zh-lesson.webp)

对于有先后关系的过程，读者可以逐步查看消息传递或变量变化。下图以一次缓存未命中为例，展示请求经过的各个节点。

![缓存未命中的交互式时序图](docs/images/tour-zh-genui.webp)

第二版协议提供 63 种组件。`render_genui` 工具与正文中的 `genui` 代码块共用渲染器，图表筛选、算法推演和练习反馈均在浏览器内完成。

以下是正文中最小的分数示例。完整的顶层 `genui` 围栏仅在助手回复中渲染。每段文本最多四张，单张 JSON 不超过 16 KiB。未闭合或不符合协议的内容按代码显示。

````markdown
```genui
{"version":2,"title":"四分之一","summary":"四等份中取一份。","blocks":[{"type":"fraction","title":"等分","numerator":1,"denominator":4,"caption":"1/4 = 25%"}]}
```
````

卡片可用 `visibleWhen` 控制区块显隐，用 `table.filter` 根据字段筛选表格。表单支持校验、草稿和纯预览两种提交方式，交互不会自动发起新回合。

## 移动端与外观

窄屏下对话采用单栏布局，运行详情从底部展开。手机与桌面访问同一实例时，共享会话记录和外观设置，未发送的草稿仍保留在各自的浏览器中。

![手机上的补丁与测试结果](docs/images/tour-zh-phone.webp)

明暗模式与配色独立设置。原色、樱花粉、青瓷、薰衣草和冰川蓝均支持浅色与深色外观。界面支持简体中文和英文，可分别调整动效强度与速度。

![配色、界面语言与动效设置](docs/images/tour-zh-appearance.webp)

[返回目录](#目录)

## 远程访问与常驻运行

远程访问建议启用密码和 HTTPS，并通过私有网络或 VPN 限定访问范围。工作台具有运行项目命令的权限。`0.0.0.0` 表示监听全部 IPv4 接口，既不是访问地址，也不会自动配置域名或端口转发。

普通登录最长 12 小时。选择保持登录后，凭据最长有效 7 天，在密码与数据目录不变时可跨服务重启使用。同一主机上不同端口的登录相互独立。预览链接不随登录凭据持久化。

### 直连 HTTPS

交互启动器的「访问设置」可以选择网卡、设置密码并生成自签证书。生成证书需要 OpenSSL 1.1.1 或更高版本，证书有效期为 90 天。填写客户端实际访问的域名或 IP，核对后仅向客户端分发公开证书 `cert.pem`。私钥留在服务端。

脚本启动时，先运行 `omo-web password-file "$HOME/.omo-web-password"` 生成私有密码文件。替换以下示例的主机名和证书路径后执行：

```sh
OMO_WEB_HOST=0.0.0.0 \
OMO_WEB_PORT=8443 \
OMO_WEB_ORIGIN=https://omo.example.net:8443 \
OMO_WEB_PASSWORD_FILE="$HOME/.omo-web-password" \
OMO_WEB_TLS_CERT="$HOME/cert.pem" \
OMO_WEB_TLS_KEY="$HOME/key.pem" \
omo-web serve
```

### 反向代理与内网穿透

若同机代理已提供 HTTPS，OmO Web 可保持回环监听。外部入口使用 `OMO_WEB_PROXY_ORIGIN`，不填写直连 TLS 的 `OMO_WEB_ORIGIN`。

```sh
OMO_WEB_PROXY_ORIGIN=https://web.example.net \
OMO_WEB_PASSWORD_FILE="$HOME/.omo-web-password" \
omo-web serve
```

将站点根路径转发至 `http://127.0.0.1:4317`，保留 `Host`、`Authorization` 和 `X-OmO-Token`。为 `/api/events` 保持 SSE 长连接并关闭响应缓冲。来源地址只含协议、主机和端口，不含路径或尾部斜杠。

### 服务管理与升级

常驻服务使用 Linux 的 systemd 用户服务或 Windows 任务计划程序。先停止占用同一数据目录的前台实例，再在项目目录执行：

```sh
omo-web service register
omo-web service status
```

注册后立即启动，并在当前用户登录时自动运行。`omo-web service stop` 和 `start` 用于临时停启，`unregister` 停止并移除注册项，保留数据。更新 npm 安装时执行 `npm install -g omo-web@latest`，随后运行 `omo-web service restart`。源码和发行包升级时保留 Web 数据目录与 OmO profile。页面中的「重启 OmO」仅重启原生引擎。

### 环境变量

交互启动器将设置保存在 `OMO_WEB_DATA/launcher/`。常驻服务启动时重新读取访问设置；`omo-web serve` 只使用环境配置，不加载启动器设置。

| 变量 | 默认值或用途 |
| --- | --- |
| `OMO_WEB_HOST`、`OMO_WEB_PORT` | `127.0.0.1`、`4317`。非 TLS 模式可指定端口 `0` |
| `OMO_WEB_WORKSPACES` | 默认使用启动目录；可列出多个项目 |
| `OMO_WEB_DATA` | 默认 `~/.omo-web`，一个目录同时仅供一个实例使用 |
| `OMO_WEB_CLI_AGENT_DIR` | 原生 profile，通常为 `~/.omo/agent`；空字符串关闭 CLI 数据入口 |
| `OMO_WEB_BIN`、`OMO_WEB_NATIVE_SCRIPT` | CLI 可执行文件（默认 `omo`）与自定义运行脚本 |
| `OMO_EXTERNAL_SUBAGENTS_MANIFEST` | ACP 后端清单路径 |
| `OMO_WEB_PASSWORD_FILE` | 私有密码文件，置于项目目录外 |
| `OMO_WEB_ORIGIN`、`OMO_WEB_TLS_CERT`、`OMO_WEB_TLS_KEY` | 直连 HTTPS 地址、PEM 证书与私钥 |
| `OMO_WEB_PROXY_ORIGIN` | 代理对外提供的 HTTPS 来源 |
| `OMO_WEB_ALLOW_UNAUTHENTICATED` | `1` 允许未设密码的远程入口，不会关闭已有密码保护 |
| `OMO_WEB_LINK_ORIGINS` | 可选，逗号分隔的本地 HTTP 来源；不设置时不限主机和端口 |
| `OMO_WEB_ATTACHMENT_QUOTA_BYTES` | 附件总配额，默认不限；超额时拒绝新增，保留已有文件 |

[返回目录](#目录)

## 本地开发

```sh
git clone https://github.com/NekoCCN/OmO-Web.git
cd OmO-Web
bun install --frozen-lockfile
bun start
```

`bun start` 先构建浏览器资源，再运行 `src/main.ts`。只修改服务端时，已有构建可用 `bun run serve` 复用。修改 `src/web/` 后需重新构建。

已有常驻实例时，可以给开发进程分配单独的数据目录和空闲端口。以下示例使用当前仓库作为工作区，以终端输出的地址为准：

```sh
OMO_WEB_DATA="$HOME/.omo-web-dev" \
OMO_WEB_PORT=0 \
OMO_WEB_WORKSPACES="$PWD" \
bun start
```

`OMO_WEB_DATA` 隔离 Web 索引与私有日志，不会创建新的 OmO profile。两个实例仍可能访问同一份原生会话记录。

| 开发入口 | 职责 |
| --- | --- |
| [src/server.ts](src/server.ts) · [src/web-access.ts](src/web-access.ts) | HTTP 接口、事件流与登录校验 |
| [src/sessions.ts](src/sessions.ts) | 会话生命周期及原生引擎交互 |
| [src/web/app.ts](src/web/app.ts) · [src/web/transcript.ts](src/web/transcript.ts) | 工作台与对话渲染 |
| [src/send-link.ts](src/send-link.ts) · [src/web/link-page.ts](src/web/link-page.ts) | 临时链接和独立预览页 |
| `native/` · `public/` | 原生工具扩展、样式与浏览器运行资源 |

### 接口与事件流

Web 客户端先读取初始状态，再订阅事件流。会话标识使用 Web UUID，不能直接以项目路径替代。

| 请求 | 返回内容 |
| --- | --- |
| `GET /api/bootstrap` | 引擎状态、工作区、会话列表和请求令牌 |
| `GET /api/sessions/:id` | 会话状态与消息 |
| `GET /api/sessions/:id/details` | 用量、上下文与记忆统计 |
| `GET /api/sessions/:id/queue` | 待处理输入的只读预览 |
| `GET /api/events` | 名为 `omo` 的 SSE 事件，按 `type` 与 `sessionId` 分发 |

启用认证时，接口与事件流均需登录。JSON 写请求使用 `Content-Type: application/json`，并通过 `X-OmO-Token` 传递初始请求返回的令牌。错误响应包含 `code` 和 `error`。

### 测试与打包

```sh
bun run check
bun test test/web-access.test.ts test/session-handoff.test.ts
bun test
bun run build
```

前两项分别检查类型、登录与会话交接。修改预览代理时，可单独运行 `bun test test/send-link-vite.test.ts` 检查浏览器与开发服务器的交互。完整构建后，`bun run release:pack` 生成发行包，`bun run npm:pack` 生成 npm 安装包。打包命令不会发布版本。

`bun run verify:native` 使用原生 CLI 与本地模拟模型验证流式输出、权限与恢复流程。`bun scripts/verify-shared-store.ts` 在隔离 profile 下检查会话持有、释放及双向交接。发行包与校验文件位于 `dist/`，npm 安装包位于 `dist/npm/`。

## 常见问题

| 现象 | 检查项 |
| --- | --- |
| 引擎未连接 | 在启动服务的环境中运行 `omo --version`，必要时用 `OMO_WEB_BIN` 指定绝对路径 |
| 找不到模型或鉴权失败 | 检查原生 CLI 使用的 profile 与模型凭据，Web 密码不用于模型调用 |
| 历史会话无法恢复 | 确认原目录仍存在且已加入工作区，检查是否由其他进程持有 |
| 数据目录被占用 | 查看报错中的 PID，停止原实例，或同时更换数据目录和端口 |
| 代理后回复集中出现 | 检查 `/api/events` 是否被缓存或缓冲 |
| 旧预览无法访问 | 确认链接是否过期或服务是否重启，重新分享目标页面 |
| 缺少浏览器资源 | 源码环境运行 `bun run build`；发行包重新校验并完整解压 |

[返回目录](#目录) · [MIT 许可证](LICENSE)

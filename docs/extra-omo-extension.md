# 在 OmO Web 使用 Extra OmO Extension

在「运行详情 → 子代理」的「角色与分类」查看普通模型和 ACP 绑定，也可以创建或编辑路由；可运行的 ACP 代理单独列在下方。在「运行详情 → DAG → 新建 DAG」为每个节点选择路由、模型、任务和依赖；普通 Native 路由和 ACP 路由可在同一个 DAG 使用。模型覆盖以该路由的能力为准，不能覆盖时使用路由设置。后端、模型目录和默认值在「能力 → ACP 后端」管理。派发不修改主会话的模型或聊天草稿。

Web 会尝试复用同一用户配置中现有且通过校验的 TUI ACP 运行时。若显示未载入清单，可在 `omo-web tui` 的「Native 运行时」选择和 CLI 相同的启动器与清单。前台和已注册的后台服务下次启动读取这两个选项，无需重新注册。非交互 `omo-web serve` 可设 `OMO_WEB_BIN` 和 `OMO_EXTERNAL_SUBAGENTS_MANIFEST`。只有清单、没有兼容的派发运行时，不等于可以运行任务。

打开 Web 会话后，可以直接在对应页面管理 Extra：

- **侧栏 → 提示词库**：管理提示词。
- **运行详情 → 概览**：查看上下文用量和会话计数，预览、保存或恢复当前模型的自动压缩阈值。保存不会立即压缩。
- **会话管理 → 运行设置**：切换会话模式，或使用会话级自动压缩开关和手动压缩。
- **运行详情 → 后台／子代理**：查看任务、读取子代理结果和继续或停止可操作的任务。

这些操作使用结构化 Native 接口，不必开启**命令模式**。显式搜索 CLI 命令仍可兼容。独立的终端启动方式、脚本输出和 Herdr 不由 Web 接管。

## 启动时自动启用

无论前台启动还是后台服务，Web 每次启动都会为自己的 Native 启用 Extra 的管理扩展。首次缺包时安装已验证的版本；已经安装就直接使用，不重复下载，也不覆盖 CLI 中的扩展筛选。若离线或安装失败，Web 照常启动，扩展菜单暂不出现；恢复网络后重启 Web 即可再尝试。不需要为每个浏览器或会话单独安装。

安装位置是 Web 使用的 Native 配置目录，可由 `OMO_WEB_CLI_AGENT_DIR` 指定。Web 不维护第二份插件设置。Linux 和 Windows 的后台服务可在 `omo-web tui` 的「后台服务」菜单查看状态、注册、启停、重启或移除。

| 命令 | Web 操作 |
| --- | --- |
| `/prompts` | 查看、新增、编辑、重命名、启停与删除提示词；可选会话开始及压缩后应用，或每轮应用。新增默认停用。 |
| `/mode` | 查看和切换 `omo`、`standard`、`bot`。`liner`、`chat`、`pure`、`purechat` 只显示单独启动方式，不切换当前 Web 会话。 |
| `/auto-compact` | 查看、预览、设置或重置当前模型的自动压缩阈值。保存设置不会立即执行压缩。 |
| `/subagent-model` | 查看、创建和编辑 Native 角色与分类路由；预检、设置或清除 ACP 绑定和 Thinking。 |
| `/acp-model` | 列出、启停 ACP 后端，搜索模型目录、预检后端、验证模型、设置或清除外部角色的默认模型；派发时在节点直接选模型。 |
| `/agent-detail`、`/actions`、`/background` | 查看本会话任务状态、侧栏操作和后台任务。详细内容仍可在 Web 的子代理和后台面板查看。 |

## ACP：管理与实际派发是两件事

1. 先按[上游 ACP 配置指南](https://github.com/NekoCCN/extra-omo-extension/blob/ffc0bcceaae9945079583c72633a84a319129057/extensions/external-subagents/README.md)准备本机后端、账号和 manifest，将 `OMO_EXTERNAL_SUBAGENTS_MANIFEST` 设置为 manifest 的绝对路径，传给 Web 启动的 Native。Web 不会安装后端、登录或生成 manifest。
2. 在「能力 → ACP 后端」查目录或预检。两者不会向模型发请求；**验证模型**另有确认，会发送一次真实请求，可能计费。
3. 还没有 ACP 运行时才需要按上游指南从受支持的 Native 生成，再让 Web 指向它。Windows 直接运行 Web 服务入口时，可用 `OMO_WEB_NATIVE_SCRIPT` 指向 `.js` 入口。目录里的 ACP 模型不会加入主会话模型列表。
4. 外部角色默认模型与原生角色的 ACP 绑定独立。界面标明待重启的改动，已在运行的任务不会被改写。Native 原有任务完成通知仍可能唤醒父会话。

看到结果未确认时，先重新读取配置，**不要直接重复提交**。如果当前配置里存在另一个实现也在管理会话模式，Web 不会猜测用哪一个；提示词库和压缩设置仍可单独使用。

本页接口以 [Extra OmO Extension `ffc0bcc`](https://github.com/NekoCCN/extra-omo-extension/tree/ffc0bcceaae9945079583c72633a84a319129057) 为准。管理和 Task/DAG 在隔离的 Native `5.1.99` / Senpi `2026.12.5` 上验证，ACP 使用本地测试后端，不代表任一厂商账号已验证。

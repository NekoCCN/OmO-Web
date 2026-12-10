# 在 OmO Web 使用 Extra OmO Extension

ACP 入口不集中：在「运行详情 → 能力 → ACP 后端」查看后端、模型、预检和默认值；在「子代理 → 子代理路由」给原生角色或分类选择 ACP 后端、模型和 Thinking。新配置在下次 Native 启动后生效。模型目录中的「插入草稿」不会发送消息，也不会改主会话模型。运行详情的请求模型和生效模型来自各自的 Native 回执，未报告时不会推断。

如果 CLI 通过自定义启动器准备 ACP，而 Web 的后端列表显示未载入清单，在 `omo-web tui` 的「Native 运行时」中选择和 CLI 相同的启动器；如果 CLI 需要外部提供清单，也选择同一份清单文件。TUI 前台和已注册的后台服务下次启动会读取这两个选项，不需重新注册。非交互 `omo-web serve` 用 `OMO_WEB_BIN` 和 `OMO_EXTERNAL_SUBAGENTS_MANIFEST`；普通 Native 也能加载管理扩展，但仅有清单不等于具备 CLI 的 ACP 派发运行时。

打开 Web 会话后，可以直接在对应页面管理 Extra：

- **侧栏 → 提示词库**：管理提示词。
- **会话管理 → 运行设置**：管理会话模式和自动压缩阈值。原有的自动压缩开关和手动压缩仍在同一页。
- **运行详情 → 子代理**：管理子代理路由、ACP 模型和后端。

这些入口只在当前 Native 提供对应功能时出现。打开表单不会执行命令。输入框下方的 **命令** 仍可搜索全部命令；需要手动输入参数时可以用 **命令模式**，普通消息草稿会保留。

## 启动时自动启用

无论前台启动还是后台服务，Web 每次启动都会为自己的 Native 启用 Extra 的管理扩展。首次缺包时安装已验证的版本；已经安装就直接使用，不重复下载，也不覆盖 CLI 中的扩展筛选。若离线或安装失败，Web 照常启动，扩展菜单暂不出现；恢复网络后重启 Web 即可再尝试。不需要为每个浏览器或会话单独安装。

安装位置是 Web 使用的 Native 配置目录，可由 `OMO_WEB_CLI_AGENT_DIR` 指定。Web 不维护第二份插件设置。Linux 和 Windows 的后台服务可在 `omo-web tui` 的「后台服务」菜单查看状态、注册、启停、重启或移除。

| 命令 | Web 操作 |
| --- | --- |
| `/prompts` | 查看、新增、编辑、重命名、启停与删除提示词；可选会话开始及压缩后应用，或每轮应用。新增默认停用。 |
| `/mode` | 查看和切换 `omo`、`standard`、`bot`。`liner`、`chat`、`pure`、`purechat` 只显示单独启动方式，不切换当前 Web 会话。 |
| `/auto-compact` | 查看、预览、设置或重置当前模型的自动压缩阈值。保存设置不会立即执行压缩。 |
| `/subagent-model` | 查看、创建和编辑 Native 角色与分类路由；预检、设置或清除 ACP 绑定和 Thinking。 |
| `/acp-model` | 列出、启停 ACP 后端，搜索模型目录、复制精确模型引用、预检后端、验证模型、设置或清除外部角色的默认模型。 |
| `/agent-detail`、`/actions`、`/background` | 查看本会话任务状态、侧栏操作和后台任务。详细内容仍可在 Web 的子代理和后台面板查看。 |

## ACP：管理与实际派发是两件事

1. 先按[上游 ACP 配置指南](https://github.com/NekoCCN/extra-omo-extension/blob/ffc0bcceaae9945079583c72633a84a319129057/extensions/external-subagents/README.md)准备本机后端、账号和 manifest，将 `OMO_EXTERNAL_SUBAGENTS_MANIFEST` 设置为 manifest 的绝对路径，传给 Web 启动的 Native。Web 不会安装后端、登录或生成 manifest。
2. 在 `/acp-model` 查目录或预检。两者不会向模型发请求；**验证模型**另有确认，会发送一次真实请求，可能计费。目录中的 `acp:<外部角色>/<精确模型 ID>` 可以用于 Task 或 DAG 节点，不会加入主会话 `/model` 列表。
3. 要实际派发 ACP Task 或 DAG，先用上游脚本从受支持的 Native `5.1.99` 安装包生成独立运行时，再让 Web 指向它。npm 启动器用 `OMO_WEB_BIN` 指向独立运行时的绝对路径；Windows 直接运行 Web 服务入口时用 `OMO_WEB_NATIVE_SCRIPT` 指向 `.js` 入口。用 `omo-web service register` 管理后台服务时，注册前设置 `OMO_WEB_BIN` 和 `OMO_EXTERNAL_SUBAGENTS_MANIFEST`，以便服务记录这两个值。普通 Native 可做 ACP 管理，但未配置独立运行时和角色时，不等于能派发 ACP 任务。
4. `/acp-model` 的默认模型是外部角色的直接派发默认值；`/subagent-model` 的 ACP 绑定属于指定原生角色或分类。保存、启停和绑定影响新启动的运行时，不会改动已经在运行的任务。

若 Native 在管理命令执行期间热重载，Web 可能收不到结果，即使配置已经写入。看到结果未确认时，先重新读取配置确认，**不要直接重复提交**。

本页接口以 [Extra OmO Extension `ffc0bcc`](https://github.com/NekoCCN/extra-omo-extension/tree/ffc0bcceaae9945079583c72633a84a319129057) 为准。管理和 Task/DAG 在隔离的 Native `5.1.99` / Senpi `2026.12.5` 上验证，ACP 使用本地测试后端，不代表任一厂商账号已验证。

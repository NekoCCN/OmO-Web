# Windows 11 x64 端到端实机验收

验收环境：Windows 11 26200、x64、本地 NTFS、Bun 1.4.5、Node 26、OmO Native 5.1.99 / Senpi 2026.12.5，以及 Windows Chrome。以 `0.1.41`（`a654bbe`）为基线。服务、浏览器和 Native 会话都使用隔离测试数据；Web→CLI 交接使用本机测试模型，不调用外部模型服务。

| 流程 | 实测结果 |
| --- | --- |
| npm 安装与交互启动器 | 从本地 `.tgz` 安装，用 `omo-web.cmd --version` 验证入口；在 Windows 交互终端打开启动菜单。 |
| 后台服务 | 用实际 `.cmd` 注册任务。注册命令退出后网页仍可访问，真实 Native 在线，空白 profile 可第一次创建会话。验证重启、停止、再启动、注销及数据保留。另用 Win32 探针复现旧任务的可见控制台，确认新包注册、重启、再次启动后，服务与 Node 包装进程均无可见控制台。 |
| CLI 日志删除 | 在 Chrome 里选择、取消、确认删除。空闲日志移入 `.omo-web-trash`，逐字节比对；运行中、停驻、持有锁、已失效或不可验证的日志不会被移除。 |
| Native 续接与分支 | 实际 Native + 本机测试模型完成 Web 流式回复、重启恢复和 CLI 读取同一份日志继续；分支和交接回归 51 项通过。 |
| 工作区、下载和访问 | 在 Chrome 检查目录浏览、创建和从列表移除（不删除文件）、完整和范围下载。另实测回环、密码 ACL、HTTPS、代理入口及 Native stdio，专项测试 106 项通过。 |
| 上下文与阈值 | Chrome 下检查 320、390、1440 像素及浅／深主题。滑杆、键盘、数字输入、预览、保存和恢复默认通过。采样按 UTF-8 文本体积着色，不是 token 归因。 |

## Chrome 页面测试

用本机 Chrome 按页面和交互验收，扩展回归 **163 项通过、0 项失败**（16 个测试文件）。会话总览、目录浏览和文件下载连到本机 Web 服务；界面测试用本地数据固定输入，真实 Native 流式回复和交接也单独跑过。

| 页面 | 验收操作 |
| --- | --- |
| 会话侧栏与会话管理 | 切换项目和会话，刷新后恢复选中项；在 1440px 和 390px 下从 CLI 历史恢复、交回 CLI，保留图片草稿。 |
| 会话总览 | 预览未选为当前工作区的会话，加载早期消息及大段正文、工具输出，检查批量删除回执和剩余记录。 |
| 文件与输入框 | 目录切换、创建、授权、移除，范围下载，图片粘贴和文件草稿，斜杠命令补全，发送、引导和排队。 |
| 运行详情 | 上下文与阈值、待办、后台任务、子代理阅读器、ACP 入口、混合路由和 DAG 波次图。 |
| GenUI | 教学卡片、表单和本地预览；刷新恢复卡片状态，确认草稿表单的提交行为。 |
| 连接与布局 | 重启 Native、SSE 重连、切换语言和主题；检查窄屏抽屉、桌面停靠、键盘焦点及草稿恢复。 |

## 复跑

```powershell
bun install --frozen-lockfile
bun run check
bun run npm:pack
pwsh -NoProfile -File scripts/verify-windows-installed.ps1

$env:BUN_CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
bun test ./test/cli-history-delete.test.ts ./test/session-overview.test.ts ./test/context-controls-browser.test.ts --timeout 45000
bun test ./test/session-handoff.test.ts ./test/session-branches.test.ts --timeout 20000
```

扩展 Chrome 回归：

```powershell
$env:BUN_CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:OMO_HANDOFF_CHROMIUM = $env:BUN_CHROME_PATH
bun test ./test/acp-workbench-browser.test.ts ./test/composer-attachments.test.ts `
  ./test/context-controls-browser.test.ts ./test/dag-graph.test.ts `
  ./test/engine-restart-browser.test.ts ./test/execution-ui.test.ts `
  ./test/genui-rich-browser.test.ts ./test/genui-teaching-browser.test.ts `
  ./test/handoff-web.test.ts ./test/session-overview-browser.test.ts `
  ./test/session-path-download-web.test.ts ./test/session-sidebar.test.ts `
  ./test/web-reconnect.test.ts ./test/workbench-alignment.test.ts `
  ./test/workbench-state-browser.test.ts ./test/workspace-folder-browser.test.ts --timeout 45000
```

安装验收脚本创建临时任务并在结束时注销，测试产物保留在 `artifacts/windows-installed/`。升级安装包后若要更新既有任务的注册环境（例如 Native 入口、PATH 或离线选项），按 [服务管理](service.md) 说明重新注册；验收不会修改用户现有任务。

## 验收边界

- Windows 上不支持 **CLI 实时**、**跟随 CLI** 或**目录浏览器直接上传文件**。普通会话内的附件能力与后者是不同入口。
- 未验证 Windows 10、ARM64、非 NTFS 或网络卷日志删除、真实 ACP 账号、注销／重登触发和睡眠唤醒。对于已损坏或无法验证的 Native 登记，删除仍保守拒绝。
- 本机通过了带空格、`&` 和中文的 npm 安装路径。避免把包安装到含字面量 `%TEMP%` 等环境变量引用的目录；计划任务可能展开启动参数中的这类路径。数据目录中的同样字面量已通过回归。
- 无筛选的全量 Bun 套件在 Windows 仍未通过。本次 `bun test --timeout 10000` 记录为 **729 通过、318 跳过、70 失败**：55 项来自 POSIX 私有 socket 与 Windows 不支持的 CLI 实时／跟随测试组，7 项在夹具创建符号链接时被当前账户权限拒绝，另 8 项在改名或清理被进程占用的目录时失败。表格仅列实际完成的验收，不以专项通过替代全量结果。

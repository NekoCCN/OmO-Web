# 用户服务管理

本文介绍如何通过已安装的 npm CLI（`omo-web`）将 OmO Web 注册为当前用户的后台服务，实现开机登录后自动启动与统一启停。完整环境变量与访问控制说明见[使用详解](usage.md)，npm 安装步骤见[安装与发版](install-release.md)。

## 适用范围与边界

`omo-web service` 管理的是**当前登录用户的用户级服务**，注册时无需管理员或 `root` 提权，不保存账户密码，也不安装额外系统依赖：

- **不是 Windows SCM 系统服务**：在 Windows 上以当前用户的任务计划程序（Task Scheduler）登录任务运行，不使用 `SYSTEM`。新注册的任务使用 Windows Script Host 作为图形启动入口，不会弹出命令行窗口；若系统策略禁用了 Windows Script Host，请使用前台方式运行或联系管理员。
- **不同于网页中的「重启 OmO」（Restart OmO）**：浏览器里的「重启 OmO」只重启 Web 服务背后的 OmO Native 引擎子进程，不会重启 OmO Web 进程本身，也不会重新加载 npm 新版本或启动器/环境配置。更新程序或让新配置生效，请使用 `omo-web service restart`（Windows 升级推荐先 `stop` 再 `start`）。
- **不影响 `omo-web serve`**：`omo-web serve` 仍保持前台直接启动、按当前环境变量运行的原语不变，也不会读取启动器保存的设置。

## 前提条件

- 已通过 npm 安装全局命令 `omo-web`（需要 Node.js 18+，例如 `npm install -g omo-web`）。
- 已安装并可在当前环境找到 Bun 1.3+ 与 [OmO Native](https://github.com/code-yeongyu/oh-my-openagent)（`omo`）。
- 同一份数据目录（`OMO_WEB_DATA`，默认 `~/.omo-web`）同时只运行一个 OmO Web 实例。注册前请先关闭占用同一数据目录的 `omo-web` / `omo-web serve` 进程。

## 命令一览

```sh
omo-web service register    # 注册用户服务，立即启动，并配置当前用户登录后自动启动
omo-web service start       # 启动已注册的服务
omo-web service stop        # 停止正在运行的服务（不删除注册项和用户数据）
omo-web service restart     # 重启服务并重新加载启动器设置与当前安装的程序文件
omo-web service status      # 查看服务注册状态与运行状态
omo-web service unregister  # 停止并移除服务注册项（不删除用户数据）
```

> 说明：`status` 反映的是操作系统服务管理器中的注册与运行状态；服务刚启动后，仍需以实际监听地址和日志为准确认 Web 服务是否就绪。

## 快速开始

### 1. 先按需配置访问设置（可选）

如果希望服务监听非本机地址、启用密码登录、配置 HTTPS 或反向代理入口，可以先在交互终端运行 `omo-web`（或 `omo-web tui`），在「访问设置」中完成配置并退出启动器。

这些访问设置会保存在 `${OMO_WEB_DATA}/launcher/settings.json`（默认 `~/.omo-web/launcher/settings.json`，Windows 默认 `%USERPROFILE%\.omo-web\launcher\settings.json`）。访问密码本身存放在私密密码文件（如 `launcher/password.txt` 或已配置的 `OMO_WEB_PASSWORD_FILE`）中，不会以明文写入服务定义。

### 2. 在目标目录与环境中注册服务

**Linux：**

```sh
cd /path/to/your-project
OMO_WEB_WORKSPACES="$HOME/project-a:$HOME/project-b" omo-web service register
omo-web service status
```

**Windows PowerShell：**

```powershell
Set-Location C:\Users\you\project-a
$env:OMO_WEB_WORKSPACES = 'C:\Users\you\project-a;C:\Users\you\project-b'
omo-web service register
omo-web service status
```

`register` 成功后会**立即启动服务**，并在当前用户下次登录时自动启动。

## 配置读取与快照规则

托管服务启动时，配置来自两个层级，请区分「注册时快照」与「每次启动动态读取」：

### 每次启动都会重新读取的配置

每次由服务管理器拉起 OmO Web（包括 `register` 首次启动、`start`、`restart`、用户登录自启以及失败自动重启），都会重新读取 `${OMO_WEB_DATA}/launcher/settings.json` 中的访问设置（对应 `OMO_WEB_HOST`、`OMO_WEB_PASSWORD_FILE`、`OMO_WEB_ALLOW_UNAUTHENTICATED`、`OMO_WEB_ORIGIN`、`OMO_WEB_TLS_CERT`、`OMO_WEB_TLS_KEY`、`OMO_WEB_PROXY_ORIGIN` 及 HTTPS 开关）。

- 在 TUI 中保存过的选项会覆盖继承的同名环境配置。
- 因此，修改 TUI「访问设置」后，只需执行 `omo-web service restart`（或先 `stop` 再 `start`）即可生效，**无需重新注册**。
- 非本机监听或代理入口仍遵循现有的安全限制：必须配置密码文件，或显式设置 `OMO_WEB_ALLOW_UNAUTHENTICATED=1`，否则会拒绝启动。
- 在 Linux 上，`launcher/` 目录必须为当前用户私有（`0700` 权限，设置文件与密码文件为 `0600`）；权限异常时启动器设置会读取失败。

### `register` 时快照的内容

`omo-web service register` 会记录以下信息供后续启动复用，**非 `register` 命令（如 `start`/`restart`）不会改写服务定义**：

- **当前工作目录**：执行 `register` 时的工作目录（未设置 `OMO_WEB_WORKSPACES` 时作为默认工作区）。
- **非敏感环境配置白名单**：捕获 `PATH`、`OMO_WEB_WORKSPACES`，运行时与配置文件路径（包括显式设置的 `OMO_WEB_NATIVE_SCRIPT`），以及 `OMO_OFFLINE`、`SENPI_OFFLINE`、`PI_OFFLINE`。不把敏感凭据或密码明文写入服务定义；访问设置每次启动时从 `launcher/settings.json` 读取。
- **当前安装的入口与运行时位置**：当前全局 npm 前缀下的 `omo-web` 入口以及 Node / Bun 路径。

### 关于 TUI 中的工作目录选择

- 在交互式 TUI（`omo-web` / `omo-web tui`）里临时选择的「工作目录」**仅对当次 TUI 会话生效，不是全局持久化设置**，不会写入 `launcher/settings.json`，也不会被后台服务读取。
- 要让后台服务长期使用指定项目目录，请在执行 `register` 时设置 `OMO_WEB_WORKSPACES`（或在对应目录中注册）。

## 平台行为差异

| 项目 | Linux | Windows |
| --- | --- | --- |
| 底层机制 | `systemd` 用户管理器（`systemd --user`） | 任务计划程序（Task Scheduler）当前用户登录任务 |
| 运行权限 | 当前用户，无需 `sudo` / `root` 提权 | 当前用户交互式受限主体（Interactive Limited Principal），无需管理员提权 |
| 启动时机 | `register` 后立即启动；当前用户登录后启动 | `register` 后立即启动；当前用户登录后启动 |
| 异常重启策略 | 失败后延迟 **5 秒**重启；**60 秒内最多 5 次** | 失败后间隔 **1 分钟**重启；**最多 3 次** |
| 注销 / 休眠行为 | 随用户会话生命周期运行；如需退出登录后继续运行，可自行开启 `linger`（服务注册不会自动开启） | 不做休眠唤醒或注销保活等特殊处理，遵循交互式登录任务的正常生命周期 |
| 停止行为 | 停止服务单元，保留下次登录自启 | 暂停计划任务触发与重试，再等待 Web 退出；`start` / `restart` 会重新启用任务 |

关于 Linux 的 `linger`：如果希望注销 SSH 或桌面会话后后台服务仍持续运行，可由用户按系统策略自行决定是否执行 `loginctl enable-linger "$USER"`；`omo-web service register` 不会自动修改该系统设置。

## 修改配置与版本升级

OmO Web **不支持也不执行静默自动更新**，升级统一由用户通过包管理器显式执行。

### 仅修改 TUI 访问设置（监听地址、密码、HTTPS、代理入口）

1. 运行 `omo-web tui`，在「访问设置」中修改并保存；不用在 TUI 中启动 Web。
2. 退出 TUI 后重启已注册的服务：
   ```sh
   omo-web service restart
   ```

### 原路径就地升级（npm 全局前缀与 Bun 路径不变）

当新版 `omo-web` 安装在**同一个 npm 全局前缀**，且任务启动方式、Node 与 Bun 路径未发生变化时，升级后通常无需重新注册。**例外：Windows 旧任务若直接启动 `node.exe`，要消除启动弹窗，安装新包后必须注销并重新注册；仅 `start` 或 `restart` 不会替换任务入口。** 用原来的 `OMO_WEB_DATA` 注销，并在原工作目录和所需环境下重新注册；会话数据和设置会保留。

**Windows（推荐先停、再更、后启）：**

```powershell
omo-web service stop
npm install -g omo-web@latest
omo-web service start
```

> Windows 上先停止服务再运行 `npm install -g`，可避免旧进程占用文件导致更新或重启异常。

**Linux（可直接更新后重启）：**

```sh
npm install -g omo-web@latest
omo-web service restart
```

### 何时需要重新注册（`unregister` 后再 `register`）

发生以下任一变化时，原服务定义里的路径或环境快照已过时，请先注销再重新注册：

- 更换了 npm 全局安装前缀（例如切换了 Node 版本管理器或全局包目录）。
- 更换了 Node 或 Bun 的可执行文件路径。
- 需要修改注册时快照的当前工作目录或环境变量（例如增删 `OMO_WEB_WORKSPACES`、更改 `OMO_WEB_PORT`、`OMO_WEB_BIN`、`OMO_WEB_CLI_AGENT_DIR` 或 `PATH`）。如果改了 `OMO_WEB_DATA`，请先用旧值注销；新数据目录对应不同的注册名。

步骤：

```sh
omo-web service unregister
# 切换到新工作目录并设置所需环境变量后：
omo-web service register
```

## 停止、注销与数据保留

- **`omo-web service stop`** 停止托管进程，不删注册或数据。Windows 先停用任务触发，再确认进程已退出；未确认退出时不会继续重启或注销。
- **`omo-web service unregister`** 只移除当前服务对应的任务或单元定义，**绝不删除**以下用户数据：
  - `OMO_WEB_DATA`（默认 `~/.omo-web`）中的会话索引数据库、私有日志、附件与 `launcher/settings.json` / 密码文件 / 自签证书。
  - OmO Native profile 中的配置与共享会话日志。

如需彻底清理数据，请在确认无需保留会话与设置后手动删除对应目录。

## 常见问题

- **改了 `OMO_WEB_WORKSPACES` 但服务里没生效**：`OMO_WEB_WORKSPACES` 是在 `register` 时快照的，直接 `restart` 不会读取新终端里的环境变量。请执行 `omo-web service unregister`，在新环境中重新 `omo-web service register`。
- **在 TUI 里选了目录，但服务重启后没有这个目录**：TUI 的工作目录选择是单次临时生效，不是全局设置。请通过 `OMO_WEB_WORKSPACES` 并在注册时传入。
- **点了网页里的「重启 OmO」，但新版本或新密码没生效**：网页按钮只重启 OmO Native 引擎子进程。请在终端执行 `omo-web service restart`（Windows 升级请按 `stop` → `npm install -g omo-web@latest` → `start`）。
- **端口已被占用**：先停止前台实例，或更换端口并重新注册；不要同时运行使用同一数据目录的前台和后台实例。
- **服务启动失败或反复退出**：先运行 `omo-web service status`。Linux 可用 `journalctl --user -u <status 显示的服务名> -n 50`；Windows 可查看任务计划程序中同名任务的上次运行结果。要在前台复现已保存的访问设置，可停止后台服务后从 `omo-web tui` 启动；`omo-web serve` 仅读环境变量。如果需要更新注册时保存的 `PATH`、`OMO_WEB_NATIVE_SCRIPT` 或离线选项，先 `service unregister`，在正确的环境中重新 `service register`；仅重启不会更新这些快照。

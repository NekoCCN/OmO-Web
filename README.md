<div align="center">

# OmO Web

**Take your [OmO Native](https://github.com/code-yeongyu/oh-my-openagent) sessions into the browser.**
Pick up where you left off, keep an eye on your agents, and switch projects without juggling terminal windows.

[![npm version](https://img.shields.io/npm/v/omo-web?style=flat-square&logo=npm)](https://www.npmjs.com/package/omo-web)
[![GitHub release](https://img.shields.io/github/v/release/NekoCCN/OmO-Web?style=flat-square&logo=github)](https://github.com/NekoCCN/OmO-Web/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f81f7?style=flat-square)](LICENSE)
[![Bun >= 1.3](https://img.shields.io/badge/Bun-%E2%89%A51.3-fbf0df?style=flat-square&logo=bun&logoColor=14151a)](https://bun.sh)
[![Platforms: Linux | Windows](https://img.shields.io/badge/platforms-Linux%20%7C%20Windows-57606a?style=flat-square)](#supported-platforms)

**English** · [简体中文](README.zh-CN.md)

[Quick start](#quick-start) · [Session handoff](#session-continuity) · [Workbench](#workbench-capabilities) · [GenUI](#interactive-genui-cards) · [Mobile](#mobile-workspace) · [Background service](#background-service-and-remote-access) · [On-device testing](#supported-platforms) · [Docs](#documentation-and-development)

</div>

![OmO Web desktop workbench in dark mode: workspace-grouped sessions on the left, the Release readiness conversation in the center with a succeeded render_genui call showing a MathML limit formula and step 2 of a stepped derivation, the composer with model, thinking, send mode, and Prompt library controls below, and the docked Run details panel on the right showing Context usage, Context composition text sizes, and Auto-compaction controls](docs/images/readme-v040-overview.webp)

<p align="center"><sub>The desktop workbench: project sessions on the left, the conversation in the middle, and run details on the right.</sub></p>

OmO Web connects to the Native runtime you already use. The browser gives you a place to work; OmO Native handles models, credentials, tools, and session files on your machine.

## At a glance

| Area | What OmO Web gives you |
| --- | --- |
| **Sessions that travel** | Pick up a terminal conversation in the browser or send it back to the CLI. Fork from an earlier message or clone a session to try something new. |
| **Projects and files** | Browse workspaces, page through long transcripts, attach images, and download files your assistant sends with `send_file`. |
| **A closer look at each run** | Steer a reply as it streams, queue the next message, answer questions in chat, and inspect tools, context, todos, and project rules. |
| **Agents and workflows** | Read subagent output alongside the conversation, follow the waves of a DAG, or build a new one with a model and dependencies for each task. |
| **Interactive GenUI cards** | Explore charts and filterable tables, work through a derivation or an algorithm, and fill out a checklist or form inside a reply. |
| **Prompt library and advanced settings** | [Extra powers the workbench controls](#extra-powered-workbench-capabilities) for reusable prompts, session modes, compaction thresholds, model routing, and ACP backends. |
| **Desktop, phone, and background service** | Docked panels on desktop, drawers on a phone, light and dark themes, and a per-user background service on Linux and Windows. |

## Quick start

### Prerequisites

- **[Bun 1.3+](https://bun.sh/docs/installation)** (`>=1.3.0`) to run the Web server.
- **[OmO Native](https://github.com/code-yeongyu/oh-my-openagent)** (`omo` Native CLI, not the legacy OpenCode plugin) installed with a configured model.
- **Node.js 18+** if you install the global npm launcher (`omo-web`).

### Install and launch

```sh
npm install -g omo-web
cd /path/to/your/project
omo-web
```

Choose a workspace and select **Start web**, then open the address the launcher prints (usually `http://127.0.0.1:4317`). Use `omo-web tui` to open the menu explicitly. For scripts, `omo-web serve` reads its settings from the environment.

Prefer running from a source checkout or a verified Bun-only `.tar.gz` release archive? See [Install, upgrade, and release](docs/install-release.md) and [Distribution options](docs/distribution.md).

## Session continuity

OmO Web shares the same Native session journal directory as your local CLI when both use the same OmO profile.

1. Run `omo-web`, pick a working directory, review **Access settings**, and choose **Start web** (or register a background instance with **Background service** on Linux and Windows).
2. Open the printed URL, open **Sessions** in the sidebar, pick the project directory and CLI record, and choose **Continue in Web** (quit that session in its terminal first). Choose **New session** to start fresh.
3. To return to the terminal, wait for the active turn and any pending questions to finish, then select **Manage session → Continue in CLI** and run the printed command.

| Goal | Action | Behavior |
| --- | --- | --- |
| Move a terminal session into the browser | **Continue in Web** | Takes over the shared session journal; quit the session in its terminal first so Native ownership checks succeed. |
| Watch a running terminal session on Linux | **Follow CLI** | View the active terminal conversation from an authorized workspace. |
| Control a live terminal session on Linux | **CLI live** | Connect to a TUI with Native control enabled to view its replies, send messages, or stop the current turn. Handle private prompts in the terminal. |

Finish the current turn and answer any pending questions before handing a session off. If you want to explore a different approach, fork from a message or clone the current branch. Your original conversation stays put.

## Workbench capabilities

### History, workspaces, and files

- **Find the conversation you need.** The sidebar groups sessions by workspace. **Sessions** lists the actual CLI history, so two files with the same title stay separate. Preview a conversation before you resume it, or use **Load older messages** to read further back.
- **Clear the rail or clean up history.** **Pause** stops the turn and clears its queue while keeping your draft. **Remove from Web** takes the session off the sidebar and leaves its journal alone. On Linux and x64 Windows with local NTFS, **Delete from CLI** moves selected journals to `.omo-web-trash/` for recovery.
- **Work with local files.** Choose **Open directory** to browse, then **Use for sessions** to add a folder to the workbench. Attach up to four PNG, JPEG, GIF, or WebP images per message, about 2 MiB each. Try asking, “Send me the acceptance report with `send_file`.” The assistant can attach a file from the workspace, and the download can resume if interrupted.
- **Read the output where it happened.** Replies support Markdown, TeX, highlighted code, tables, footnotes, and task lists. Expand grouped inspection calls to read each tool's arguments and result.

### Runtime, context, and tools

Replies stream live. While a turn is running, **Steer** redirects the active turn and **Queue** schedules the message right after it; if the turn has already stopped or the session is idle, sending with **Steer** or **Queue** selected starts a regular new turn. Answer Native confirmations, choices, text inputs, and structured questions inline; private prompts stay in the local CLI and never pass through the browser. OmO Web does not set a tool approval mode; tool permissions remain under OmO Native.

Here's where to find the controls as you work:

| Open | What you'll find |
| --- | --- |
| **Options** in the composer | Model, thinking level, send mode, and the Prompt library. On wide screens these sit right beside the composer. |
| **Manage session → Run settings** | Session mode, fast mode for supported models, and manual and automatic compaction controls. |
| **Run details → Overview** | See how much of the context window is in use and where compaction kicks in. The bar changes color at the threshold and when full. Expand **Context composition** for a breakdown by sampled UTF-8 text size, with entry and tool counts. |
| **Run details → Agents / DAG** | Browse routes, launch an ACP agent, read subagent output beside the chat, and follow tasks through the wave graph. |
| **Run details → Todo / Jobs** | Check current and past todos, background jobs, branch memory, and the project's `AGENTS.md`. |
| **Run details → Tools** | See the commands, extensions, and MCP servers available to this session, or manage ACP backends. |

Prefer the keyboard? Type `/` or `$` in an empty composer to search, then press Enter or Tab to put the command in your draft. For the full command picker, open **Manage session → CLI compatibility**.

<table align="center">
  <tr><th>History preview</th><th>Context threshold</th><th>Background jobs</th></tr>
  <tr>
    <td><img src="docs/images/readme-session-preview.webp" width="240" alt="Session history preview with a Load older messages button" /></td>
    <td><img src="docs/images/readme-context-threshold.webp" width="240" alt="Context usage bar and auto-compaction threshold slider with a numeric entry" /></td>
    <td><img src="docs/images/readme-background-jobs.webp" width="240" alt="Background jobs panel showing a shell and monitor states" /></td>
  </tr>
</table>

<details>
<summary>Built-in slash shortcuts in the composer</summary>

| Goal | Commands |
| --- | --- |
| Start, resume, or rename sessions | `/new`, `/resume`, `/rename` |
| Inspect session info or branch tree | `/session`, `/tree` |
| Branch or duplicate from here | `/fork`, `/clone` |
| Switch model, thinking level, or compact | `/model`, `/thinking`, `/compact` |
| Open current session settings | `/settings` (`/setting`) |
| View todos, subagents, DAGs, or rules | `/todo`, `/tasks`, `/dag`, `/rules` |
| Open command and hotkey reference | `/help`, `/hotkeys` |

</details>

### Subagents, model routing, and DAGs

<table align="center">
  <tr><th>Native and ACP routes</th><th>Mixed DAG editor</th><th>Subagent output</th></tr>
  <tr>
    <td><img src="docs/images/readme-acp-routes.webp" width="240" alt="Roles and categories showing Native models beside ACP bindings" /></td>
    <td><img src="docs/images/readme-dag-editor.webp" width="240" alt="DAG editor assigning different routes and models to ACP and Native nodes" /></td>
    <td><img src="docs/images/readme-agent-reader.webp" width="240" alt="Floating subagent reader with the answer and recorded tool activity" /></td>
  </tr>
</table>

<details>
<summary>See a live DAG alongside tool output</summary>

![Earlier OmO Web capture: grouped tool output beside a two-wave runtime DAG](docs/images/readme-desktop.webp)

The wave graph shows which tasks can run together while tool output stays in the conversation.

</details>

- **Choose who does the work.** In **Agents → Roles and categories**, find Native model routes and ACP bindings by role. Pick a model from the catalog, enter a model ID, or add a custom route with **New route**.
- **Give each task a place in the graph.** In **DAG → New DAG**, set a route, model, brief, and dependencies for each node. For example, run a code review and a test pass in parallel, then have a third agent pull the findings together. Mix Native and ACP routes in the same graph without changing your main model or chat draft.
- **Read the results beside the chat.** Launch an external agent from **ACP agents**, then open its Markdown output from the run list. Inspect the graph and prepare the next DAG while a turn runs; save changes or dispatch once the session is idle.
- **Set up and check ACP backends.** Search models, run free preflight checks, or set defaults in **Tools → ACP backends**. Model verification asks for confirmation before making a request that may incur a charge. For dispatch, set up a compatible runtime and `OMO_EXTERNAL_SUBAGENTS_MANIFEST` using the [ACP guide](docs/extra-omo-extension.md).

### Extra-powered workbench capabilities

Extra's controls sit alongside the rest of your workbench. Use the panels below, or look up the equivalent command if you already know it from the terminal.

| To do this | Open | CLI command |
| --- | --- | --- |
| Save a release checklist or review prompt for reuse | **Prompt library** in the composer, under **Options** on narrow screens | `/prompts` |
| Switch between `omo`, `standard`, and `bot` | **Manage session → Run settings → Session mode** | `/mode` |
| Tune when the current model compacts | **Run details → Overview → Auto-compaction** | `/auto-compact` |
| Set model, thinking level, or ACP binding for a role or category | **Run details → Agents → Roles and categories** | `/subagent-model` |
| Search ACP models, run a preflight check, or manage a backend | **Run details → Tools → ACP backends** | `/acp-model` |

At startup, Web reuses Extra from the Native profile or tries to install the [pinned version `ffc0bcc`](https://github.com/NekoCCN/extra-omo-extension/tree/ffc0bcceaae9945079583c72633a84a319129057). Sessions, files, context sampling, and GenUI run independently. For ACP accounts, runtimes, and manifests, see the [Extra and ACP setup guide](docs/extra-omo-extension.md).

## Interactive GenUI cards

![OmO Web desktop transcript in light mode showing the interactive GenUI flowchart titled Can we release?: an SVG diagram with Open change, Checks pass?, Fix failures (checked) with a dashed Rerun loop, and Ready to merge, followed by interactive node cards and the selected Fix failures detail box with the Rerun action button](docs/images/readme-v040-genui-flow.webp)

<p align="center">
  <sub>Follow the failure branch, inspect the fix, then jump back to the check.</sub>
</p>

GenUI v2 (`render_genui`) lets the assistant render structured interactive cards inline with **36 block types**, **5 chart modes** (`bar`, `line`, `area`, `stacked-bar`, `scatter`), **11 form field types**, and **10 checked example payloads**:

| Domain | Included blocks |
| --- | --- |
| **Teaching & technical** | Offline KaTeX MathML `math`, stepped `derivation`, interactive connected `flowchart` (SVG edges, loop indicators, branch controls), `algorithm-trace`, single-question `quiz`, and `flashcard`. |
| **Data & decisions** | `metrics`, `chart`, `donut`, `heatmap`, `score-matrix`, `histogram`, `range`, `gauge`, `progress`, searchable/sortable/filterable `table`, `comparison`, `callout`, `facts`, `ranked-list`, `quote`, `code`, `diff`, and live `preview`. |
| **Workflows, layouts & forms** | `stepper`, `checklist`, `kanban`, `schedule`, `timeline`, responsive `columns`, `tabs`, `section`, `group`, draft-filling forms (`submitLabel`), `previewOnly: true` local-preview forms, and `choices`. |

Try this in a Web conversation:

> Build a GenUI release review from the latest test results. Start with the pass and fail counts, then give me a filterable table by platform and a release checklist. Keep the checklist local. In a separate draft form, let me select a platform and add a follow-up note for review before I send it.

Tabs, filters, checklists, and previews run locally in the browser. A draft form can hand your answers to the composer when you're ready to review and send them.

<p align="center"><img src="docs/images/readme-genui-charts.webp" width="580" alt="A GenUI release review with tabs, a throughput chart, and stacked bars for release progress" /></p>

Full schema, validation limits, and copy-ready payloads live in the [GenUI guide](docs/genui.md) and [genui-examples.json](docs/genui-examples.json).

## Mobile workspace

<div align="center">
<table>
  <tr>
    <th align="center">Interactive card &amp; compact composer (light)</th>
    <th align="center">Session drawer over dimmed chat (dark)</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/readme-v040-mobile-genui.webp" width="300" alt="OmO Web on a mobile browser in light mode showing the Can we release? GenUI flowchart with Fix failures selected, stacked accessible node controls, and the compact composer with Options, Attach, and Send" /></td>
    <td align="center"><img src="docs/images/readme-v040-mobile-sessions.webp" width="300" alt="OmO Web on a mobile browser in dark mode with the session drawer open over the dimmed conversation, listing four Release Studio demo sessions with Release readiness checked active" /></td>
  </tr>
</table>
</div>

<p align="center">
  <sub>Real mobile viewport captures (390×920 CSS px at 2× DPR, touch emulation) showing the same session in light and dark mode.</sub>
</p>

On phones and narrow layouts, sidebars fold behind the top header buttons so the conversation keeps full width, and **Run details** opens as an overlay drawer. **Model**, **Thinking level**, **Send mode**, and **Prompt library** (when Extra is available) sit inside composer **Options** on narrow screens and move inline alongside model controls on wide desktops. Appearance (light / dark / system), five color palettes, and language (English / 简体中文) live in the header's **Appearance and language** popover.

## Background service and remote access

### Per-user background service

With the npm CLI installed, register OmO Web as a background service for the current user without `root` or administrator elevation:

```sh
omo-web service register    # register, start immediately, and auto-start at user login
omo-web service status      # check OS service registration and running state
omo-web service restart     # reload saved launcher settings or an in-place upgrade
omo-web service stop        # stop without deleting registration or user data
omo-web service unregister  # remove registration; preserves OMO_WEB_DATA and OmO profile
```

Linux uses `systemd --user`. Windows uses Task Scheduler and starts newly registered services without opening a console. **Restart OmO** in the browser restarts the Native engine; `omo-web service restart` restarts the web service and reloads its access settings. If an older Windows task still launches `node.exe` directly, [register it again after upgrading](docs/service.md#修改配置与版本升级) to switch to the new launcher.

### Access from another device

The default address, `127.0.0.1:4317`, is for a browser on the same machine. To connect from a phone or another computer, choose a network interface in **Access settings**, enable a password, and select direct HTTPS or a reverse proxy. Use `omo-web password-file` to create a private password file and `OMO_WEB_PROXY_ORIGIN` to set the public proxy URL. See [remote access setup](docs/usage.md#密码与远程访问) for the configuration. OmO Native keeps your model keys and tool permissions on the host.

## Supported platforms

| Platform | Tested on-device |
| --- | --- |
| **Linux** | Interactive launcher, CLI handoff, live control and follow mode, `systemd --user`, bulk journal cleanup, GenUI, Extra settings, and context sampling. |
| **Windows 11 x64** | **End-to-end acceptance, from install to daily use.** npm launcher, console-free background service, first Native session, streaming, restart and CLI handoff. The 163-case Chrome regression covers session management and history preview, workspace browsing, attachments and downloads, run details, agents, DAGs, GenUI, and desktop and phone-width layouts. See the [Windows test notes](docs/windows-acceptance.md). |

## Documentation and development

### Build and test from source

```sh
bun install --frozen-lockfile
bun run check          # TypeScript type-check
bun test               # regression test suite
bun run build          # browser bundle (dist/app.js)
bun run serve          # start without rebuilding
```

Package artifacts with `bun run release:pack` (Bun-only `.tar.gz` + `.sha256`) or `bun run npm:pack` (installable `.tgz` under `dist/npm/`). Keep `OMO_WEB_DATA` (default `~/.omo-web`) and your OmO profile when upgrading.

On Windows, run `pwsh -NoProfile -File scripts/verify-windows-installed.ps1` after `bun run npm:pack` to check the installed launcher, Task Scheduler lifecycle, and first Native session against a disposable profile. It requires an installed `omo.exe` on `PATH` and makes no model requests.

### Documentation map

| Document | Covers |
| --- | --- |
| [Usage reference](docs/usage.md) | Workspaces, environment variables, password/HTTPS/proxy setup, CLI interoperability, commands, troubleshooting |
| [GenUI guide](docs/genui.md) & [examples](docs/genui-examples.json) | All 36 v2 block types, 11 form fields, teaching blocks, validation rules, and checked payloads |
| [Extra OmO Extension & ACP](docs/extra-omo-extension.md) | First-party vs. Extra vs. terminal-only boundaries, startup auto-install, context sampling, ACP setup |
| [Background service](docs/service.md) & [Windows acceptance](docs/windows-acceptance.md) | Service commands, settings and upgrades; on-device evidence and verification commands |
| [Install, upgrade & release](docs/install-release.md) | Source, GitHub Releases archive, npm launcher, and maintainer release steps |
| [Distribution options](docs/distribution.md) | npm, GitHub Releases, and packaging trade-offs |
| [Web API](docs/web-api.md) & [Transcript paging](docs/transcript-paging.md) | Internal HTTP/SSE endpoints, auth tokens, and bounded transcript paging |
| [CLI parity matrix](docs/parity/local-cli-web-matrix.md) & [Interface conventions](DESIGN.md) | Local CLI-to-Web capability audit and UI design specifications |
| [Release notes](https://github.com/NekoCCN/OmO-Web/releases/latest) | Version history and downloadable release assets |

## Credits and license

OmO Web is built for [OmO Native](https://github.com/code-yeongyu/oh-my-openagent) (using [Senpi](https://github.com/code-yeongyu/senpi) RPC), with session and extension layering inspired by [PI WEB](https://github.com/jmfederico/pi-web) and optional integration with [Extra OmO Extension](https://github.com/NekoCCN/extra-omo-extension).

Licensed under the [MIT License](LICENSE). Bundled release archives retain the license texts of their third-party components (including `markdown-it`, `KaTeX`, `highlight.js`, `Zod`, and `Teenyicons`).

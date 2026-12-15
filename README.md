<div align="center">

# OmO Web & Extra OmO Extension

**Browser workbench and extension suite for [OmO Native](https://github.com/code-yeongyu/oh-my-openagent) (targeting `5.1.108`).**
Continue terminal sessions in your browser, manage prompts, modes, compaction, subagent routes, and ACP backends from dedicated panels, and inspect live DAGs or interactive GenUI cards across desktop and mobile.

[![npm version](https://img.shields.io/npm/v/omo-web?style=flat-square&logo=npm)](https://www.npmjs.com/package/omo-web)
[![GitHub release](https://img.shields.io/github/v/release/NekoCCN/OmO-Web?style=flat-square&logo=github)](https://github.com/NekoCCN/OmO-Web/releases/latest)
[![Extra OmO Extension](https://img.shields.io/badge/Extra-NekoCCN%2Fextra--omo--extension-0f766e?style=flat-square&logo=github)](https://github.com/NekoCCN/extra-omo-extension)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f81f7?style=flat-square)](LICENSE)
[![Bun >= 1.3](https://img.shields.io/badge/Bun-%E2%89%A51.3-fbf0df?style=flat-square&logo=bun&logoColor=14151a)](https://bun.sh)
[![Platforms: Linux | Windows](https://img.shields.io/badge/platforms-Linux%20%7C%20Windows-57606a?style=flat-square)](#supported-platforms)

**English** · [简体中文](README.zh-CN.md)

[Quick start](#quick-start) · [Architecture](#architecture-and-boundaries) · [Session handoff](#session-continuity) · [Workbench](#omo-web-workbench) · [Extra guide](#extra-omo-extension-guide) · [GenUI](#interactive-genui-cards) · [Mobile](#mobile-workspace) · [Service & remote](#background-service-and-remote-access) · [Platforms](#supported-platforms) · [Docs](#documentation-and-development)

</div>

![OmO Web desktop workbench in dark mode: workspace-grouped sessions on the left, the Release readiness conversation in the center with a succeeded render_genui call showing a MathML limit formula and step 2 of a stepped derivation, the composer with model, thinking, send mode, and Prompt library controls below, and the docked Run details panel on the right showing Context usage, Context composition text sizes, and Auto-compaction controls](docs/images/readme-v040-overview.webp)

<p align="center"><sub>OmO Web desktop workbench: workspace-grouped sessions on the left, live chat and GenUI in the center, and Run details with Extra controls on the right.</sub></p>

OmO Web gives [OmO Native](https://github.com/code-yeongyu/oh-my-openagent) a full browser workbench, while [Extra OmO Extension](https://github.com/NekoCCN/extra-omo-extension) adds prompt management, session modes, per-model compaction thresholds, subagent route editing, ACP backend management, and TUI layout tools. Together, they keep models, credentials, tool permissions, and session journals on your local machine while giving you clean visual panels in the browser and matching commands in the terminal.

## At a glance

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Sessions that travel</strong><br/>
      Pick up a CLI session in the browser with <b>Continue in Web</b>, watch or control live Linux terminals with <b>Follow CLI</b> and <b>CLI live</b>, hand back with <b>Continue in CLI</b>, or branch via <b>Fork</b> and <b>Clone</b>. <a href="#session-continuity">Read more</a>
    </td>
    <td width="50%" valign="top">
      <strong>Extra: 7 selected of 8 packaged</strong><br/>
      OmO Web selects 7 of Extra's 8 extensions (omitting <code>herdr-status</code>): 5 map directly to workbench panels via structured RPC, while 2 focus on terminal UI with read-only queries. <a href="#extra-omo-extension-guide">Read more</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Projects, files, and live turns</strong><br/>
      Group sessions by workspace, page older history, attach up to 4 images, download files via <code>send_file</code>, steer or queue turns mid-stream, and answer Native questions inline. <a href="#omo-web-workbench">Read more</a>
    </td>
    <td width="50%" valign="top">
      <strong>Subagents, routing, and mixed DAGs</strong><br/>
      Edit Native roles and categories, configure ACP bindings and Thinking overrides, build mixed Native + ACP DAGs, and read subagent Markdown output beside the chat. <a href="#subagents-model-routing-and-dags">Read more</a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Interactive GenUI v2 cards</strong><br/>
      Render 63 block types, 5 chart modes, 11 form field types, and interactive lessons locally in the browser. <a href="#interactive-genui-cards">Read more</a>
    </td>
    <td width="50%" valign="top">
      <strong>Mobile, themes, and background service</strong><br/>
      Use overlay drawers on phones, pick from 5 palettes and light/dark/system themes, and run per-user background services via <code>systemd --user</code> or Windows Task Scheduler. <a href="#background-service-and-remote-access">Read more</a>
    </td>
  </tr>
</table>

## Architecture and boundaries

![Three-layer architecture diagram showing Browser Workbench, Bun Local Web Service with Private Stdio Host, and OmO Native target 5.1.108 with Extra 7-of-8 extension layering](docs/images/readme-architecture-en.svg)

<p align="center"><sub>Three-layer architecture: browser UI in OmO Web, private stdio RPC host in the Bun server, and local models, permissions, and Extra extensions under OmO Native.</sub></p>

## Quick start

### Prerequisites

- **[Bun 1.3+](https://bun.sh/docs/installation)** (`>=1.3.0`) to run the OmO Web server.
- **[OmO Native](https://github.com/code-yeongyu/oh-my-openagent)** (`omo` Native CLI, not the legacy OpenCode plugin; currently targeting **5.1.108**) installed with at least one configured model.
- **Node.js 18+** if you install the global npm launcher (`omo-web`).

### 1. Install and launch OmO Web

```sh
npm install -g omo-web
cd /path/to/your/project
omo-web
```

Pick a workspace in the launcher and select **Start web**, then open the printed URL (usually `http://127.0.0.1:4317`). Use `omo-web tui` to open the interactive menu explicitly, or `omo-web serve` in scripts to configure host, port, and workspaces from environment variables.

Want to run from a source checkout or download a verified Bun-only `.tar.gz` release archive? See [Install, upgrade, and release](docs/install-release.md) and [Distribution options](docs/distribution.md).

### 2. Enable Extra OmO Extension

You have two ways to use Extra depending on whether you start in the browser or the terminal:

- **Automatic in OmO Web:** At startup, OmO Web checks your Native profile directory (`OMO_WEB_CLI_AGENT_DIR`, then `OMO_CODING_AGENT_DIR`, `SENPI_CODING_AGENT_DIR`, `PI_CODING_AGENT_DIR`, or `~/.omo/agent`). If a verified `NekoCCN/extra-omo-extension` checkout is already there, Web reuses it without duplicating files or changing CLI extension filters. When none is present, Web only tries to install the [pinned revision `cc9331c`](https://github.com/NekoCCN/extra-omo-extension/tree/cc9331cdfb1e5aca9e4bf77cdf8b5219893cff1b) within an ~22s startup budget; it does not auto-install a newer ACP adapter.
- **Standalone in OmO CLI / TUI:** Run the command below, then restart OmO or run `/reload` in an idle session to load all 8 extensions from [`package.json`](https://github.com/NekoCCN/extra-omo-extension/blob/main/package.json):

```sh
omo install git:github.com/NekoCCN/extra-omo-extension
```

To load only specific extensions in the CLI, list their paths under `extensions` in your Native `settings.json`:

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
> If offline flags (`OMO_OFFLINE`, `SENPI_OFFLINE`, or `PI_OFFLINE`) are set, another instance holds `web-extra-install.lock`, provenance checks fail, or installation times out, OmO Web still starts normally without Extra panels. Core Web features (sessions, files, context composition sampling, and GenUI) work without Extra.

## Session continuity

![Workflow diagram comparing Terminal-to-Browser session handoff and ACP staged dispatch boundaries](docs/images/readme-continuity-acp-en.svg)

OmO Web shares the same Native session journal directory as your local CLI whenever both point to the same OmO profile:

1. Run `omo-web`, select a working directory, review **Access settings**, and choose **Start web** (or register a background instance under **Background service** on Linux and Windows).
2. Open the printed URL, go to **Sessions** in the sidebar, pick the project folder and CLI record, and click **Continue in Web** (quit that session in its terminal first so Native ownership checks pass). Click **New session** to start a fresh thread.
3. To return to the terminal, wait for the active turn and any pending questions to finish, then select **Manage session -> Continue in CLI** and run the printed command.

| Goal | Action | Behavior |
| --- | --- | --- |
| Move a terminal session into the browser | **Continue in Web** | Takes over the shared session journal; quit the session in its terminal first so Native ownership checks succeed. |
| Watch a running terminal session on Linux | **Follow CLI** | Read-only view of the active terminal conversation from an authorized workspace. |
| Control a live terminal session on Linux | **CLI live** | Attach to a TUI with Native control enabled to view replies, send messages, or stop the current turn. Private prompts stay in the terminal. |
| Branch without touching the original | **Fork / Clone** | Fork from an earlier message or clone the current branch into a separate Web session while keeping the source intact. |

Finish the active turn and answer pending questions before handing a session off. Custom `sessionDir` overrides outside the default profile workspace layout aren't supported for shared discovery.

## OmO Web workbench

### History, workspaces, and files

- **Find the conversation you need:** The sidebar groups sessions by workspace. **Sessions** lists actual CLI records so duplicate titles stay separate. Preview a transcript before resuming, or click **Load older messages** to page backward through long sessions.
- **Clean up the rail or CLI history:** **Pause** stops the active turn and clears its queue while preserving your draft. **Remove from Web** removes a thread from the sidebar and leaves its journal untouched. On Linux and x64 Windows with local NTFS, **Delete from CLI** moves selected idle journals to `.omo-web-trash/` for recovery.
- **Work with local files:** Use **Open directory** to browse folders, then **Use for sessions** to add a project root to the workbench. Attach up to 4 PNG, JPEG, GIF, or WebP images per message (about 2 MiB each). Ask the assistant to send artifacts with `send_file` for clickable, HTTP range-resumable workspace downloads.
- **Preview a trusted HTTP service:** With password protection enabled, set `OMO_WEB_LINK_ORIGINS` to exact local or private IPv4 origins such as `http://127.0.0.1:5173`. Ask for a [`send_link`](docs/usage.md#临时网页-send_link) preview in chat. This grants access to the entire configured origin, including writes. Off by default; restarting OmO Web invalidates all links.
- **Readable transcripts:** Replies render Markdown, TeX math, syntax-highlighted code, tables, footnotes, and task lists. Consecutive read-only lookups collapse into a grouped inspection card that expands to show each tool's arguments and result.

<table align="center">
  <tr><th>History preview</th><th>Context &amp; threshold</th><th>Background jobs</th></tr>
  <tr>
    <td><img src="docs/images/readme-session-preview.webp" width="250" alt="Session history preview with a Load older messages button" /></td>
    <td><img src="docs/images/readme-context-threshold.webp" width="250" alt="Context usage bar and auto-compaction threshold slider with numeric entry" /></td>
    <td><img src="docs/images/readme-background-jobs.webp" width="250" alt="Background jobs panel showing shell and monitor states" /></td>
  </tr>
</table>

<details>
<summary>See grouped tool ledger &amp; todo rendering</summary>

<p align="center"><img src="docs/images/tool-ledger.webp" width="420" alt="Grouped inspection tool calls, Todo summary, and Bash output in the OmO Web transcript" /></p>

</details>

### Live runtime, context, and commands

Replies stream in real time. While a turn is running, **Steer** redirects the active turn and **Queue** schedules your message right after it; if the turn has already stopped or the session is idle, sending with either mode selected starts a normal turn. Inline cards handle Native confirmations, choices, text inputs, and structured questions, while private credential or approval prompts stay in the local CLI. OmO Web doesn't override tool permissions; OmO Native enforces your policy.

| Where to open | What you'll find |
| --- | --- |
| **Options** in composer | Model, thinking level, send mode, and **Prompt library** (sits inline beside model controls on wide screens). |
| **Manage session -> Run settings** | Live session mode, fast mode for supported models, session auto-compaction toggle, and manual compaction. |
| **Run details -> Overview** | Context window percentage, compaction trigger bar, expandable **Context composition** (sampled UTF-8 text sizes, entry counts, active tool count; not per-item token billing), and Extra **Auto-compaction** threshold controls. |
| **Run details -> Agents / DAG** | Browse Native and ACP routes, launch ACP agents, read subagent output beside chat, inspect wave graphs, or build a new mixed DAG. |
| **Run details -> Todo / Jobs** | View current and past todos, shell jobs, monitors, branch memory, and the project's `AGENTS.md`. |
| **Run details -> Tools** | Inspect commands, extensions, and MCP servers loaded in this session, or manage ACP backends. |

Type `/` or `$` in an empty composer to search commands and skills, then press Enter or Tab to fill your draft. For the full picker or command mode, open **Manage session -> CLI compatibility**.

<details>
<summary>Built-in slash shortcuts in the composer</summary>

| Goal | Commands |
| --- | --- |
| Start, resume, or rename sessions | `/new`, `/resume`, `/rename` (`/name`) |
| Inspect session info or branch tree | `/session`, `/tree` |
| Branch or duplicate from here | `/fork`, `/clone` |
| Switch model, thinking level, fast mode, or compact | `/model`, `/thinking`, `/fast`, `/compact` |
| Open current session settings or copy reply | `/settings` (`/setting`), `/copy` |
| View todos, subagents, DAGs, or project rules | `/todo`, `/tasks`, `/dag`, `/rules` |
| Open command and hotkey reference | `/help`, `/hotkeys` |

</details>

### Subagents, model routing, and DAGs

<table align="center">
  <tr><th>Native and ACP routes</th><th>Mixed DAG editor</th><th>Subagent output reader</th></tr>
  <tr>
    <td><img src="docs/images/readme-acp-routes.webp" width="250" alt="Roles and categories showing Native models beside ACP bindings" /></td>
    <td><img src="docs/images/readme-dag-editor.webp" width="250" alt="DAG editor assigning different routes and models to ACP and Native nodes" /></td>
    <td><img src="docs/images/readme-agent-reader.webp" width="250" alt="Floating subagent reader with final answer and recorded tool activity" /></td>
  </tr>
</table>

<details>
<summary>See a live two-wave DAG beside grouped tool output</summary>

![OmO Web capture showing grouped tool output beside a running two-wave runtime DAG](docs/images/readme-desktop.webp)

</details>

- **Choose routes and models:** Under **Run details -> Agents -> Roles and categories**, search Native roles and categories alongside ACP bindings. Edit Native models, Thinking levels, or descriptions, configure ACP bindings, or add a custom role/category with **New route**.
- **Compose mixed DAGs:** Under **Run details -> DAG -> New DAG**, set a route, model, task brief, and dependencies per node. Mix Native and ACP nodes in one graph without touching your main session model or chat draft. Routes that don't support overrides inherit their saved route model.
- **Inspect while busy, dispatch when idle:** While a turn runs, you can inspect Overview, Context composition, Roles, ACP agents, and even fill out a New DAG draft. Saves, clears, and dispatches wait until the session is idle.
- **Read subagent output inline:** Launch an external agent from **ACP agents** or open any subagent run to read its Markdown output and tool activity in the floating reader.

## Extra OmO Extension guide

### 7 selected vs. 8 packaged, and management vs. terminal UI

![Diagram of all 8 extensions in Extra OmO Extension showing 7 selected by OmO Web vs 1 omitted, split into 5 Web workbench management extensions, 2 terminal UI extensions with read-only queries, and 1 terminal-only Herdr theme](docs/images/readme-extra-matrix-en.svg)

`extra-omo-extension` ships **8 extensions** in its `package.json`. At startup, OmO Web selects **7** of them (`acpagent`, `agent-detail-style`, `auto-compact`, `planning-guide`, `prompts`, `sidebar-density`, `subagent-model`) and omits `herdr-status`. Within those 7, **5 management extensions** expose full controls inside Web panels via structured Native RPC (`omo.web.extra` and Web ACP/Extra bridges), while **2 terminal UI extensions** keep their `pi-tui` visual rendering in the CLI because Web provides its own browser layout.

| Extension | Web startup | Layer & role | In OmO Web | In OmO TUI / `omo-ext` CLI |
| --- | --- | --- | --- | --- |
| `prompts` | Selected | **Management (RPC)** | Composer -> **Prompt library** (under **Options** on narrow screens) | `/prompts` TUI manager & `omo-ext prompts` |
| `planning-guide` | Selected | **Management (RPC)** | **Manage session -> Run settings -> Session mode** (`omo`/`standard`/`bot`; CLI notice for restricted modes) | `/mode`, `omo-ext mode`, and `omo-session --session-mode` |
| `auto-compact` | Selected | **Management (RPC)** | **Run details -> Overview -> Auto-compaction** slider & preview | `/auto-compact` picker & `omo-ext auto-compact` |
| `subagent-model` | Selected | **Management (RPC)** | **Run details -> Agents -> Roles and categories** (edit, New route, ACP bindings) | `/subagent-model` menu & `omo-ext subagent-model` |
| `acpagent` | Selected | **Management (RPC)** | **Run details -> Tools -> ACP backends**, **Agents -> ACP agents**, and **DAG** model selection | `/acp-model` (`模型列表`), `acp_models` tool, & `omo-ext acp-model` |
| `agent-detail-style` | Selected | **Terminal UI + Read-only** | Native floating subagent reader & collapsible tool groups; `/agent-detail` read-only via CLI compatibility | Scrollable **AGENTS** popup & separate reply/tool-group folding in `pi-tui` |
| `sidebar-density` | Selected | **Terminal UI + Read-only** | Native sidebar & **Todo / Jobs** tabs; `/actions` and `/background` read-only via CLI compatibility | Compact tool/TODO rows, up to 8 **AGENTS**, **BACKGROUND** & `/actions` popups |
| `herdr-status` | **Not selected** | **Terminal UI only** | Not loaded (`webModules` excludes it; Herdr status in Web is read-only snapshot display only) | Applies installed `sakura-nocturne` theme inside Herdr when `HERDR_ENV=1` |

### Prompt library (`prompts` / `/prompts`)

- **Shared per profile:** Saved in `prompts.json` inside your agent home, so prompts follow your OmO profile across repositories rather than living inside one Git repo.
- **Disabled by default & two schedules:** New prompts save disabled. Enable an entry for `start-and-compact` (first normal turn and first normal turn after compaction) or `always` (every normal turn). Workers and background delivery turns don't receive these prompts.
- **Clean boundaries:** `prompts` appends enabled text to the host system prompt without modifying `AGENTS.md`, granting permissions, or invoking any model to manage the library. It stays completely independent of `planning-guide` (`/mode`).

### Session modes and restricted launch modes (`planning-guide` / `/mode`)

Switch live session behavior between **`omo`** (planning checkpoint and orchestration), **`standard`** (plain instructions without planning overlay), and **`bot`** (delegate workspace edits and shell commands to native tasks) from **Run settings -> Session mode** or `/mode`.

Four additional restricted modes require launching a separate dedicated process (`omo-session --session-mode <mode>` or `omo --session-mode <mode>`). They bypass the ACP overlay and automatic user extensions, disable OmO's optional plugin, and use a private copy of startup settings. In OmO Web, selecting one displays its CLI launch command instead of changing the active Web session:

| Restricted mode | Allowed agent tools | Startup restrictions |
| --- | --- | --- |
| `liner` | Normal built-in tools except `eval`; no native Task, DAG, workpool, or ACP dispatch | No command hooks or rule hooks; native MCP and ordinary skills stay available |
| `chat` | Read/search only (`read`, `grep`, `find`, `ls`, `web_search`, `webfetch` where registered); direct shell input refused | Native hooks, MCP, and ordinary skills can load |
| `pure` | Ordinary built-in coding tools, including shell and editing | No MCP, skills, command hooks, or rule hooks |
| `purechat` | Same read/search ceiling and shell refusal as `chat` | Same startup restrictions as `pure` |

### Per-model auto-compaction (`auto-compact` / `/auto-compact`)

Inspect the current model's adaptive baseline and set a custom threshold between `40%` and that baseline using the slider or numeric input under **Run details -> Overview**. Preview reserve tokens, save to user settings (using Native file locks), or reset to default. Saving never triggers immediate compaction, and project settings can still take precedence. In Web, this sits directly beneath **Context composition**, which samples UTF-8 text sizes across system prompt, messages, and tool results on the active branch.

### Subagent routing, ACP backends, and one-shot dispatch (`subagent-model` & `acpagent`)

- **Manifest enablement vs. native role registration:** Enabling or disabling a backend in **Tools -> ACP backends** (`/acp-model`) edits `disabledBackends` in the ACP manifest and stays separate from `omo.json` role registration. A disabled backend stays registered in the manifest, so direct external roles (`external-*`) and bound native roles/categories **fail closed** instead of falling back to Native routing. `/subagent-model` blocks new bindings to disabled backends while letting you inspect or clear existing ones.
- **Three independent routing layers:**
  1. **Direct external role defaults (`managedModels`):** Managed via `/acp-model` `set` (for opted-in roles) or **ACP backends**.
  2. **Explicit per-role & per-category bindings (`roleBindings`, `categoryBindings`):** Managed via `/subagent-model` or **Agents -> Roles and categories**, including optional per-model ACP Thinking overrides.
  3. **One-shot Task / DAG model selection:** Pass `model: "acp:<external-role>/<exact-model-id>"` on a single Task, batch Task item, or DAG node (or pick a model in Web's **ACP agents** / **DAG editor**). Slashes and colons in model IDs are preserved verbatim, mismatched saved Thinking is dropped, defaults aren't overwritten, and nothing is added to the main `/model` list.
- **Discovery & `acp_models`:** In the TUI, `/acp-model` opens a searchable cross-backend catalogue (`模型列表`). In sessions, `acp_models` (`runs: "brain"`) lets the model inspect advertised models when asked. Only models advertised by the adapter during preflight appear; ACP models never enter the main session's model selector.
- **Free preflight vs. confirmed verification:** `list`, `models`, `acp_models`, and default `health` send zero model requests. Only explicit **Verify** (`verify: true` with `confirm: true` in RPC/CLI, or confirming the dialog in Web/TUI) sends one real prompt and may incur cost.
- **Restart required for manifest changes:** Saved manifest edits return `scope: "next_staged_runtime"` and `restartRequired: true`. Running sessions and active tasks keep their startup routes until you restart the staged OmO runtime.
- **Presets & staged ACP runtime:** Extra includes presets for Qoder CLI, Qoder CLI CN, and terminal CodeBuddy Code (not the WorkBuddy desktop client; omit `prompt` on direct external roles). For actual ACP dispatch, prepare a compatible staged runtime and `OMO_EXTERNAL_SUBAGENTS_MANIFEST` per the [Extra and ACP setup guide](docs/extra-omo-extension.md). The pinned `cc9331c` package supports Native `5.1.108`. External ACP dispatch still requires a staged runtime and a manifest. Web automatically reuses a matching verified TUI ACP runtime under `~/.omo/agent` when unconfigured, or lets you pick the launcher and manifest under `omo-web tui` -> **Native runtime** (`OMO_WEB_BIN` / `OMO_WEB_NATIVE_SCRIPT` for `omo-web serve`).

### Headless CLI (`omo-ext`) and Native RPC

From an `extra-omo-extension` checkout with dependencies installed, run the same management and read-only queries without opening a TUI:

```sh
node bin/omo-ext.js mode
node bin/omo-ext.js prompts --data '{"action":"list"}' --json
node bin/omo-ext.js auto-compact --data '{"action":"preview","percent":45}'
node bin/omo-ext.js subagent-model --data '{"kind":"external"}' --json
node bin/omo-ext.js acp-model --data '{"action":"models"}' --json
node bin/omo-ext.js acp-model --data '{"action":"health","role":"external-example"}' --json
```

Native RPC callers invoke the same commands with `--json` via `prompt` and read `OMO_EXT_V1 ` notifications. See Extra's [interface reference](https://github.com/NekoCCN/extra-omo-extension/blob/main/docs/interfaces.md) for schemas, receipts, and error codes.

## Interactive GenUI cards

![OmO Web desktop transcript in light mode showing the interactive GenUI flowchart titled Can we release?: an SVG diagram with Open change, Checks pass?, Fix failures (checked) with a dashed Rerun loop, and Ready to merge, followed by interactive node cards and the selected Fix failures detail box with the Rerun action button](docs/images/readme-v040-genui-flow.webp)

<p align="center"><sub>Interactive GenUI flowchart in light mode: follow branches, inspect node details, and trigger local state transitions inside the reply.</sub></p>

GenUI v2 supports **63 block types**, **5 chart modes**, **11 form field types** and **15 examples**. Web assistants can embed a `genui` JSON fence between paragraphs or call `render_genui` (16 KiB per card).

| Domain | Included blocks |
| --- | --- |
| **Visual explanations** | [Relationships](docs/genui-relations.json), [editorial visuals](docs/genui-studio.json), [practice](docs/genui-practice.json) and [technical diagrams](docs/genui-diagrams.json). |
| **Teaching & technical** | Offline KaTeX MathML `math`, stepped `derivation`, interactive SVG `flowchart` (edges, loop markers, branch jumps), `algorithm-trace`, single-question `quiz`, and `flashcard`. |
| **Interactive exploration** | Follow messages with `sequence`, inspect state changes with `snapshot`, or compare discrete samples with `experiment`. |
| **Data & decisions** | `metrics`, `chart`, `donut`, `heatmap`, `score-matrix`, `histogram`, `range`, `gauge`, `progress`, searchable/sortable/filterable `table`, `comparison`, `callout`, `facts`, `ranked-list`, `quote`, `code`, `diff`, and live `preview`. |
| **Workflows, layouts & forms** | `stepper`, `checklist`, `kanban`, `schedule`, `timeline`, responsive `columns`, `tabs`, `section`, `group`, draft-filling forms (`submitLabel`), local-only forms (`previewOnly: true`), and `choices`. |

Try this prompt in an OmO Web chat:

> Build a GenUI release review from the latest test results. Start with the pass and fail counts, then give me a filterable table by platform and a release checklist. Keep the checklist local. In a separate draft form, let me select a platform and add a follow-up note for review before I send it.

Tabs, filters, checklists, derivations, flowcharts, quizzes, and `previewOnly` forms run locally in the browser without executing code or sending messages. A draft form appends formatted answers to your composer so you can review them before clicking **Send**.

<p align="center"><img src="docs/images/readme-genui-charts.webp" width="580" alt="GenUI release review with tabs, a weekly throughput area chart, and stacked release progress bars" /></p>

Full schemas, validation limits, and copy-ready payloads live in the [GenUI guide](docs/genui.md) and [genui-examples.json](docs/genui-examples.json).

## Mobile workspace

<div align="center">
<table>
  <tr>
    <th align="center">Interactive card &amp; compact composer (light)</th>
    <th align="center">Session drawer over dimmed chat (dark)</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/readme-v040-mobile-genui.webp" width="300" alt="OmO Web on mobile in light mode showing the Can we release? GenUI flowchart with stacked node controls and compact composer" /></td>
    <td align="center"><img src="docs/images/readme-v040-mobile-sessions.webp" width="300" alt="OmO Web on mobile in dark mode with the session drawer open over dimmed conversation" /></td>
  </tr>
</table>
</div>

<p align="center"><sub>Mobile viewport captures (390x920 CSS px at 2x DPR, touch emulation) showing the same session in light and dark mode.</sub></p>

On phones and narrow layouts, sidebars fold behind top header buttons so the transcript keeps full width, and **Run details** opens as an overlay drawer. **Model**, **Thinking level**, **Send mode**, and **Prompt library** (when Extra is active) group inside composer **Options** on narrow screens and move inline on wide desktops. Light/dark/system appearance, 5 color palettes, and English / 简体中文 language switching live in the header's **Appearance and language** popover.

## Background service and remote access

### Per-user background service

With the npm CLI installed, register OmO Web as a user-level background service without `root` or administrator privileges:

```sh
omo-web service register    # register, start immediately, and auto-start at user login
omo-web service start       # start an already registered service
omo-web service status      # check OS service registration and running state
omo-web service restart     # reload saved launcher settings or an in-place upgrade
omo-web service stop        # stop without deleting registration or user data
omo-web service unregister  # remove registration; preserves OMO_WEB_DATA and OmO profile
```

Linux uses `systemd --user`. Windows uses Task Scheduler and starts newly registered services without opening a console window. Clicking **Restart OmO** in the browser restarts only the Native engine child process, while `omo-web service restart` restarts the web server and reloads launcher settings. If an older Windows task still launches `node.exe` directly, [register it again after upgrading](docs/service.md#修改配置与版本升级) to switch to the windowless launcher.

### Access from another device

By default, OmO Web listens only on `127.0.0.1:4317`. To connect from a phone or another machine, choose a listening interface in **Access settings**, set a password, and pick direct HTTPS or a reverse proxy. Generate a private password file with `omo-web password-file <path>`, or set `OMO_WEB_PROXY_ORIGIN` behind a reverse proxy (or `OMO_WEB_ORIGIN`, `OMO_WEB_TLS_CERT`, and `OMO_WEB_TLS_KEY` for direct TLS). See [remote access setup](docs/usage.md#密码与远程访问) for full examples. Model keys and tool permissions always stay on the host.

## Supported platforms

| Platform | Target &amp; recorded on-device evidence |
| --- | --- |
| **Native target** | Current OmO Native target is **5.1.108** (Senpi `2026.12.12`). Web's first-run Extra auto-install pins `cc9331c`, which supports staging for Native `5.1.108`. See [Extra and ACP setup](docs/extra-omo-extension.md) for details and `bwrap` live test commands. |
| **Linux** | Interactive launcher, session handoff, **CLI live** &amp; **Follow CLI**, `systemd --user`, bulk journal trash cleanup, and GenUI. Confirmed on Native `5.1.108` / Senpi `2026.12.12`: live context composition sampling, ordinary native tasks, Extra management panels, and mixed `Native -> ACP -> Native` DAG execution when paired with an updated matching adapter (local mock backend; vendor accounts not certified). |
| **Windows 11 x64** | Recorded end-to-end acceptance on baseline `0.1.41` (`a654bbe`) with OmO Native `5.1.99` / Senpi `2026.12.5`: npm launcher, windowless Task Scheduler service, first Native session, streaming, restart &amp; CLI handoff, and 163 passing Chrome regression cases across sessions, workspace browsing, attachments/downloads, run details, agents, DAGs, GenUI, and desktop/mobile layouts. See [Windows test notes](docs/windows-acceptance.md). |
| **Extra historical baseline** | Earlier TUI extensions (`agent-detail-style`, `sidebar-density`, `subagent-model`, `auto-compact`, `planning-guide`, `herdr-status`) tested on OmO Native `5.1.81` / Senpi `2026.11.19-5`; `/prompts`, ACP staging, Web Extra management, context sampling, and Task/DAG verified on isolated Native `5.1.99` / Senpi `2026.12.5` with local test backends. |

## Documentation and development

### Build and test from source

**OmO Web:**

```sh
bun install --frozen-lockfile
bun run check          # TypeScript type-check
bun test               # regression test suite
bun run build          # browser bundle (dist/app.js)
bun run serve          # start without rebuilding
```

Package artifacts with `bun run release:pack` (Bun-only `.tar.gz` + `.sha256`) or `bun run npm:pack` (installable `.tgz` under `dist/npm/`). Keep `OMO_WEB_DATA` (default `~/.omo-web`) and your OmO profile when upgrading.

On Windows, run `pwsh -NoProfile -File scripts/verify-windows-installed.ps1` after `bun run npm:pack` to verify the installed launcher, Task Scheduler lifecycle, and first Native session against a disposable profile (`omo.exe` on `PATH`, zero model requests).

**Extra OmO Extension (from a local checkout):**

```sh
bun install
bun run test           # local fixture suite without calling models
```

Set `OMO_EXTERNAL_SUBAGENTS_TEST_SOURCE` to an installed `omo-ai` package directory to include Native staging and RPC integration tests.

### Documentation map

| Document | Covers |
| --- | --- |
| [Usage reference](docs/usage.md) | Workspaces, environment variables, password/HTTPS/proxy setup, CLI interoperability, commands, troubleshooting |
| [Extra OmO Extension &amp; ACP](docs/extra-omo-extension.md) | First-party vs. Extra vs. terminal-only boundaries, startup auto-install, context sampling, ACP setup |
| [GenUI guide](docs/genui.md) &amp; [examples](docs/genui-examples.json) | All 63 v2 block types, 11 form fields, teaching blocks, validation rules, and checked payloads |
| [Background service](docs/service.md) &amp; [Windows acceptance](docs/windows-acceptance.md) | Service commands, settings and upgrades; on-device evidence and rerun commands |
| [Install, upgrade &amp; release](docs/install-release.md) &amp; [Distribution](docs/distribution.md) | Source, GitHub Releases archive, npm launcher, packaging trade-offs, maintainer release steps |
| [Web API](docs/web-api.md) &amp; [Transcript paging](docs/transcript-paging.md) | Internal HTTP/SSE endpoints, auth tokens, and bounded transcript paging |
| [CLI parity matrix](docs/parity/local-cli-web-matrix.md) &amp; [Interface conventions](DESIGN.md) | Local CLI-to-Web capability audit and UI design specifications |
| [Extra interfaces](https://github.com/NekoCCN/extra-omo-extension/blob/main/docs/interfaces.md) &amp; [ACP bridge](https://github.com/NekoCCN/extra-omo-extension/blob/main/extensions/external-subagents/README.md) | `omo-ext` CLI, Native RPC receipts, restricted modes, `/acp-model`, `acp_models`, and one-shot dispatch |
| [Release notes](https://github.com/NekoCCN/OmO-Web/releases/latest) | Version history and downloadable release assets |

## Credits and license

OmO Web is built for [OmO Native](https://github.com/code-yeongyu/oh-my-openagent) (using [Senpi](https://github.com/code-yeongyu/senpi) RPC), with session and extension layering inspired by [PI WEB](https://github.com/jmfederico/pi-web) and integrated with [Extra OmO Extension](https://github.com/NekoCCN/extra-omo-extension).

Licensed under the [MIT License](LICENSE). Bundled release archives retain the license texts of their third-party components (including `markdown-it`, `KaTeX`, `highlight.js`, `Zod`, and `Teenyicons`).

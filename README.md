<div align="center">

# OmO Web

**The local browser workbench for [OmO Native](https://github.com/code-yeongyu/oh-my-openagent).**
Start a session in the terminal, continue in the browser, and hand it back when you are ready.

[![npm version](https://img.shields.io/npm/v/omo-web?style=flat-square&logo=npm)](https://www.npmjs.com/package/omo-web)
[![GitHub release](https://img.shields.io/github/v/release/NekoCCN/OmO-Web?style=flat-square&logo=github)](https://github.com/NekoCCN/OmO-Web/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f81f7?style=flat-square)](LICENSE)
[![Bun >= 1.3](https://img.shields.io/badge/Bun-%E2%89%A51.3-fbf0df?style=flat-square&logo=bun&logoColor=14151a)](https://bun.sh)
[![Platforms: Linux | Windows](https://img.shields.io/badge/platforms-Linux%20%7C%20Windows-57606a?style=flat-square)](#supported-platforms)

**English** · [简体中文](README.zh-CN.md)

[Quick start](#quick-start) · [Session continuity](#session-continuity) · [Capabilities](#workbench-capabilities) · [GenUI](#interactive-genui-cards) · [Mobile](#mobile-workspace) · [Service & security](#background-service-and-remote-access) · [Platforms](#supported-platforms) · [Docs](#documentation-and-development)

</div>

![OmO Web desktop workbench in dark mode: workspace-grouped sessions on the left, the Release readiness conversation in the center with a succeeded render_genui call showing a MathML limit formula and step 2 of a stepped derivation, the composer with model, thinking, send mode, and Prompt library controls below, and the docked Run details panel on the right showing Context usage, Context composition text sizes, and Auto-compaction controls](docs/images/readme-v040-overview.webp)

<p align="center">
  <sub>Real browser capture (1440×900, dark mode) on Native <code>5.1.99</code> / engine <code>2026.12.5</code> using a local deterministic model fixture and disposable workspace. Shows grouped sessions, a <code>render_genui</code> derivation card, Context usage, Context composition sampling, and Auto-compaction controls (not a dedicated Extra-management or runtime-DAG capture).</sub>
</p>

OmO Web runs alongside your local OmO Native CLI so projects, transcripts, inline questions, subagents, DAGs, and interactive cards live in one browser window. Model providers, credentials, tool execution, and session ownership remain on your machine under OmO Native.

## At a glance

| Area | What OmO Web gives you |
| --- | --- |
| **Web / TUI continuity** | Shared Native session journals across terminal and browser, clean handoff (`Continue in Web` / `Continue in CLI`), read-only `Follow CLI`, live control via `CLI live`, and non-destructive fork or clone. |
| **Projects, history & files** | Workspace-grouped session rail, a single file-backed Session Manager with verified alias badges, paged transcripts, local directory browsing, image uploads, and resumable `send_file` workspace downloads. |
| **Runtime, context & tools** | Streaming replies, `Steer` and `Queue`, inline Native questions, expandable probe groups in the tool ledger, live Context usage, first-party Context composition sampling, todos, branch memory, and `AGENTS.md` rules. |
| **Subagents, routing & DAGs** | Side-by-side directory of ordinary Native models and ACP bindings, floating Markdown reader for subagent output, and a structured DAG editor that mixes Native and ACP routes without changing your main model. |
| **Web-only GenUI v2 cards** | 36 declarative block types for teaching (MathML LaTeX, derivations, interactive flowcharts, algorithm traces, quizzes, flashcards), data charts, workflows, and forms. Local browser state; manual sending only. |
| **Optional Extra integration** | Direct workbench controls for Prompt library, live Session modes, model-level auto-compaction thresholds, route management, and ACP backends when `extra-omo-extension` is available; first-party features work without it. |
| **Mobile, service & security** | Touch-friendly phone layout, per-user background service (`omo-web service`) on Linux and Windows, and loopback-only defaults with opt-in password, HTTPS, and reverse-proxy support. |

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

Open the printed address (default `http://127.0.0.1:4317`). The interactive launcher follows your system locale (English / 简体中文, English fallback). Without an interactive terminal it starts the server directly; for scripts and automation, use `omo-web serve`, which ignores launcher settings and reads environment variables instead.

Prefer running from a source checkout or a verified Bun-only `.tar.gz` release archive? See [Install, upgrade, and release](docs/install-release.md) and [Distribution options](docs/distribution.md).

## Session continuity

OmO Web shares the same Native session journal directory as your local CLI when both use the same OmO profile.

1. Run `omo-web`, pick a working directory, review **Access settings**, and choose **Start web** (or register a background instance with **Background service** on Linux and Windows).
2. Open the printed URL, open **Sessions** in the sidebar, pick the project directory and CLI record, and choose **Continue in Web** (quit that session in its terminal first). Choose **New session** to start fresh.
3. To return to the terminal, wait for the active turn and any pending questions to finish, then select **Manage session → Continue in CLI** and run the printed command.

| Goal | Action | Behavior |
| --- | --- | --- |
| Move a terminal session into the browser | **Continue in Web** | Takes over the shared session journal; quit the session in its terminal first so Native ownership checks succeed. |
| Watch a running terminal session | **Follow CLI** | Read-only mirror of the single verifiable CLI conversation in authorized workspaces; no takeover, no sending. |
| Send a message to a native-control TUI | **CLI live** | Connects to an explicitly enabled local TUI to view live text, send plain messages, or stop the current turn; approvals and private prompts remain in the terminal. |

Handoff waits until the session is idle with every pending question answered. CLI history previews the last saved branch, and forking or cloning from any Web, history, or live view creates an independent Web session without modifying the source. Custom `sessionDir` layouts are not supported; Web uses the default workspace-bucketed layout under the active profile.

## Workbench capabilities

### History, workspaces, and files

- **Multi-project rail & Session Manager.** The sidebar groups active sessions under their working directories. **Sessions** lists local CLI journal files once (no separate mixed Web inventory), keeps distinct files with identical titles separate, and marks journals already linked to a Web session with a verified alias badge. Browsing never removes local files.
- **Transcript paging & cleanup.** Long transcripts load recent messages first with **Load older messages** paging. **Pause** stops the active turn and clears its queue while keeping the entry and draft; **Remove from Web** removes the item from the rail and keeps the journal. On Linux (and x64 Windows with local NTFS), multi-select records in **Sessions** and choose **Delete from CLI** to move selected journals into local recovery storage (`.omo-web-trash/`).
- **Directories, media, and workspace downloads.** Use **Open directory** to inspect local paths and **Use for sessions** to authorize a directory for starting or resuming sessions. Attach up to 4 PNG, JPEG, GIF, or WebP images per message (about 2 MiB each). Replies render Markdown with TeX math, syntax-highlighted code, tables, footnotes, and task lists. In Web sessions, the assistant can also send files from the active workspace as downloadable attachments via `send_file` with HTTP resume support (`send_file` is Web-only and not loaded in regular CLI).

### Runtime, context, and tools

Replies stream live. While a turn is running, **Steer** redirects the active turn and **Queue** schedules the message right after it; if the turn has already stopped or the session is idle, sending with **Steer** or **Queue** selected starts a regular new turn. Answer Native confirmations, choices, text inputs, and structured questions inline; private prompts stay in the local CLI and never pass through the browser. OmO Web does not set a tool approval mode; tool permissions remain under OmO Native.

Workbench controls live in dedicated panels rather than a bottom command bar:

| Surface | Controls & visibility | Source |
| --- | --- | --- |
| Composer **Options** *(inline on wide desktop)* | Model, Thinking level, Send mode (`Normal` / `Steer` / `Queue`), and **Prompt library** | First-party Native + Extra (`Prompt library`) |
| **Manage session → Run settings** | Fast mode (when supported), session auto-compaction toggle, manual compact, and **Session mode** (`omo`, `standard`, `bot`) | First-party Native + Extra (`Session mode`) |
| **Run details → Overview** | **Context** usage, **Auto-compaction** threshold (`Preview`, `Save threshold`, `Reset to default`; saving does not compact immediately), and **Context composition** (latest active Native turn sampling: entry/tool counts and UTF-8 text size, **not** per-component token attribution). Below: cache hit rate, tokens and cost, queue, and session tree. | First-party Native + Extra (`Auto-compaction` threshold) |
| **Run details → Agents** | **Roles and categories** directory (ordinary Native models and ACP bindings side by side), separate **ACP agents** runner, and session subagent runs (opens in a same-document floating Markdown reader). | First-party Native + Extra / ACP |
| **Run details → DAG** | **New DAG** structured editor plus read-only wave graph and history below. | First-party Native + Extra / ACP |
| **Run details → Todo / Jobs** | Current todo, read-only todo history, branch memory, `AGENTS.md` project rules, and background jobs. | First-party Native |
| **Run details → Tools** | **ACP backends** admin, followed by registered Native commands, extensions, and MCP servers. | Extra / ACP + First-party Native |

Consecutive successful inspection tools group cleanly in the transcript; expand any group to read receipts and raw arguments. There are no bottom command controls in the composer footer and no command list in Overview. Type `/` or `$` in an empty composer and press Enter, Tab, or click to fill your draft before sending, or open **Manage session → CLI compatibility** (collapsed by default) for **Find commands** and **Command mode**.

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

<details>
<summary>See a live DAG alongside tool output</summary>

![Earlier OmO Web capture: grouped tool output beside a two-wave runtime DAG](docs/images/readme-desktop.webp)

An earlier desktop capture; the current composer and DAG editor use the controls described below.

</details>

- **Roles and categories.** **Run details → Agents** lists ordinary Native role/category routes and ACP bindings side by side in a paged directory. A persistent route selector stays reachable while you edit, ordinary Native routes let you pick from the Native model catalog or enter a manual model ID, and **New route** adds custom routes.
- **ACP agents & floating reader.** A separate **ACP agents** section runs external backends or ACP-bound roles directly. Session subagent runs appear below and open their Markdown output in a same-document floating reader next to the conversation rather than a separate browser window.
- **Structured mixed DAGs.** **Run details → DAG → New DAG** opens a structured editor to assign each node's route, model, task, and dependencies. A single DAG can mix ordinary Native routes and ACP routes (routes that do not accept a model override display `Inherited from route`), and dispatching leaves your main session model and chat draft untouched. Existing runs appear in the read-only wave graph and history below.
- **ACP backend management vs. dispatch.** Under **Run details → Tools → ACP backends**, you can enable or disable backends, search model catalogues, run free preflight checks, run confirmed paid model verification, and set external default models. Managing backends is separate from running ACP tasks: actual dispatch requires a compatible ACP runtime and an existing `OMO_EXTERNAL_SUBAGENTS_MANIFEST` prepared in the terminal.
- **While a turn is busy.** You can still inspect Context usage, read or refresh Context composition, view the saved auto-compaction threshold, search and inspect Roles and categories (including probes), browse ACP agents, and draft a New DAG form. Saving changes or starting new runs waits until the session is idle.

### Optional Extra OmO Extension

Extra is one peer integration in OmO Web, not a prerequisite. Every first-party capability (multi-project sessions, CLI handoff/live/follow, Context composition sampling, Todo/memory/`AGENTS.md`, read-only subagent/DAG views, and Web-only GenUI) works without installing Extra.

- **What Extra adds.** Direct workbench panels for **Prompt library** (`/prompts`), live **Session mode** (`omo`, `standard`, `bot`), model-level **Auto-compaction** thresholds (`/auto-compact`), **Roles and categories** route editing and ACP bindings (`/subagent-model`), **ACP backends** admin (`/acp-model`), and mixed ACP/DAG dispatch.
- **Version scope & startup behavior.** Interfaces target [`NekoCCN/extra-omo-extension` commit `ffc0bcc`](https://github.com/NekoCCN/extra-omo-extension/tree/ffc0bcceaae9945079583c72633a84a319129057). On startup (foreground or background service), Web reuses an existing verified checkout in its Native profile directory or attempts to install that pinned commit automatically. If offline, blocked by offline environment variables (`OMO_OFFLINE`, `SENPI_OFFLINE`, `PI_OFFLINE`), or installation fails, Web starts normally without Extra controls. Automatic setup never installs or signs in to ACP backends and never creates an ACP manifest.
- **Terminal-only scope.** Restricted standalone launch modes (`liner`, `chat`, `pure`, `purechat`; Web only prints `omo-session --session-mode <mode>`), **Herdr** (Web displays existing snapshots read-only when present), CLI scripts/headless output, accounts/secrets/provider config, and ACP backend login or runtime staging stay in the terminal. See the [Extra OmO Extension and ACP guide](docs/extra-omo-extension.md).

## Interactive GenUI cards

![OmO Web desktop transcript in light mode showing the interactive GenUI flowchart titled Can we release?: an SVG diagram with Open change, Checks pass?, Fix failures (checked) with a dashed Rerun loop, and Ready to merge, followed by interactive node cards and the selected Fix failures detail box with the Rerun action button](docs/images/readme-v040-genui-flow.webp)

<p align="center">
  <sub>Light desktop transcript (1440×900) showing the interactive <strong>"Can we release?"</strong> GenUI flowchart with <strong>3 · Fix failures</strong> selected after taking the Fail branch and the <code>Rerun → 2. Checks pass?</code> control visible. This is a <strong>GenUI flowchart card</strong>, not a runtime DAG.</sub>
</p>

GenUI v2 (`render_genui`) lets the assistant render structured interactive cards inline with **36 block types**, **5 chart modes** (`bar`, `line`, `area`, `stacked-bar`, `scatter`), **11 form field types**, and **10 checked example payloads**:

| Domain | Included blocks |
| --- | --- |
| **Teaching & technical** | Offline KaTeX MathML `math`, stepped `derivation`, interactive connected `flowchart` (SVG edges, loop indicators, branch controls), `algorithm-trace`, single-question `quiz`, and `flashcard`. |
| **Data & decisions** | `metrics`, `chart`, `donut`, `heatmap`, `score-matrix`, `histogram`, `range`, `gauge`, `progress`, searchable/sortable/filterable `table`, `comparison`, `callout`, `facts`, `ranked-list`, `quote`, `code`, `diff`, and live `preview`. |
| **Workflows, layouts & forms** | `stepper`, `checklist`, `kanban`, `schedule`, `timeline`, responsive `columns`, `tabs`, `section`, `group`, draft-filling forms (`submitLabel`), `previewOnly: true` local-preview forms, and `choices`. |

**GenUI boundaries:**

- **Web-only tool.** `render_genui` is injected only into OmO Web's private Native subprocess. Its results include a plain-text fallback for readers that cannot render cards; regular CLI sessions do not load the tool. Web encourages cards when helpful while respecting plain-text requests.
- **Declarative and local-only.** Cards run no scripts, execute no code or math evaluators, and make no external fetches. Interactive state (tabs, steps, selected flowchart nodes, trace frames, checklists, form inputs) persists locally in your browser across reloads.
- **Manual sending only.** Teaching blocks, checklists, `previewOnly` forms, and v2 choices never touch the composer draft. Only explicit draft-form submissions and legacy v1 choices append text to your draft. Nothing ever sends automatically.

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

Linux uses `systemd --user`; Windows uses a current-user Task Scheduler interactive logon task (not a Windows SCM `SYSTEM` service). The **Restart OmO** button inside the Web UI restarts only the OmO Native engine subprocess. Use `omo-web service restart` (or `stop`, upgrade, then `start` on Windows) to reload OmO Web itself or updated access settings. See [Background service management](docs/service.md).

### Access settings and security boundaries

By default, OmO Web listens on `127.0.0.1:4317` with no password. In the launcher's **Access settings** (or via environment variables for `omo-web serve`), you can bind to loopback, a specific IPv4 interface, or `0.0.0.0`, toggle password protection (`omo-web password-file`; use at least 20 characters for remote access) and HTTPS independently, generate a 90-day self-signed certificate (requires OpenSSL 1.1.1+ on `PATH`), or set `OMO_WEB_PROXY_ORIGIN` for a local reverse proxy or tunnel. Non-loopback plain HTTP triggers a startup warning.

Keep three boundaries in mind:

- **Single-operator workbench.** Password auth and HTTPS keep unauthorized browsers out; they are not a multi-user permission system.
- **Secrets stay local.** The browser never sees API keys, control sockets, or private CLI prompts. Model and provider traffic stays configured in OmO Native.
- **Remote access is opt-in.** The listener remains loopback-only unless you explicitly change it. Setup guides live in [Password and remote access](docs/usage.md#密码与远程访问), [Reverse proxy checklist](docs/usage.md#内网穿透与反向代理), and [Environment variables](docs/usage.md#环境变量).

## Supported platforms

| Platform | Status | Verified scope & known limits |
| --- | --- | --- |
| **Linux** | Verified | Tested with Bun `1.4.5` and OmO Native `5.1.83` (Senpi `2026.11.23`), plus isolated Native `5.1.99` (engine `2026.12.5`) for GenUI, Extra management, and context sampling. Interactive launcher, CLI handoff/live/follow, `systemd --user` service, and bulk CLI deletion are verified. |
| **Windows** | Partial (CI verified) | CI covers npm install and service launch, local and remote Web access, HTTPS/proxy origins, private ACL password files, and Task Scheduler user service. TUI socket-based **CLI live** and **Follow CLI** do not apply on Windows; interactive launcher menus and native CLI handoff are unverified; bulk CLI deletion requires x64 + local NTFS. |
| **macOS** | Unverified | Standard Web startup path is preserved, but macOS is not in the current test matrix and has not been verified on hardware. |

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

### Documentation map

| Document | Covers |
| --- | --- |
| [Usage reference](docs/usage.md) | Workspaces, environment variables, password/HTTPS/proxy setup, CLI interoperability, commands, troubleshooting |
| [GenUI guide](docs/genui.md) & [examples](docs/genui-examples.json) | All 36 v2 block types, 11 form fields, teaching blocks, validation rules, and checked payloads |
| [Extra OmO Extension & ACP](docs/extra-omo-extension.md) | First-party vs. Extra vs. terminal-only boundaries, startup auto-install, context sampling, ACP setup |
| [Background service](docs/service.md) | `omo-web service` commands, config snapshot rules, Linux/Windows behavior, upgrades |
| [Install, upgrade & release](docs/install-release.md) | Source, GitHub Releases archive, npm launcher, and maintainer release steps |
| [Distribution options](docs/distribution.md) | npm, GitHub Releases, and packaging trade-offs |
| [Web API](docs/web-api.md) & [Transcript paging](docs/transcript-paging.md) | Internal HTTP/SSE endpoints, auth tokens, and bounded transcript paging |
| [CLI parity matrix](docs/parity/local-cli-web-matrix.md) & [Interface conventions](DESIGN.md) | Local CLI-to-Web capability audit and UI design specifications |
| [Release notes](https://github.com/NekoCCN/OmO-Web/releases/latest) | Version history and downloadable release assets |

## Credits and license

OmO Web is built for [OmO Native](https://github.com/code-yeongyu/oh-my-openagent) (using [Senpi](https://github.com/code-yeongyu/senpi) RPC), with session and extension layering inspired by [PI WEB](https://github.com/jmfederico/pi-web) and optional integration with [Extra OmO Extension](https://github.com/NekoCCN/extra-omo-extension).

Licensed under the [MIT License](LICENSE). Bundled release archives retain the license texts of their third-party components (including `markdown-it`, `KaTeX`, `highlight.js`, `Zod`, and `Teenyicons`).

# OmO Web

English · [简体中文](README.zh-CN.md)

**The browser workbench for [OmO Native](https://github.com/code-yeongyu/oh-my-openagent). Start a session in the terminal, keep working in the browser.**

Sessions from your projects in one window: resume a CLI conversation, answer questions inline, and watch running work while you keep coding. Your local OmO still manages model providers, credentials, and tool execution.

![OmO Web on a desktop browser in dark mode: the session rail on the left with the Fix cache keys session selected, the conversation with lookup, edit, and test-run cards in the center, and a docked Run details panel on the right showing a three-node dependency graph across two waves](docs/images/readme-desktop.webp)

*Above: the actual workbench, dark mode, with a synthetic demo session (`Fix cache keys`). No commands or model calls shown were run against a real workspace.*

[Quick start](#quick-start) · [The workflow](#the-workflow) · [Why open it](#why-open-it) · [On your phone](#on-your-phone) · [Everyday use](#everyday-use) · [Shortcuts](#shortcuts) · [Access and safety](#access-and-safety) · [Develop](#develop)

## Quick start

You need **[Bun 1.3+](https://bun.sh/docs/installation)** and **[OmO Native](https://github.com/code-yeongyu/oh-my-openagent)** with a model configured. The npm launcher additionally needs **Node.js 18+**.

```sh
npm install -g omo-web
cd /path/to/your/project
omo-web
```

Then open the printed address (default `http://127.0.0.1:4317`). The launcher follows the system language (English / 简体中文, English fallback); without an interactive terminal it starts the service directly, and `omo-web serve` is the non-interactive entry for scripts, configured with environment variables.

Prefer source or a runtime archive? See [Install, upgrade, and release](docs/install-release.md) and [Distribution options](docs/distribution.md).

## The workflow

1. Run `omo-web`, pick a working directory, check **Access settings**, and select **Start web**. On Linux and Windows, **Background service** manages a separate instance that can run after you close the launcher.
2. Open the printed address and open **Sessions** in the sidebar: pick the session's working directory, then its CLI record, then **Continue in Web**. If that session is still open in its terminal, quit it there first. For a fresh start, choose **New session** instead.
3. To hand back to the terminal, finish the turn and any pending questions, then choose **Manage session** → **Continue in CLI** and run the printed command.

Handoff waits until the session is idle with every pending question answered. CLI history shows the last saved branch; the live view follows recent text. Forking or cloning from any view leaves the source session alone.

Three ways to meet a terminal session — pick the one you mean:

| I want to | Use | What happens |
| --- | --- | --- |
| Continue terminal work in the browser | Continue in Web | Takes over the session log; quit the session in its terminal first |
| Just watch a terminal session | Follow CLI | Read-only mirror of the verifiable conversation, no takeover |
| Nudge a terminal running native control | CLI live | Send a plain message or stop the turn; approvals and private prompts stay in the terminal |

## Why open it

- **Every project in one rail.** Sessions group under their working directories, so a cache fix in one project and release notes in another stay one click apart. The sidebar stays dedicated to session navigation.
- **Questions and GenUI inline.** Answer Native confirmations, choices, and structured questions without leaving the conversation, and use **Web-only GenUI v2 interactive cards** ([GenUI guide](docs/genui.md)) — 36 block types including charts, searchable tables, comparisons, MathML LaTeX, derivations, connected flowcharts, algorithm traces, quizzes, flashcards, and draft-filling or preview-only forms. OmO Web does not set a tool approval mode.
- **Direct run controls and visibility.** Follow the tool ledger, inspect live Native context usage and composition, adjust auto-compaction thresholds, manage subagent routes and ACP bindings, or launch mixed Native/ACP DAGs without writing slash commands into your chat draft. A subagent's output opens in a same-document floating reader beside the conversation — not a separate browser window.
- **Full sessions on a phone.** Follow the conversation, answer questions, browse routes or context while a turn is running, and switch sessions from a mobile browser.

## On your phone

The same session, both views — light chat and the dark session drawer over a dimmed conversation:

| Chat | Sessions |
| --- | --- |
| ![OmO Web on a phone in light mode: the Fix cache keys conversation with compact lookup, edit, and test-result cards fitting above a narrow composer with an Options control](docs/images/readme-mobile-chat.webp) | ![OmO Web on a phone in dark mode: the session drawer open over a dimmed chat, listing the selected Fix cache keys session with a checkmark alongside other sessions grouped under two workspace directories](docs/images/readme-mobile-sessions.webp) |

Sidebars tuck behind the top buttons so the conversation keeps the space; **Run details** opens as an overlay drawer. On phones and narrow layouts, **Model**, **Thinking level**, **Send mode**, and **Prompt library** (when Extra is available) live inside composer **Options** — on wide desktop screens they sit inline alongside the model controls. There are no bottom command controls in the composer footer and no command list in Overview. Appearance (light / dark / system), five palettes, and language live in the header's **Appearance and language** popover.

## Everyday use

### Projects and sessions

Use **Open directory** to browse names, or **Use for sessions** to find, resume, and start sessions there.

The Session Manager lists local CLI journal files once (marking already linked Web sessions by verified alias without removing files); the rail remembers opened sessions in this browser, including unavailable sessions you can retry or remove. **Pause** stops the turn and clears its queue. **Remove from Web** takes the session out of the rail and keeps its journal. To remove CLI history on Linux, open the session picker, select one or more records, and choose **Delete from CLI**. Selected journals move to local recovery storage.

Use **Load older messages** to page back. Fork from a user message or copy the current context to try another direction.

### Replies and questions

Replies stream in. While a turn is actively running, **Steer** redirects the current turn and **Queue** sends after it; if the turn has already stopped or the session is idle, sending with **Steer** or **Queue** selected starts a regular new turn. Watch or clear the queue in **Run details**, or press **Stop** to end the turn. Attach up to 4 PNG, JPEG, GIF, or WebP images per message (about 2 MiB each) when the agent needs to see a UI or an error. Replies render Markdown with TeX math, highlighted code, tables, and clickable links, and workspace files arrive as downloadable attachments with resume support.

- **Composer Options & Manage session**: **Model**, **Thinking level**, and **Send mode** live in composer **Options** (inline alongside model controls on wide screens) and switch only the current session, together with **Prompt library** when Extra is available. **Fast mode** (when supported by the model), the session-level auto-compaction toggle, manual compaction, and Extra **Session mode** live under **Manage session → Run settings**.
- **Web-only GenUI cards** ([GenUI guide](docs/genui.md)): GenUI v2 provides 36 block types, 5 chart modes (`bar`, `line`, `area`, `stacked-bar`, `scatter`), 11 form field types, and 10 checked examples — including MathML LaTeX, stepped derivations, interactive connected flowcharts, algorithm traces, quizzes, and flashcards. Web includes proactive prompt guidance to use cards when helpful (not a guarantee; plain-text requests are respected). All interactions stay local in the browser and restore on reload; only explicit draft forms and v1 choices append to your draft without ever sending automatically, and regular CLI sessions do not load `render_genui`.
- **Private input** stays in the local CLI and is never sent through the browser.

### Follow execution

Everything in the workbench maps to direct panels rather than a bottom command bar:

| Surface | What lives there | Source |
| --- | --- | --- |
| Composer **Options** (inline on wide screens) | Model, Thinking level, Send mode, and **Prompt library** | Native + Extra (`Prompt library`) |
| **Manage session → Run settings** | Fast mode, session auto-compaction toggle, manual compact, and **Session mode** (`omo`, `standard`, `bot`) | Native + Extra (`Session mode`) |
| **Run details → Overview** | At the top: **Context** usage, **Auto-compaction** threshold (`Preview`, `Save threshold`, `Reset to default` — saving does not compact immediately), and **Context composition** (latest active Native turn sampling: entry/tool counts and UTF-8 text volume, **not** per-component token attribution). Below: cache hit rate, tokens and cost, queue, and session tree. No Overview command list. | Native + Extra (threshold) |
| **Run details → Agents** | **Roles and categories** (paged directory of ordinary Native models and ACP bindings side by side with a persistent route selector while editing, Native model catalog plus manual model ID, and **New route**), separate **ACP agents** section below to run external or bound agents, and session subagent runs (output opens in the floating Markdown reader). | Native + Extra / ACP |
| **Run details → DAG** | **New DAG** opens the normal structured editor to pick each node's route and model, wire dependencies, mix ordinary Native and ACP routes (routes without model override show `Inherited from route`), and dispatch without changing your main model or chat draft. Below: read-only wave graph and history. | Native + Extra / ACP |
| **Run details → Todo / Jobs** | Current todo, read-only todo history, branch memory, project rules (`AGENTS.md`), and background jobs. | First-party Native |
| **Run details → Tools** (Capabilities) | **ACP backends** admin (enable/disable backends, browse model catalogues, free preflight, confirmed paid model verification, external default models), followed by Native commands, extensions, and MCP servers. | Extra / ACP + Native |

- **While a session is busy:** You can still view context usage, read/refresh **Context composition**, see the saved auto-compaction threshold, search/inspect **Roles and categories** (including probes), browse **ACP agents**, and prepare a **New DAG** form — saving changes or starting runs waits until the current turn finishes. **Prompt library**, **Session mode**, and **ACP backends** admin also wait for an idle session.
- **First-party vs. Extra & automatic availability:** First-party Web/Native capabilities — including **Context composition** sampling on supported Native launches and Web-only GenUI — work without installing Extra. On startup (foreground or background service), Web reuses an existing verified `NekoCCN/extra-omo-extension` checkout in its Native profile directory or attempts to install the pinned commit automatically; if offline, disabled by offline env vars, or installation fails, Web still starts normally without Extra controls. Automatic Extra setup does **not** install or sign in ACP backends or create an ACP manifest (`OMO_EXTERNAL_SUBAGENTS_MANIFEST`).
- **Terminal-only (not taken over by Web):** Separate restricted Native launch modes (`liner`, `chat`, `pure`, `purechat` — Web only shows the `omo-session --session-mode <mode>` command), **Herdr** (Web only reads existing snapshots when present), CLI scripts/headless output, accounts/secrets/providers, and ACP backend login or runtime staging. See the full [Extra OmO Extension and ACP guide](docs/extra-omo-extension.md).
- **Tool ledger & appearance:** Expand probe groups in the conversation to read receipts and raw parameters on demand; switch among five palettes (each with light and dark variants) in **Appearance and language**.

## Shortcuts

There are no bottom command controls in the composer footer and no command list in Overview. Type `/` or `$` in an empty composer, pick with the arrow keys, and press Enter, Tab, or click to fill the draft before sending. For explicit command search or command-mode fallback, open **Manage session → CLI compatibility** (collapsed by default) to use **Find commands** or **Command mode**.

| I want to | Command |
| --- | --- |
| Start, resume, or tidy sessions | `/new`, `/resume`, `/rename` |
| Inspect a session or branch it | `/session`, `/tree` |
| Try another line from here | `/fork`, `/clone` |
| Switch models or free context | `/model`, `/thinking`, `/compact` |
| Open this session's settings | `/settings` (also `/setting`) |
| See todos, subagents, dependencies | `/todo`, `/tasks`, `/dag` |
| Find commands and keys | `/help`, `/hotkeys` |

## Access and safety

The default listener is loopback-only with no password. In **Access settings** you can set a password, toggle password protection and HTTPS independently, generate a self-signed certificate (needs OpenSSL 1.1.1+ on `PATH`), and bind to loopback, one IPv4 interface, or `0.0.0.0`. The browser sign-in asks only for the password; use at least 20 characters for remote access. Remote listeners can also run plain HTTP — the launcher warns you at startup.

Three boundaries to keep in mind:

- **Single operator.** Password and HTTPS keep strangers out; they are not a multi-user permission system.
- **Secrets stay local.** The browser never sees API keys or the control socket; private prompts are answered in the local CLI. Model and provider traffic is configured in native OmO, not in the browser.
- **Remote access is opt-in.** The listener stays on loopback unless you change it. Setup lives in [Password and remote access](docs/usage.md#密码与远程访问) and the [proxy checklist](docs/usage.md#内网穿透与反向代理); the full variable table is in [Usage details](docs/usage.md#环境变量).

## Platform limits

- Linux: verified with Bun 1.4.5 and OmO Native 5.1.83; the launcher was also tested in a real terminal.
- Windows: CI covers local and remote Web access, private password files, and launching the service from the installed npm command. Interactive launcher menus and native CLI handoff were not verified on Windows.
- macOS is not in the current test matrix.

## Develop

```sh
bun run check     # TypeScript
bun test          # regression tests
bun run build     # browser assets
bun run serve     # start without rebuilding
```

`bun run release:pack` builds the Bun-only archive and SHA-256 file; `bun run npm:pack` builds an installable `.tgz` under `dist/npm/`. Keep your data directory and OmO profile when upgrading.

[Usage details](docs/usage.md) · [Extra OmO Extension](docs/extra-omo-extension.md) · [GenUI](docs/genui.md) · [Install, upgrade, and release](docs/install-release.md) · [Distribution options](docs/distribution.md) · [Release notes](https://github.com/NekoCCN/OmO-Web/releases/latest) · [Web API](docs/web-api.md) · [CLI parity matrix](docs/parity/local-cli-web-matrix.md) · [Interface conventions](DESIGN.md)

## License

OmO Web is [MIT](LICENSE). Bundled archives keep the license texts of their third-party components.

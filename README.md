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

1. Run `omo-web`, pick a working directory, check **Access settings**, and start the service.
2. Open the printed address and choose **Open session**: pick the session's working directory, then its CLI record, then **Continue in Web**. If that session is still open in its terminal, quit it there first. For a fresh start, choose **New session** instead.
3. To hand back to the terminal, finish the turn and any pending questions, then choose Session management → **Go to CLI** and run the printed command.

Handoff waits until the session is idle with every pending question answered. CLI history shows the last saved branch; the live view follows recent text. Forking or cloning from any view leaves the source session alone.

Three ways to meet a terminal session — pick the one you mean:

| I want to | Use | What happens |
| --- | --- | --- |
| Continue terminal work in the browser | Continue in Web | Takes over the session log; quit the session in its terminal first |
| Just watch a terminal session | Follow CLI | Read-only mirror of the verifiable conversation, no takeover |
| Nudge a terminal running native control | CLI live | Send a plain message or stop the turn; approvals and private prompts stay in the terminal |

## Why open it

- **Every project in one rail.** Sessions group under their working directories, so a cache fix in one project and release notes in another stay one click apart.
- **Questions inline.** Answer Native confirmations, choices, and structured questions without leaving the conversation. OmO Web does not set a tool approval mode.
- **See the run.** The tool ledger expands each probe group in order, the status line tracks the current todo, and the Run details panel shows this session's todos, subagents, and a read-only dependency graph rendered by wave. A subagent's output opens in a same-document floating reader beside the conversation — not a separate browser window.
- **Full sessions on a phone.** Follow the conversation, answer questions, and switch sessions from a mobile browser.

## On your phone

The same session, both views — light chat and the dark session drawer over a dimmed conversation:

| Chat | Sessions |
| --- | --- |
| ![OmO Web on a phone in light mode: the Fix cache keys conversation with compact lookup, edit, and test-result cards fitting above a narrow composer with an Options control](docs/images/readme-mobile-chat.webp) | ![OmO Web on a phone in dark mode: the session drawer open over a dimmed chat, listing the selected Fix cache keys session with a checkmark alongside other sessions grouped under two workspace directories](docs/images/readme-mobile-sessions.webp) |

Sidebars tuck behind the top buttons so the conversation keeps the space; the Run details panel opens as an overlay drawer. Appearance (light / dark / system) and language (English / 简体中文) live in the header's preferences popover.

## Everyday use

### Projects and sessions

Use the directory browser to look outside your workspaces. OmO Web asks before listing a directory outside your allowed locations. Allowing browsing does not add a session workspace.

The rail lists only the sessions you opened in this browser tab, grouped under folder headings per working directory. The × beside a session cancels its queued inputs, stops any running turn, and closes only that session — history is never deleted and drafts stay on the page. Sessions can be searched, renamed, marked done, archived, and restored. **Load older messages** fetches earlier pages on demand and long text arrives in chunks only when you expand it. To try another direction, fork from a selected user message or clone with the current context kept. Favorites belong in the launch configuration so they survive restarts.

### Replies and questions

Replies stream in. To change direction mid-run, steer the current turn; to queue the next thing, send after this turn. Watch or clear the queue in the Run details panel, or press Stop to end the turn. Attach up to 4 PNG, JPEG, GIF, or WebP images per message (about 2 MiB each) when the agent needs to see a UI or an error. Replies render Markdown with TeX math, highlighted code, tables, and clickable links, and workspace files arrive as downloadable attachments with resume support. Model, thinking level, and fast mode sit next to the input and switch only the current session; on long tasks, watch context usage and compact manually or turn on auto-compaction.

Private input stays in the local CLI and is never sent through the browser.

### Follow execution

- **Jump to**: go straight to the latest input, reply, tool call, or pending question.
- **Tool ledger**: expand a probe group to read receipts in order, with details and raw parameters on demand.
- **Todos and subagents**: the status line shows the current todo; the Run details panel covers this session's todos, subagents, and the read-only dependency graph, and each subagent run opens in the floating reader.
- **Session sidebar**: context, cache hit rates, tokens and cost, session tree, project rules, and memory counts. The Capabilities tab lists commands, extensions, and MCP servers.

## Shortcuts

Type `/` or `$` in the input, pick with the arrow keys, and press Enter, Tab, or click to fill the draft before sending.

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

[Usage details](docs/usage.md) · [Install, upgrade, and release](docs/install-release.md) · [Distribution options](docs/distribution.md) · [Release notes](https://github.com/NekoCCN/OmO-Web/releases/latest) · [Web API](docs/web-api.md) · [CLI parity matrix](docs/parity/local-cli-web-matrix.md) · [Interface conventions](DESIGN.md)

## License

OmO Web is [MIT](LICENSE). Bundled archives keep the license texts of their third-party components.

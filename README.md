<h1 align="center">OmO Web</h1>

<p align="center"><strong>A self-hosted workspace for OmO Native</strong><br>Resume terminal sessions, coordinate agents, and review running applications from a browser.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/omo-web"><img alt="npm version" src="https://img.shields.io/npm/v/omo-web?style=flat-square&amp;logo=npm&amp;color=cb3837"></a>
  <a href="https://github.com/NekoCCN/OmO-Web/releases/latest"><img alt="Latest GitHub release" src="https://img.shields.io/github/v/release/NekoCCN/OmO-Web?style=flat-square&amp;logo=github&amp;color=3468b5"></a>
  <a href="#installation"><img alt="Bun 1.3 or later" src="https://img.shields.io/badge/Bun-1.3%2B-f2ceab?style=flat-square&amp;logo=bun"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-137c70?style=flat-square"></a>
</p>

<p align="center"><a href="#installation"><strong>Quick start</strong></a> · <a href="#features">Features</a> · <a href="#contents">Contents</a> · <a href="#development">Development</a> · <a href="README.zh-CN.md">简体中文</a></p>

<table align="center" width="100%">
<tr>
<td width="33%" align="center"><a href="#working-across-sessions"><strong>Sessions</strong></a><br>One history across CLI and Web</td>
<td width="34%" align="center"><a href="#parallel-execution"><strong>Agent graphs</strong></a><br>Native and ACP tasks in one DAG</td>
<td width="33%" align="center"><a href="#development-server-previews"><strong>Live previews</strong></a><br>Local apps on a second device</td>
</tr>
</table>

![A patch for a search race, its regression tests, and the graph of work in progress](docs/images/tour-en-desktop.webp)

## Features

An OmO Web session brings the proposed change, the work behind it, and the running application into one view. A reviewer can trace a patch back to an individual agent, inspect the tests it ran, and open the development build from a second device.

**Sessions and history**

- [Workspace index](#working-across-sessions). Search by title or path, preview native logs, and manage selections across repositories.
- [Session tree](#working-across-sessions). Recover a previous prompt for revision or clone the context to compare two implementations independently.
- [CLI handoff](#workspace-selection-and-terminal-access). Move between the terminal and browser without copying history. Linux also supports read-only following and live control.
- [In-flight requests](#messages-and-commands). Answer permission prompts, correct a running task, or queue a follow-up for the next turn.

**Agents and execution**

- [Subagent controls](#parallel-execution). Inspect the output and effective model of each worker, send it a message, or cancel its task independently.
- [DAG editor](#dispatch-and-monitoring). Combine native and ACP workers in one dependency graph and review the execution order of parallel branches.
- [Background jobs](#dispatch-and-monitoring). Track servers, test processes, and event monitors alongside current and historical task lists.
- [Tool history](#messages-and-commands). Review grouped searches and file reads, then inspect the arguments and result of an individual call.

**Models and context**

- [ACP routing](#acp-and-context-management). Bind a role or category to a backend and model, with per-task overrides that leave the saved route intact.
- [Prompt library](#model-selection-and-project-instructions). Apply project instructions on every turn or at session start and after compaction.
- [Session modes](#acp-and-context-management). Switch between `omo`, `standard`, `bot`, `senpi` and `chat` beside the message input.
- [Context budgets](#acp-and-context-management). Set model-specific compaction thresholds and compare token usage, cache hit rates, and estimated cost.

**Results and remote access**

- [File exchange](#files-and-interactive-results). Upload test inputs, preview local images inline, and retrieve reports or build artifacts with `send_file`.
- [Development previews](#development-server-previews). Use `send_link` to reach local, LAN and public web applications through one authenticated origin, with deep links, WebSockets, SSE, and Vite hot updates.
- [GenUI](#genui). Combine 63 block types into interactive reports, forms, sequence diagrams, and stepwise algorithm traces.
- [Mobile review](#mobile-layout-and-appearance). Inspect patches and running tasks on a phone. Choose from five palettes, light and dark modes, and English or Simplified Chinese.
- [Self-hosting](#deployment). Serve HTTPS directly or behind a reverse proxy, with persistent user services on Linux and Windows.

## Contents

| Area | Sections |
| --- | --- |
| Getting started | [Installation](#installation) · [Release archives](#release-archives) · [Source checkout](#development) |
| Workspace | [Session history](#working-across-sessions) · [Terminal access](#workspace-selection-and-terminal-access) · [Commands](#messages-and-commands) |
| Execution | [Parallel agents](#parallel-execution) · [Graph editor and jobs](#dispatch-and-monitoring) · [Project instructions](#model-selection-and-project-instructions) · [ACP and context](#acp-and-context-management) |
| Review | [Application previews](#development-server-previews) · [Origin grants](#origin-grants-and-expiration) · [Files](#files-and-interactive-results) · [GenUI](#genui) · [Mobile](#mobile-layout-and-appearance) |
| Operations | [Deployment](#deployment) · [TLS](#direct-https) · [Reverse proxy](#reverse-proxy) · [Service lifecycle](#service-lifecycle) · [Environment](#configuration-reference) |
| Contributors | [Development](#development) · [Source map](#source-map) · [HTTP and SSE](#http-and-events) · [Checks and packaging](#checks-and-packaging) · [Troubleshooting](#troubleshooting) |

## Installation

Install Bun 1.3 or later and configure a model in the OmO Native CLI (`omo`). The npm launcher requires Node.js 18 or later.

Linux compatibility target: Native `5.1.164` / Senpi `2026.12.19-12`. Fresh installs include a [matching Extra adapter](docs/extra-omo-extension.md). For external ACP dispatch and per-session memory controls, update existing Extra checkouts and rebuild the overlay after upgrading Native.

```sh
npm install -g omo-web
omo-web
```

Run `omo-web` from a project directory. The launcher configures the workspace and access policy. The default listener is [127.0.0.1:4317](http://127.0.0.1:4317). For unattended startup with environment variables, use `omo-web serve`.

Open a project and select an existing session or start a new one. A useful first request is to identify the project's test commands without modifying files. The inspector records the model and tool calls used to produce the answer. Model credentials remain in the native profile, separate from the password for browser access.

### Release archives

The [release page](https://github.com/NekoCCN/OmO-Web/releases) provides a compressed distribution and a matching checksum. The archive includes the browser assets and server bundle. The following Linux example uses version 0.1.45 and assumes an existing project directory at `$HOME/projects`.

```sh
VERSION=0.1.45
ARCHIVE="omo-web-$VERSION.tar.gz"
sha256sum -c "$ARCHIVE.sha256" &&
tar xzf "$ARCHIVE" &&
OMO_WEB_WORKSPACES="$HOME/projects" bun --no-env-file "omo-web-$VERSION/dist/server.js"
```

For the interactive launcher without registry access, verify the `.tgz` asset and install it locally with `npm install -g ./omo-web-0.1.45.tgz`.

## Working across sessions

A workspace identifies a directory on the host. An OmO profile supplies model configuration and session history. Multiple workspaces can share one profile, and a single repository can have separate conversations for implementation, review, and testing.

The session overview groups native logs by directory. Removing a session from the Web sidebar leaves its log intact. Removing the CLI record moves a verified idle log to `.omo-web-trash/` alongside the original logs.

![Session history with cross-directory selection and a read-only preview](docs/images/tour-en-sessions.webp)

| Task | Operation |
| --- | --- |
| Revisit a decision | Inspect the session tree with `/tree` |
| Revise an earlier request | Use `/fork` to recover the text as a draft |
| Compare alternative implementations | Use `/clone` to continue independently from the same context |
| Resume in a terminal | Move the session to the CLI and run the command supplied by the host |

During a run, a correction can reach the active turn or wait in the input queue. Each browser keeps its own unsent drafts. Permission requests and questions remain visible separately from the tool summaries.

### Workspace selection and terminal access

Search the sidebar by title or path. The host directory browser accepts absolute paths, creates folders, and handles batches of up to 16 files. Persistent roots use `:` as the separator on Linux and `;` on Windows.

The directory browser lists files on the host, including folders outside the browser device. Adding a workspace affects future sessions. Existing sessions retain their working directories. Set `OMO_WEB_WORKSPACES` to retain a list of projects across restarts.

![Host directory browser with folder creation and batch uploads](docs/images/tour-en-workspace.webp)

On Linux, Follow provides a read-only view of a local CLI session. Live control allows messages and cancellation while the terminal retains ownership, provided the CLI has native control enabled. A full handoff requires the previous owner to release the session first.

### Messages and commands

Long sessions load recent messages first. Scrolling back retrieves earlier pages. Consecutive searches and file reads appear as a group with the arguments and output of each call available for inspection. Responses support syntax highlighting, Markdown tables, task lists, footnotes, and TeX. Pausing a session stops the current turn and clears queued input while retaining the draft.

Use `/` to search commands and `$` to search skills. A selection fills the composer. Prefix a slash with a space to submit it as ordinary text.

| Commands | Operation |
| --- | --- |
| `/new`, `/resume`, `/rename` | Manage session identity and history |
| `/session`, `/tree`, `/fork`, `/clone` | Inspect a session or continue from earlier work |
| `/model`, `/thinking`, `/fast` | Select a model, reasoning effort, or fast mode |
| `/settings`, `/compact` | Adjust run settings or compact context |
| `/tasks`, `/dag`, `/todo`, `/rules` | Inspect agents, graphs, plans, or project instructions |
| `/copy`, `/help`, `/hotkeys` | Copy the last answer or look up available controls |

[Contents](#contents)

## Parallel execution

In a regression run, a browser test and a type check can start independently. A reporting task that requires both results has two incoming edges. The graph records these dependencies explicitly, including the route and effective model for each node.

![Execution waves and dependencies for a selected browser test](docs/images/tour-en-agents.webp)

Each subagent has an activity log. A reviewer can inspect the test source, send a revised reproduction case to the browser agent, or cancel that task without interrupting unrelated work.

![Browser regression code in the activity log of an individual subagent](docs/images/tour-en-files.webp)

### Dispatch and monitoring

One-off dispatch accepts a role, category, or ACP backend. A model override applies to the dispatched task without changing the saved route.

![One-off dispatch and the available agent routes](docs/images/tour-en-subagents.webp)

The DAG editor supports native and ACP nodes in the same graph. While one graph runs, its definition stays fixed. Another graph can be drafted and validated before the session becomes idle.

![Dependency selection for a graph with native and ACP nodes](docs/images/tour-en-dag-editor.webp)

The background panel tracks shell processes and monitors separately from agent tasks. It records the command, start time, and state of each process. The task list retains both current and previous plans.

![A development server, a test runner, and their monitors](docs/images/tour-en-jobs.webp)

[Contents](#contents)

## Model selection and project instructions

The main session and its workers have separate model settings. A role can use a native model or bind to a particular model on an ACP backend. This allows a project to use different agents for code review and browser testing without changing the model responsible for coordination.

![Role bindings for review, browser testing, and design](docs/images/tour-en-bindings.webp)

The prompt library associates an insertion policy with each instruction. A short convention can accompany every ordinary turn. Longer project instructions can appear at session start and again on the first turn after context compaction.

![Project instructions and their insertion policies](docs/images/tour-en-prompts.webp)

Entries reside in `prompts.json` in the native profile and require explicit activation. Subagents and background deliveries skip these instructions. The library is next to the composer on desktop and under Options on smaller screens.

### ACP and context management

For an existing ACP installation, specify the native launcher and manifest in the runtime settings. The capabilities panel controls backend availability and default models. Role and category definitions set the description, model, and reasoning effort. Disabling a backend retains its bindings without rerouting work to a different provider. Restart the affected runtime after a manifest change.

The capabilities panel reports available ACP backends, extensions, skills, and MCP tools. Catalog queries and default health checks do not invoke a model. Live verification makes a model request. Binding changes require an idle session and do not alter tasks already in progress.

![Backend availability and registered extensions](docs/images/tour-en-backends.webp)

The inspector reports token use, recent and cumulative cache hit rates, tool calls, and estimated cost. Automatic compaction is enabled per session, with a threshold for each model. Changing the threshold does not compact the current context. `/compact` accepts instructions about what to retain.

![Context budget and automatic compaction threshold](docs/images/tour-en-context.webp)

With compatible Extra, choose a mode in the composer or in **Manage → Run settings** while the session is idle. `omo` adds planning guidance; `standard` keeps the tools without the planning overlay. `bot` delegates editing and commands to workers. `senpi` focuses on direct coding, while `chat` permits questions and read-only retrieval. Switching does not clear history or unload plugins.

![Session mode, compaction settings, and terminal handoff](docs/images/tour-en-modes.webp)

[Contents](#contents)

## Development server previews

A browser on a phone resolves `127.0.0.1` to the phone itself. With `send_link`, OmO Web makes the upstream connection from the workstation. A development server can therefore remain bound to loopback while a second device inspects the application through the existing HTTPS endpoint.

![A build monitor running inside the conversation](docs/images/tour-en-preview.webp)

### Origin grants and expiration

Password protection enables `send_link`. By default, the agent can share any HTTP or HTTPS site reachable from the host, including private services. To restrict previews to specific local HTTP origins, set:

```sh
export OMO_WEB_LINK_ORIGINS='http://127.0.0.1:5173,http://192.168.1.20:8080'
```

The optional list accepts IPv4 loopback and private HTTP origins. Each link covers an entire origin, including writes. Previews support forms, WebSockets, server-sent events, and Vite hot module replacement.

![Preview card with expiry and revocation controls](docs/images/tour-en-link.webp)

The standalone route `/link/<UUID>/` preserves nested paths, queries, and fragments. A signed-in user can open the same route on another device. A link expires after 30 minutes. First access and explicit renewal each start a new 30-minute interval, subject to an eight-hour maximum from creation. Revoking a link or restarting OmO Web removes access without stopping the upstream server.

For example, ask the assistant to share `http://127.0.0.1:5173/settings` with `send_link`. Copying the link from the card preserves the original entry point. Copying the browser address preserves the current route. Returning to the conversation leaves the preview active.

## Files and interactive results

Uploads retain their original filenames in separate `.omo_web/attach_file/<UUID>/` directories under the workspace. The CLI receives a path; the browser displays an attachment. The reverse operation, `send_file`, preserves a copy of the artifact at the time it was sent.

![An uploaded request trace and the resulting PDF report](docs/images/tour-en-attachments.webp)

Paths in replies become download links after the host verifies access. Local PNG, JPEG, GIF, and WebP images can appear between paragraphs. Missing files retain a visible reference in the conversation.

| Channel | Handling |
| --- | --- |
| Image input | Up to four pasted images per message, passed to the model |
| File upload | Up to 8 MiB per file. Exclude `.omo_web/attach_file/` in `.gitignore` to keep uploads out of commits |
| Inline image | Local preview up to 12 MiB. Remote images do not load automatically |
| Returned artifact | Resumable downloads and an availability check when the window regains focus |

### GenUI

GenUI supports 63 block types. A performance report can combine a time series with a table of per-route latency percentiles. The chart shows the trend, while the table preserves individual measurements for comparison.

![Build times and route latency percentiles in a single report](docs/images/tour-en-lesson.webp)

For an execution trace, a sequence diagram exposes the sender, receiver, and result of each step. Moving through the trace requires no further model calls. The same renderer accepts `render_genui` results and inline `genui` fences.

![A stepwise trace of a cache miss](docs/images/tour-en-genui.webp)

An assistant can embed a declaration directly in a response. This example displays a fraction:

````markdown
```genui
{"version":2,"title":"One quarter","summary":"One of four equal parts.","blocks":[{"type":"fraction","title":"Equal parts","numerator":1,"denominator":4,"caption":"1/4 = 25%"}]}
```
````

Only complete top-level fences in assistant text render as cards. A text segment accepts up to four cards of 16 KiB each. Invalid declarations remain visible as code. Forms support conditional sections with `visibleWhen` and local filtering with `table.filter`. They can prepare a draft or operate in preview mode without submitting a message.

## Mobile layout and appearance

On a narrow display the conversation occupies a single column. The run inspector opens from the bottom, leaving the active session in place.

![A patch and its test results on a phone](docs/images/tour-en-phone.webp)

Five color palettes support light, dark, and system appearance. Browsers connected to the same instance share the palette and interface language. The English and Simplified Chinese interfaces retain the original command names and paths.

![Palette, language, and motion settings](docs/images/tour-en-appearance.webp)

[Contents](#contents)

## Deployment

The browser can initiate commands on the host. For remote access, use password protection and HTTPS, preferably over a private network or VPN. Binding to `0.0.0.0` selects all IPv4 interfaces. It does not establish a network route or configure DNS.

Ordinary sessions last up to 12 hours. Remembered sessions can survive service restarts for up to seven days with the same password and data directory. Separate ports on one host have independent sign-ins. Preview links always expire on restart.

### Direct HTTPS

The launcher's access settings support interface selection, password management, and generation of a 90-day self-signed certificate with OpenSSL 1.1.1 or later. Specify the hostname or IP that clients will use. Verify the public certificate before trusting it on a second device. Keep the private key on the server.

For scripted startup, run `omo-web password-file "$HOME/.omo-web-password"` once to create a private password file. Substitute the actual hostname and certificate paths in this example:

```sh
OMO_WEB_HOST=0.0.0.0 \
OMO_WEB_PORT=8443 \
OMO_WEB_ORIGIN=https://omo.example.net:8443 \
OMO_WEB_PASSWORD_FILE="$HOME/.omo-web-password" \
OMO_WEB_TLS_CERT="$HOME/cert.pem" \
OMO_WEB_TLS_KEY="$HOME/key.pem" \
omo-web serve
```

### Reverse proxy

When a proxy on the same host terminates TLS, keep OmO Web on loopback and specify the public origin independently of the local port:

```sh
OMO_WEB_PROXY_ORIGIN=https://web.example.net \
OMO_WEB_PASSWORD_FILE="$HOME/.omo-web-password" \
omo-web serve
```

Forward the site root to `http://127.0.0.1:4317`. Preserve `Host`, `Authorization`, and `X-OmO-Token`. Disable buffering and allow long-lived connections for `/api/events`. The public origin contains the scheme, host, and optional port, with no path or trailing slash.

### Service lifecycle

For persistent operation, stop any foreground instance using the same data directory and register the service from the project directory:

```sh
omo-web service register
omo-web service status
```

Registration starts the process and schedules it at user login through systemd on Linux or Task Scheduler on Windows. Use `omo-web service stop` and `omo-web service start` for temporary shutdowns. `omo-web service unregister` removes the registration and retains user data.

To upgrade an npm installation, run `npm install -g omo-web@latest` followed by `omo-web service restart`. Preserve the Web data directory and the native profile when replacing a release archive. The browser restart action affects only the native engine.

### Configuration reference

The launcher stores access settings under `OMO_WEB_DATA/launcher/`. Registered services reload these settings on startup. The `omo-web serve` entry point reads the environment instead.

| Variable | Purpose or default |
| --- | --- |
| `OMO_WEB_HOST`, `OMO_WEB_PORT` | `127.0.0.1`, `4317`. Port `0` requests a free port without TLS |
| `OMO_WEB_WORKSPACES` | Project roots, initially the launch directory |
| `OMO_WEB_DATA` | One instance per directory, default `~/.omo-web` |
| `OMO_WEB_CLI_AGENT_DIR` | Native profile, normally `~/.omo/agent`. An empty value disables CLI data access |
| `OMO_WEB_BIN`, `OMO_WEB_NATIVE_SCRIPT` | Native executable (`omo`) and optional launcher script |
| `OMO_EXTERNAL_SUBAGENTS_MANIFEST` | ACP backend manifest |
| `OMO_WEB_PASSWORD_FILE` | Private password file outside the workspace |
| `OMO_WEB_ORIGIN`, `OMO_WEB_TLS_CERT`, `OMO_WEB_TLS_KEY` | Direct HTTPS origin, PEM certificate, and key |
| `OMO_WEB_PROXY_ORIGIN` | Public HTTPS origin served by the proxy |
| `OMO_WEB_ALLOW_UNAUTHENTICATED` | `1` permits remote access without a configured password. It does not override a password |
| `OMO_WEB_LINK_ORIGINS` | Optional comma-separated list of local HTTP origins. Unset: no host or port restriction. |
| `OMO_WEB_ATTACHMENT_QUOTA_BYTES` | Optional storage limit. Existing attachments remain available when the limit is reached |

[Contents](#contents)

## Development

```sh
git clone https://github.com/NekoCCN/OmO-Web.git
cd OmO-Web
bun install --frozen-lockfile
bun start
```

`bun start` builds the browser bundles before running `src/main.ts`. For server-only changes, `bun run serve` reuses an existing build. Rebuild after editing browser code under `src/web/`.

To run a checkout alongside an installed service, use a separate data directory and let the OS allocate a port. Open the address printed at startup.

```sh
OMO_WEB_DATA="$HOME/.omo-web-dev" \
OMO_WEB_WORKSPACES="$PWD" \
OMO_WEB_PORT=0 bun start
```

This separates the Web indexes and private logs. Both instances still use the same native session history unless configured with different OmO profiles.

### Source map

| Area | Entry points |
| --- | --- |
| HTTP, authentication, and event delivery | [server.ts](src/server.ts), [web-access.ts](src/web-access.ts) |
| Session lifecycle and native processes | [sessions.ts](src/sessions.ts) |
| Browser application and message rendering | [app.ts](src/web/app.ts), [transcript.ts](src/web/transcript.ts) |
| Preview grants and standalone navigation | [send-link.ts](src/send-link.ts), [link-page.ts](src/web/link-page.ts) |

### HTTP and events

The client retrieves an initial snapshot and subscribes to changes. The server identifies sessions by Web UUID, independently of their working directories.

| Request | Response |
| --- | --- |
| `GET /api/bootstrap` | Engine status, workspaces, session index, and request token |
| `GET /api/sessions/:id` | Session state and messages |
| `GET /api/sessions/:id/details` | Usage, context, and memory statistics |
| `GET /api/sessions/:id/queue` | Read-only preview of pending input |
| `GET /api/events` | SSE events named `omo`, routed by `type` and `sessionId` |

When authentication is enabled, the API and event stream require a valid login. JSON writes carry `Content-Type: application/json` and the bootstrap token in `X-OmO-Token`. Error responses include `code` and `error`.

### Checks and packaging

```sh
bun run check
bun test test/web-access.test.ts test/session-handoff.test.ts
bun test
bun run build
```

The focused tests cover authentication and session ownership. For preview changes, `bun test test/send-link-vite.test.ts` exercises the Vite integration. `bun run release:pack` builds the distribution archive; `bun run npm:pack` produces the npm tarball. Neither command publishes a release.

`bun run verify:native` runs the native CLI against a local model fixture to exercise streaming, permissions, and recovery. `bun scripts/verify-shared-store.ts` checks session ownership and handoff with an isolated profile. Distribution archives and checksums appear under `dist/`, npm artifacts under `dist/npm/`.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Engine offline | Run `omo --version` in the service environment or set an absolute `OMO_WEB_BIN` |
| Model unavailable | Check credentials in the active native profile, independently of the browser password |
| Session cannot resume | Verify the directory still exists, belongs to a workspace, and the log has no active owner |
| Data directory busy | Identify the process by its reported PID. Stop it or allocate another data directory and port |
| Responses arrive in batches | Check proxy buffering and caching on `/api/events` |
| Preview no longer opens | Check for expiration or a service restart and issue a new link |
| Browser assets missing | Run `bun run build` in a checkout or verify and unpack the complete release archive |

[Contents](#contents) · [MIT license](LICENSE)

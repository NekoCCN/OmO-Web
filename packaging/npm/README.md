# OmO Web

A local browser workbench for OmO Native. Open sessions from different project folders, handle approvals, and inspect tool output or DAGs from the browser. OmO Native keeps your model settings and credentials.

## Get started

Install Node.js 18+, [Bun](https://bun.sh/docs/installation), and [OmO Native](https://github.com/code-yeongyu/oh-my-openagent). Configure your model in `omo` first.

If the CLI is already installed, run it from a project directory:

```sh
cd /path/to/your/project
omo-web
```

Open the printed URL (normally `http://127.0.0.1:4317`). The local browser connects to OmO on the host. `omo-web --help` lists startup commands.

In an interactive terminal, `omo-web` opens a keyboard-driven launcher. Use ↑/↓ and Enter to choose working directories or open **Access settings**. There you can change or disable the password, toggle HTTPS, generate a self-signed certificate (requires OpenSSL 1.1.1+ on `PATH`), bind to an IPv4 interface, or set the HTTPS origin of a reverse proxy. Changes apply on the next start. Remote HTTP shows a warning. Passwordless remote access needs confirmation. The browser sign-in page asks only for the password.

For a local proxy or tunnel that handles HTTPS, keep the default upstream `http://127.0.0.1:4317`, preserve the original `Host`, and set the exact public origin (for example `https://web.example.com`) in **Proxy origin** or `OMO_WEB_PROXY_ORIGIN`.

**Start web** runs Web in the foreground. Open the browser or stop that instance from the same screen; quitting the launcher stops it too. For scripts or logging, `omo-web serve` uses environment variables only.

On Linux and Windows, open **Background service** to check status, register and start, start, restart, stop, or unregister. Registration uses the launch directory and environment (not temporary TUI directory edits), plus your saved access settings. Stop an existing listener on the same address and port before registering. Quitting the launcher does not stop the background service. You can also manage it with `omo-web service`. After updating the package in place, restart the service; on Windows, stop it before updating and start it afterward. See the [user service guide](https://github.com/NekoCCN/OmO-Web/blob/main/docs/service.md).

OmO Web is licensed under MIT. The package includes the original notices for its third-party assets.

[Installation](https://github.com/NekoCCN/OmO-Web#install) · [简体中文](https://github.com/NekoCCN/OmO-Web/blob/main/README.zh-CN.md) · [GitHub Releases](https://github.com/NekoCCN/OmO-Web/releases) · [Remote access](https://github.com/NekoCCN/OmO-Web/blob/main/docs/usage.md#密码与远程访问)

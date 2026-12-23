# live-serve for VS Code

Click **Go Live** in the status bar and the HTML page you are editing opens in the browser. Save a file and the page reloads; save a stylesheet and it swaps in place, without a reload.

**Debug on a real phone, without a cable:** scan a QR code to open the page on an iPhone or Android phone, and read its console output and errors in VS Code.

The server is [live-serve](https://github.com/NguyenTruong354/live-serve), a native binary of about 3 MB that comes inside the extension. Nothing else to install: no Node.js packages, no Rust.

<img alt="Saving style.css swaps the stylesheet without a reload; saving index.html reloads the page" src="https://raw.githubusercontent.com/NguyenTruong354/live-serve/main/docs/images/demo.gif" width="800">

## What it does

- **Opens the page you are editing**, not just the site's root.
- **Previews inside VS Code**, in a tab beside the editor, with live reload.
- **Opens on your phone** by scanning a QR code. It reloads there too, and its console output and errors appear in VS Code.
- **Swaps CSS in place**, so the page keeps its state while you style it.
- **Single-page apps:** `"liveServe.args": ["--spa"]` sends unknown routes to `index.html`.
- **WSL, Docker and network drives:** `["--poll"]` finds changes where file events do not arrive. Folders opened with Remote - WSL need nothing.
- **API without CORS:** `["--proxy", "/api=http://localhost:3000"]`.
- **WebAssembly** with the right content type, and pages without their extension: `/about` serves `about.html`.
- **No live reload when you do not want it:** `["--no-reload"]` serves your files as they are.
- **HTTPS:** see [HTTPS](#https).

It is a separate project from Ritwick Dey's Live Server. Both use port 5500 by default; when one is running, live-serve takes the next free port.

## Install

- **VS Code:** search the Extensions view for **live-serve-rs**, or run `code --install-extension nguyentruong354.live-serve-rs`.
- **VSCodium, Cursor, Windsurf, Gitpod:** the same from [Open VSX](https://open-vsx.org/extension/nguyentruong354/live-serve-rs).
- **Offline:** download the `.vsix` for your platform from [Releases](https://github.com/NguyenTruong354/live-serve/releases) and use **Extensions → … → Install from VSIX…**.

From 0.4.2 the extension is `nguyentruong354.live-serve-rs` everywhere. On Open VSX it was `nguyentruong354.live-serve` until 0.4.0 and `nguyentruong354.live-serve-native` in 0.4.1: uninstall the old one and install this.

## Use

- **Go Live** in the status bar starts the server for the open folder and opens the browser: at the HTML file in the active editor, or at the site's root when another kind of file is open (always at the root with `--spa`). It then shows **Port: 5500**; click it to stop.
- Right-click an HTML file and choose **Open with live-serve** to open that page.
- Right-click an HTML file and choose **Preview in VS Code with live-serve** to see it beside the editor.
- Right-click an HTML file and choose **Open on Phone with live-serve (QR Code)**, then scan the code with a phone on the same Wi-Fi. For this the server listens on your network until you stop it, so anyone on that network can open the served files; the next **Go Live** is for this computer only again.
- Command Palette: **live-serve: Go Live**, **live-serve: Stop**.
- The page's console on the phone is in **Output → live-serve**. For pages on this computer too, turn on `liveServe.console`.
- The server's output is in **Output → live-serve**.

If port 5500 is taken (for example by another Live Server), it moves to the next free port.

## Settings

| Setting | Default | |
|---|---|---|
| `liveServe.port` | `5500` | port to serve on |
| `liveServe.root` | (the folder) | folder to serve, relative to the workspace folder, e.g. `dist` |
| `liveServe.host` | `127.0.0.1` | `0.0.0.0` lets phones on your Wi-Fi open the page |
| `liveServe.openBrowser` | `true` | open the browser after Go Live |
| `liveServe.openIn` | `browser` | `editor` opens pages in a tab inside VS Code instead of the default browser |
| `liveServe.console` | `false` | show the console output and errors of the pages in **Output → live-serve**; **Open on Phone** always does |
| `liveServe.args` | `[]` | more options, e.g. `["--spa"]` for single-page apps, `["--poll"]` for WSL and network drives, `["--https"]` (see below), or `["--proxy", "/api=http://localhost:3000"]` to call your API without CORS |
| `liveServe.binaryPath` | (bundled) | run another `live-serve` binary instead (one that knows `--exit-on-stdin-close`) |

In a multi-root workspace each folder can have its own settings, except `binaryPath`. All server options are listed in the [live-serve README](https://github.com/NguyenTruong354/live-serve#command-line).

## HTTPS

Most pages do not need it: the browser treats `http://127.0.0.1` as secure, camera and service workers included. For a phone over Wi-Fi, serve HTTPS through `liveServe.args`:

```json
"liveServe.host": "0.0.0.0",
"liveServe.args": ["--https"]
```

`--https` makes a self-signed certificate, so the browser warns once. For one it trusts, make it with [mkcert](https://github.com/FiloSottile/mkcert) and pass both files. Relative paths start from the workspace folder; keep the files outside the folder you serve (or in a dotfolder, which is never served), since anyone who can open the site could otherwise download the key:

```json
"liveServe.args": ["--cert", ".certs/localhost+3.pem", "--key", ".certs/localhost+3-key.pem"]
```

The status bar and **Open with live-serve** then use `https://`, and live reload goes over `wss://`. More in the [live-serve README](https://github.com/NguyenTruong354/live-serve#https).

## Safe by default

The server listens on `127.0.0.1` only, refuses requests for unknown host names (DNS rebinding), hides dotfiles such as `.env`, and never sends CORS headers unless asked. In an untrusted folder, the folder's own settings cannot change the host, the served folder, the options or the binary.

## Platforms

Windows (x64 and Arm), macOS (Apple Silicon and Intel) and Linux (x64 and Arm). The Linux server is a static binary, so it also runs on older distributions such as Ubuntu 20.04, Debian 11 or RHEL 8. Remote windows (WSL, SSH, containers) work too: the extension runs where the files are, and VS Code forwards the port.

## Privacy

The extension and its server collect no data and send nothing anywhere on their own: no telemetry. See the [privacy policy](https://github.com/NguyenTruong354/live-serve/blob/main/PRIVACY.md).

## Feedback

Something missing or broken? [Open an issue](https://github.com/NguyenTruong354/live-serve/issues). If it works well for you, a rating on the [Marketplace](https://marketplace.visualstudio.com/items?itemName=nguyentruong354.live-serve-rs&ssr=false#review-details) helps others find it.

## License

MIT

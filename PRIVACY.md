# Privacy policy

This policy covers live-serve, the command-line program, and its VS Code extension (`nguyentruong354.live-serve-rs`), in every version and from every place it is installed from: GitHub Releases, crates.io, Homebrew, Scoop, winget, the VS Code Marketplace and Open VSX.

## Summary

live-serve does not collect, store or send any personal data or usage data. It has no telemetry, no analytics, no crash reporting, no accounts and no update check. It never contacts the author or any other service on its own.

## What live-serve does with your data

**Collection.** None. live-serve does not record who uses it, which files it serves or which requests it receives.

**Processing.** live-serve reads the files in the folder you tell it to serve, and sends them to the browsers that request them. To reload pages, it watches that folder for changes. All of this happens on your computer.

**Transmission and sharing.** live-serve sends files only to the browsers and devices that connect to it. Who can connect depends on how you start it:

- By default it listens on `127.0.0.1`, so only programs on your own computer can reach it.
- With `--host 0.0.0.0`, or another address you choose, other devices on your network can reach it and read the files in the served folder. Use this only on networks you trust.
- `--cors` lets web pages from other websites read those files from a browser that can reach live-serve.
- `--dotfiles` also serves hidden files and folders, such as `.env` and `.git`. They are hidden by default.
- `--proxy PATH=URL` forwards the requests under `PATH`, with their headers and bodies, to the server at `URL` that you name, and returns its answers. live-serve adds the `X-Forwarded-Host` and `X-Forwarded-Proto` headers. It does not add the client's IP address.

live-serve does not send anything anywhere else. To find the address that other devices can reach when serving on all addresses, it opens a UDP socket to a reserved documentation address (`192.0.2.1`). Opening that socket only asks the operating system which network to use. No packet is sent.

**Persistence.** live-serve writes files in two cases only, both on your computer:

- `live-serve init vscode` and `live-serve init zed` write an editor task file (`.vscode/tasks.json` or `.zed/tasks.json`) in your project, and never overwrite an existing one.
- `--https` without `--cert` and `--key` keeps the certificate and private key it generates, and a small `about.txt` with the certificate's expiry date and names, in a `live-serve` folder in your cache folder:
  - `%LOCALAPPDATA%` on Windows;
  - `~/Library/Caches` on macOS;
  - `$XDG_CACHE_HOME`, or `~/.cache`, on Linux;
  - or the folder named by `LIVE_SERVE_CACHE_DIR`.

  These files are never sent anywhere.

live-serve keeps no logs. Messages it prints go to your terminal or editor and are not saved by live-serve.

**Retention and deletion.** Nothing is kept outside your computer. To delete what live-serve wrote, remove the editor task file from your project and the `live-serve` folder from your cache folder. Uninstalling live-serve does not remove them.

## The VS Code extension

The extension starts the bundled live-serve program for your workspace folder, with the settings you choose (`liveServe.*`), and opens your browser. It has no telemetry of its own and does not send data anywhere. VS Code itself and the extension marketplaces have their own privacy policies, which cover how they install and update extensions.

## Third parties

Where you download live-serve from (GitHub, crates.io, Homebrew, Scoop, winget, the VS Code Marketplace, Open VSX) is covered by that service's own privacy policy. The author receives only the public download counts these services show to everyone.

## Changes

Changes to this policy are recorded in this file's history on GitHub: https://github.com/NguyenTruong354/live-serve/commits/main/PRIVACY.md

## Contact

Questions about this policy: open an issue at https://github.com/NguyenTruong354/live-serve/issues

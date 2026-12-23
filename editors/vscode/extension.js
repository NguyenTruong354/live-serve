'use strict';
// A status bar button that runs the live-serve binary for the open folder: Go Live, then Port: N to stop.
// The server itself is the native binary in bin/ (one per platform-specific package); this file only
// starts it, reads the address it prints, and opens the browser.

const vscode = require('vscode');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {
  findUrl,
  findNetworkUrl,
  onAllAddresses,
  exposureNotes,
  phoneHtml,
  hasBrowserOptions,
  urlPort,
  serveArgs,
  folderProblem,
  pageUrl,
  startUrl,
  binaryName,
  singleFlight,
  chooseFolder,
  spawnOptions,
} = require('./lib');

/**
 * The running server: { child, picked, root, url, network, shared, console, ready, stopping }. url is null until it
 * listens; ready resolves with the server once it listens, or null if it never does; stopping is set by
 * stop(). shared says it listens on all addresses, and network is then the address for other devices,
 * once printed. console says it prints the pages' console. picked is what pickRoot gave.
 */
let server = null;
/** The last error shown, for the extension's own tests. */
let lastError = null;
let status;
let output;
let extensionPath;
/** Opens a URL; tests replace it so no browser opens. */
let opener = async (url) => {
  const external = await vscode.env.asExternalUri(vscode.Uri.parse(url));
  await vscode.env.openExternal(external);
};
/** Shows a URL in a tab beside the editor: VS Code's own browser, or its Simple Browser in older versions. */
let previewer = async (url) => {
  const external = await vscode.env.asExternalUri(vscode.Uri.parse(url));
  const integrated = 'workbench.action.browser.open';
  if (hasBrowserOptions(vscode.version) && (await vscode.commands.getCommands(true)).includes(integrated)) {
    // A tab already on this server is used again.
    const reuseUrlFilter = `${external.scheme}://${external.authority}/**`;
    await vscode.commands.executeCommand(integrated, { url: external.toString(true), openToSide: true, reuseUrlFilter });
    return;
  }
  await vscode.commands.executeCommand('simpleBrowser.api.open', external, {
    viewColumn: vscode.ViewColumn.Beside,
    preserveFocus: true,
  });
};
/** The panel with the QR code, while it is open, and the server it leads to: they close together. */
let phonePanel = null;
let phoneServer = null;

function activate(context) {
  extensionPath = context.extensionPath;
  output = vscode.window.createOutputChannel('live-serve');
  status = vscode.window.createStatusBarItem('liveServe.status', vscode.StatusBarAlignment.Right, 100);
  status.name = 'live-serve';
  context.subscriptions.push(
    output,
    status,
    vscode.commands.registerCommand('liveServe.start', () => start()),
    vscode.commands.registerCommand('liveServe.stop', () => stop()),
    vscode.commands.registerCommand('liveServe.toggle', () => (server ? stop() : start())),
    vscode.commands.registerCommand('liveServe.open', (uri) => open(uri)),
    vscode.commands.registerCommand('liveServe.preview', (uri) => open(uri, true)),
    vscode.commands.registerCommand('liveServe.phone', (uri) => phoneOnce(uri)),
  );
  showStatus();
  status.show();
  // For the extension's own tests.
  return {
    state: () => server && { url: server.url, root: server.root, pid: server.child.pid, network: server.network },
    statusText: () => status.text,
    setOpener: (fn) => (opener = fn),
    setPreviewer: (fn) => (previewer = fn),
    phoneHtml: () => phonePanel?.webview.html,
    takeError: () => {
      const error = lastError;
      lastError = null;
      return error;
    },
  };
}

function deactivate() {
  return stop();
}

function showStatus() {
  if (!server) {
    status.text = '$(broadcast) Go Live';
    status.tooltip = 'Start live-serve for this folder';
  } else if (!server.url) {
    status.text = '$(loading~spin) Starting…';
    status.tooltip = 'live-serve is starting';
  } else {
    status.text = `$(circle-slash) Port: ${urlPort(server.url)}`;
    const network = server.network ? `\nOn your network: ${server.network}` : '';
    status.tooltip = `live-serve at ${server.url} (${server.root})${network}\nClick to stop`;
  }
  status.command = 'liveServe.toggle';
}

/**
 * The folder to serve, { root, scope, base }: the workspace folder of `uri` or of the active editor,
 * plus the `root` setting; scope is the URI its settings are read for, and base the folder that relative
 * paths in them start from. Null when there is none, or when the folder pick was dismissed.
 */
async function pickRoot(uri) {
  const target = uri || vscode.window.activeTextEditor?.document.uri;
  const own = target && vscode.workspace.getWorkspaceFolder(target);
  const pick = () => vscode.window.showWorkspaceFolderPick({ placeHolder: 'Folder to serve' });
  const chosen = await chooseFolder(own, vscode.workspace.workspaceFolders || [], pick);
  if (!chosen) return null;
  const { folder } = chosen;
  if (!folder) {
    // A single file opened without a folder: serve the folder it is in.
    if (target?.scheme === 'file') {
      const dir = path.dirname(target.fsPath);
      return { root: dir, scope: target, base: dir };
    }
    showError('live-serve: open a folder first.');
    return null;
  }
  const sub = vscode.workspace.getConfiguration('liveServe', folder.uri).get('root') || '';
  return { root: path.resolve(folder.uri.fsPath, sub), scope: folder.uri, base: folder.uri.fsPath };
}

/** Whether the server is the one that comes with the extension, so of its version. */
function ownBinary() {
  return !vscode.workspace.getConfiguration('liveServe').get('binaryPath');
}

/** The binary to run: the `binaryPath` setting, else the bundled one, else `live-serve` on PATH. */
function binary() {
  const custom = vscode.workspace.getConfiguration('liveServe').get('binaryPath');
  if (custom) return custom;
  const bundled = path.join(extensionPath, 'bin', binaryName(process.platform));
  if (!fs.existsSync(bundled)) return 'live-serve';
  if (process.platform !== 'win32') {
    // Packages do not always keep the executable bit.
    try {
      fs.accessSync(bundled, fs.constants.X_OK);
    } catch {
      fs.chmodSync(bundled, 0o755);
    }
  }
  return bundled;
}

/**
 * Starts the server (if it is not running) and resolves with it once it listens, or null on failure.
 * Then, when `browser` (the openBrowser setting) is on, opens the page of the HTML file in the active
 * editor, or the root (see startUrl). Calls made while it starts share that start, so two clicks never start two servers.
 */
function start(uri, browser) {
  return server ? server.ready : launchOnce(uri, browser);
}

/**
 * Picks the folder and runs the server for it; see start(). `again`, when set, is how phone() wants it: on
 * all addresses whatever the settings say, and for a restart on the same port and folder ({ port, picked }).
 */
async function launch(uri, browser, again) {
  // The file as it was on the click: the active editor may change while the server starts.
  const active = vscode.window.activeTextEditor?.document.uri;
  const picked = again?.picked || (await pickRoot(uri));
  if (!picked) return null;
  const { root, scope, base } = picked;
  const problem = folderProblem(root);
  if (problem) {
    showError(problem);
    return null;
  }
  const cfg = vscode.workspace.getConfiguration('liveServe', scope);
  if (browser === undefined) browser = cfg.get('openBrowser');
  const exe = binary();
  const host = cfg.get('host');
  const args = serveArgs(root, { port: again?.port || cfg.get('port'), host, extra: cfg.get('args') });
  if (again) args.push('--host', '0.0.0.0'); // the last --host counts
  // A phone has no console to look at. A binary of the user's own may be too old to know --console.
  if (cfg.get('console') || (again && ownBinary())) args.push('--console');
  output.appendLine(`> ${exe} ${args.join(' ')}`);

  // stdin stays an open pipe while the server runs: it exits once that closes (--exit-on-stdin-close),
  // also when the extension host dies without stopping it. It runs in the workspace folder.
  const child = spawn(exe, args, spawnOptions(base));
  child.stdin.on('error', () => {});
  const shared = onAllAddresses(args);
  const mine = { child, picked, root, url: null, network: null, shared, console: args.includes('--console'), ready: null, stopping: false };
  const page = active?.scheme === 'file' ? active.fsPath : null;
  mine.ready = watch(mine, browser && ((url) => startUrl(url, root, page, cfg.get('args'))), cfg.get('openIn') === 'editor');
  server = mine;
  showStatus();
  return mine.ready;
}

const launchOnce = singleFlight(launch);

/**
 * Follows the server's output and exit; resolves with it once it listens, or null. `pageAt`, if any,
 * gives the page to open in the browser (inside VS Code when `inEditor`) from the server's address.
 */
function watch(mine, pageAt, inEditor) {
  const { child } = mine;
  return new Promise((resolve) => {
    let printed = '';
    let done = false;
    const settleOnce = (value) => {
      if (!done) resolve(value);
      done = true;
    };
    // Decoded as one stream: a character may be cut between two pieces.
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text) => {
      output.append(text);
      if (mine.network || mine.stopping || (mine.url && !mine.shared)) return;
      printed += text;
      if (mine.shared) mine.network = findNetworkUrl(printed);
      if (mine.network && mine.url && server === mine) showStatus();
      if (mine.url) return;
      const url = findUrl(printed);
      if (!url) return;
      mine.url = url;
      if (server === mine) showStatus();
      settleOnce(mine);
      if (pageAt) openUrl(pageAt(url), inEditor);
    });
    child.stderr.on('data', (data) => output.append(data.toString()));
    child.on('error', (error) => {
      output.appendLine(`live-serve: ${error.message}`);
      if (server === mine) server = null;
      showStatus();
      const message =
        error.code === 'ENOENT'
          ? 'live-serve: the server binary was not found. Reinstall the extension, or set liveServe.binaryPath.'
          : `live-serve could not start: ${error.message}`;
      if (!mine.stopping) showError(message);
      settleOnce(null);
    });
    child.on('exit', (code, signal) => {
      output.appendLine(`live-serve stopped (${signal || `exit code ${code}`})`);
      if (phoneServer === mine) phonePanel?.dispose(); // its code leads nowhere now
      if (server === mine) server = null;
      showStatus();
      if (!mine.url && !mine.stopping) {
        showError('live-serve stopped before it was ready.', 'Show Output').then((choice) => {
          if (choice) output.show();
        });
      }
      settleOnce(null);
    });
  });
}

/** Stops the server; resolves once the process has exited. */
function stop() {
  if (!server) return Promise.resolve();
  const { child } = server;
  server.stopping = true; // so its exit, also before it listens, is not reported as a failure
  server = null;
  showStatus();
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill();
  });
}

/**
 * Opens `uri` (or the active file) in the browser, whatever openBrowser says, once the server listens: the
 * one the openIn setting names, or inside VS Code when `inEditor`;
 * starts it first when needed. A server started here for a file outside its folder opens at its root.
 */
async function open(uri, inEditor) {
  const file = uri || vscode.window.activeTextEditor?.document.uri;
  if (!file || file.scheme !== 'file') return;
  const running = server !== null;
  const ready = await start(file, false);
  if (!ready) return;
  const url = pageUrl(ready.url, ready.root, file.fsPath);
  if (!url && running) {
    vscode.window.showWarningMessage(`live-serve: ${path.basename(file.fsPath)} is outside the served folder (${ready.root}).`);
    return;
  }
  const { scope } = ready.picked;
  inEditor ??= vscode.workspace.getConfiguration('liveServe', scope).get('openIn') === 'editor';
  await openUrl(url || ready.url, inEditor);
}

/**
 * Shows a QR code that opens `uri` (or the page being edited, else the root) on a phone. The server must
 * listen on all addresses for that, and print the page's console: one that does not is started again on the
 * same port, until it is stopped; pages that are open connect again by themselves.
 */
async function phone(uri) {
  const file = uri || vscode.window.activeTextEditor?.document.uri;
  let ready = await (server ? server.ready : launchOnce(file, false, {}));
  if (ready && (!ready.shared || (!ready.console && ownBinary()))) {
    const again = { port: urlPort(ready.url), picked: ready.picked };
    await stop();
    ready = await launchOnce(file, false, again);
  }
  if (!ready) return;
  // Printed right after the address, but perhaps in a later piece of output.
  for (let tries = 0; !ready.network && !ready.stopping && tries < 40; tries++) await new Promise((r) => setTimeout(r, 25));
  if (server !== ready) return; // stopped meanwhile
  if (!ready.network) {
    showError('live-serve: this computer has no network address. Connect it to the same Wi-Fi as the phone.');
    return;
  }
  const { root, picked, network } = ready;
  const extra = vscode.workspace.getConfiguration('liveServe', picked.scope).get('args');
  const url = startUrl(network, root, file?.scheme === 'file' ? file.fsPath : null, extra);
  const notes = [
    'The phone must be on the same network as this computer. If the page does not load, allow live-serve through the firewall.',
    `Until you stop live-serve, anyone on this network can open the files in ${root}.`,
    ...exposureNotes(extra),
  ];
  if (ready.console) notes.splice(1, 0, "The page's console output and errors appear in Output → live-serve.");
  if (url.startsWith('https:')) notes.push('A self-signed certificate makes the phone warn once; choose to continue.');
  if (vscode.env.remoteName) notes.push('The server runs in the remote window (WSL, SSH or a container), so the phone must reach that machine.');
  const html = phoneHtml(url, await qrSvg(url), notes);
  if (server !== ready) return;
  if (!phonePanel) {
    phonePanel = vscode.window.createWebviewPanel('liveServe.phone', 'live-serve: phone', vscode.ViewColumn.Beside, {});
    phonePanel.onDidDispose(() => (phonePanel = phoneServer = null));
  } else {
    phonePanel.reveal();
  }
  phoneServer = ready;
  phonePanel.webview.html = html;
  if (ready.console) output.show(true);
}

/** Two clicks at once must not restart the server twice. */
const phoneOnce = singleFlight(phone);

/** `url` as a QR code, drawn by the server's binary; null from one too old to know how. */
function qrSvg(url) {
  return new Promise((resolve) => {
    execFile(binary(), ['--qr-svg', url], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
      if (error) output.appendLine(`live-serve: no QR code: ${error.message}`);
      resolve(!error && stdout.startsWith('<svg') ? stdout : null);
    });
  });
}

/** Shows an error message, and keeps it for the extension's own tests. */
function showError(message, ...items) {
  lastError = message;
  return vscode.window.showErrorMessage(message, ...items);
}

/**
 * Opens `url` in the default browser, or in a tab of VS Code when `inEditor`; an editor without such a tab
 * (some made from VS Code) gets the default browser too.
 */
async function openUrl(url, inEditor) {
  if (inEditor) {
    try {
      return await previewer(url);
    } catch (error) {
      output.appendLine(`live-serve: no preview in the editor, so in the browser: ${error.message}`);
    }
  }
  try {
    await opener(url);
  } catch (error) {
    output.appendLine(`live-serve: could not open the browser: ${error.message}`);
  }
}

module.exports = { activate, deactivate };

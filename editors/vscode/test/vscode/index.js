'use strict';
// Runs inside VS Code (see scripts/run-vscode-test.mjs): drives the extension the way a user would
// and checks the server it starts. The workspace is a temporary site with openBrowser off.

const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { spawn } = require('node:child_process');
const { X509Certificate } = require('node:crypto');
const net = require('node:net');
const path = require('node:path');

const get = (url) =>
  new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });

const refused = (url) => get(url).then(() => false, () => true);

/**
 * GET over HTTPS from a server that must present exactly `cert` (PEM). The certificate is matched by its
 * fingerprint rather than trusted as a CA: VS Code's TLS (BoringSSL) does not take a self-signed leaf
 * certificate as a trust anchor, where Node's OpenSSL does.
 */
const getTls = (url, cert) =>
  new Promise((resolve, reject) => {
    const expected = new X509Certificate(cert).fingerprint256;
    https
      .get(url, { agent: new https.Agent({ rejectUnauthorized: false }) }, (res) => {
        const presented = res.socket.getPeerX509Certificate()?.fingerprint256;
        if (presented !== expected) return reject(new Error(`the server presented ${presented}, not ${expected}`));
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      })
      .on('error', reject);
  });

/**
 * Has the live-serve binary at `exe` make a self-signed certificate in `cacheDir` (its --https) and
 * resolves with the certificate's file, which it prints; key.pem lies beside it.
 */
function selfSigned(exe, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [cacheDir, '--https', '--port', '0', '--exit-on-stdin-close'], {
      env: { ...process.env, LIVE_SERVE_CACHE_DIR: cacheDir },
      windowsHide: true,
    });
    let printed = '';
    const timer = setTimeout(() => (child.kill(), reject(new Error(`no certificate: ${printed}`))), 5000);
    child.stdout.on('data', (data) => {
      printed += data;
      const kept = /it is kept in (.+?)\r?\n/.exec(printed);
      if (!kept) return;
      clearTimeout(timer);
      child.stdin.end();
      resolve(kept[1]);
    });
  });
}

/** Resolves once `check()` is true; fails after 5 s. */
async function until(check, what) {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`still waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

/** The page's reload socket, once connected; next() is the next change message (tokens skipped). */
async function socket(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/__live/ws`);
  const queue = [];
  let waiter = null;
  let connected;
  const ready = new Promise((resolve) => (connected = resolve));
  ws.onmessage = (e) => {
    const data = String(e.data);
    if (data.startsWith('id:')) return connected();
    if (waiter) waiter(data);
    else queue.push(data);
    waiter = null;
  };
  await ready;
  return {
    next: () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : Promise.race([
            new Promise((resolve) => (waiter = resolve)),
            new Promise((_, reject) => setTimeout(() => reject(new Error('no change within 5 s')), 5000)),
          ]),
    close: () => ws.close(),
  };
}

async function step(name, fn) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    console.log(`not ok - ${name}`);
    throw error;
  }
}

exports.run = async function run() {
  const ext = vscode.extensions.getExtension('nguyentruong354.live-serve-rs');
  assert.ok(ext, 'extension is installed');
  const api = await ext.activate();
  const opened = [];
  api.setOpener(async (url) => opened.push(url));
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;

  await step('shows Go Live before starting', async () => {
    assert.match(api.statusText(), /Go Live/);
    assert.equal(api.state(), null);
  });

  let url;
  await step('Go Live starts the bundled server for the folder', async () => {
    await vscode.commands.executeCommand('liveServe.start');
    const state = api.state();
    assert.ok(state && state.url, 'server has an address');
    url = state.url;
    assert.equal(path.resolve(state.root), path.resolve(root));
    assert.match(api.statusText(), new RegExp(`Port: ${new URL(url).port}`));
    const page = await get(url);
    assert.equal(page.status, 200);
    assert.match(page.body, /Test site/);
    assert.match(page.body, /__live\/ws/, 'reload script injected');
    assert.deepEqual(opened, [], 'openBrowser is off in this workspace');
  });

  await step('saving CSS sends "css", saving HTML sends "reload"', async () => {
    const ws = await socket(new URL(url).port);
    try {
      await new Promise((r) => setTimeout(r, 300));
      fs.writeFileSync(path.join(root, 'style.css'), 'h1 { color: red; }');
      assert.equal(await ws.next(), 'css');
      await new Promise((r) => setTimeout(r, 300));
      fs.writeFileSync(path.join(root, 'sub', 'page.html'), '<h1>Changed</h1>');
      assert.equal(await ws.next(), 'reload');
    } finally {
      ws.close();
    }
  });

  await step('Open with live-serve opens the file\'s page', async () => {
    await vscode.commands.executeCommand('liveServe.open', vscode.Uri.file(path.join(root, 'sub', 'page.html')));
    assert.deepEqual(opened, [new URL('sub/page.html', url).href]);
    const page = await get(opened[0]);
    assert.match(page.body, /Changed/);
  });

  await step('Port: N stops the server', async () => {
    await vscode.commands.executeCommand('liveServe.toggle');
    assert.equal(api.state(), null);
    assert.match(api.statusText(), /Go Live/);
    assert.ok(await refused(url), 'nothing answers after stop');
  });

  await step('moves to the next port when the configured one is taken', async () => {
    const blocker = net.createServer();
    await new Promise((r) => blocker.listen(5591, '127.0.0.1', r));
    try {
      await vscode.commands.executeCommand('liveServe.start');
      const state = api.state();
      assert.ok(state && state.url);
      assert.notEqual(new URL(state.url).port, '5591');
      assert.match(api.statusText(), new RegExp(`Port: ${new URL(state.url).port}`));
    } finally {
      await vscode.commands.executeCommand('liveServe.stop');
      blocker.close();
    }
  });

  await step('Open with live-serve starts the server when it is not running', async () => {
    opened.length = 0;
    await vscode.commands.executeCommand('liveServe.open', vscode.Uri.file(path.join(root, 'index.html')));
    assert.ok(api.state(), 'server started');
    assert.equal(opened.length, 1, 'page opened even though openBrowser is off');
    assert.equal(new URL(opened[0]).pathname, '/');
    await vscode.commands.executeCommand('liveServe.stop');
  });

  await step('Go Live opens the page of the HTML file being edited, else the root', async () => {
    const cfg = vscode.workspace.getConfiguration('liveServe');
    await cfg.update('openBrowser', true, vscode.ConfigurationTarget.Workspace);
    try {
      for (const [file, page] of [['sub/page.html', '/sub/page.html'], ['style.css', '/']]) {
        opened.length = 0;
        await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, file)));
        await vscode.commands.executeCommand('liveServe.start');
        assert.deepEqual(opened.map((u) => new URL(u).pathname), [page]);
        await vscode.commands.executeCommand('liveServe.stop');
      }
    } finally {
      await cfg.update('openBrowser', false, vscode.ConfigurationTarget.Workspace);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
  });

  await step('Preview loads the page beside the editor, reloads it on save, and uses its tab again', async () => {
    const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs);
    // The page tells this server each time it loads.
    const loads = [];
    const beacon = http.createServer((req, res) => (loads.push(req.url), res.end()));
    await new Promise((r) => beacon.listen(0, '127.0.0.1', r));
    const html = (name) => `<h1>x</h1><img src="http://127.0.0.1:${beacon.address().port}/${name}">`;
    const seen = path.join(root, 'sub', 'seen.html');
    fs.writeFileSync(seen, html('first'));
    fs.writeFileSync(path.join(root, 'other.html'), html('other'));
    opened.length = 0;
    try {
      await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, 'index.html')));
      await vscode.commands.executeCommand('liveServe.preview', vscode.Uri.file(seen));
      await until(() => loads.includes('/first'), 'the preview to load');
      assert.deepEqual(tabs().map((t) => t.group.viewColumn), [1, 2], 'beside the editor');
      await new Promise((r) => setTimeout(r, 500)); // its reload socket connects
      fs.writeFileSync(seen, html('second'));
      await until(() => loads.includes('/second'), 'the preview to reload');
      await vscode.commands.executeCommand('liveServe.preview', vscode.Uri.file(path.join(root, 'other.html')));
      await until(() => loads.includes('/other'), 'the other page');
      assert.equal(tabs().length, 2, 'the same tab');
      assert.deepEqual(opened, [], 'no other browser opened');
    } finally {
      beacon.close();
      beacon.closeAllConnections();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('liveServe.stop');
    }
  });

  await step('liveServe.openIn "editor" makes Go Live and Open use that tab', async () => {
    const previewed = [];
    api.setPreviewer(async (url) => previewed.push(new URL(url).pathname));
    const cfg = vscode.workspace.getConfiguration('liveServe');
    await cfg.update('openIn', 'editor', vscode.ConfigurationTarget.Workspace);
    await cfg.update('openBrowser', true, vscode.ConfigurationTarget.Workspace);
    try {
      await vscode.commands.executeCommand('liveServe.start');
      await vscode.commands.executeCommand('liveServe.open', vscode.Uri.file(path.join(root, 'sub', 'page.html')));
      assert.deepEqual(previewed, ['/', '/sub/page.html']);
      assert.deepEqual(opened, []);
    } finally {
      await cfg.update('openIn', undefined, vscode.ConfigurationTarget.Workspace);
      await cfg.update('openBrowser', false, vscode.ConfigurationTarget.Workspace);
      await vscode.commands.executeCommand('liveServe.stop');
    }
  });

  await step('a preview the editor cannot show opens in the browser', async () => {
    api.setPreviewer(async () => { throw new Error('no such command'); });
    opened.length = 0;
    await vscode.commands.executeCommand('liveServe.preview', vscode.Uri.file(path.join(root, 'index.html')));
    assert.equal(opened.length, 1);
    await vscode.commands.executeCommand('liveServe.stop');
  });

  await step('Open on Phone restarts on the network, same port, and shows a QR code', async () => {
    const page = vscode.Uri.file(path.join(root, 'sub', 'page.html'));
    await vscode.commands.executeCommand('liveServe.start');
    const before = api.state();
    assert.equal(before.network, null);
    api.takeError();
    await vscode.commands.executeCommand('liveServe.phone', page);
    const now = api.state();
    if (!now.network) {
      assert.match(api.takeError(), /no network address/);
      console.log('ok - (skipped: no network on this machine)');
    } else {
      assert.notEqual(now.pid, before.pid);
      assert.equal(new URL(now.network).port, new URL(before.url).port);
      assert.equal((await get(now.network)).status, 200);
      const html = api.phoneHtml();
      assert.match((await get(now.network)).body, /__live\/console\.js/, "the phone's console is sent");
      assert.match(html, /Output → live-serve/);
      assert.match(html, /<svg /);
      assert.ok(html.includes(`${now.network}sub/page.html`), html);
      await vscode.commands.executeCommand('liveServe.phone', page);
      assert.equal(api.state().pid, now.pid, 'already on the network: no restart');
    }
    await vscode.commands.executeCommand('liveServe.stop');
    await until(() => !api.phoneHtml(), 'the panel to close with its server');
    await Promise.all([vscode.commands.executeCommand('liveServe.phone', page), vscode.commands.executeCommand('liveServe.phone', page)]);
    assert.ok(api.state().url, 'two at once leave one server running');
    await vscode.commands.executeCommand('liveServe.stop');
    await vscode.commands.executeCommand('liveServe.start');
    assert.equal(api.state().network, null, 'the next Go Live is private again');
    assert.doesNotMatch((await get(api.state().url)).body, /console\.js/);
    await vscode.commands.executeCommand('liveServe.stop');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  const run = (...args) => vscode.commands.executeCommand(...args);
  const starting = () => /Starting/.test(api.statusText());

  await step('clicking Go Live again while it starts cancels it without an error', async () => {
    api.takeError();
    const first = run('liveServe.toggle');
    await until(starting, 'Starting…');
    await run('liveServe.toggle');
    assert.ok(!(await first), 'the start was cancelled');
    assert.equal(api.state(), null);
    assert.match(api.statusText(), /Go Live/);
    assert.equal(api.takeError(), null);
  });

  await step('two Go Live at once start one server', async () => {
    await Promise.all([run('liveServe.start'), run('liveServe.start')]);
    assert.ok(api.state()?.url);
    await run('liveServe.stop');
    for (const port of [5591, 5592, 5593]) assert.ok(await refused(`http://127.0.0.1:${port}/`), `nothing left on ${port}`);
  });

  await step('Open with live-serve while it starts opens the page once it listens', async () => {
    opened.length = 0;
    const first = run('liveServe.start');
    await until(starting, 'Starting…');
    await run('liveServe.open', vscode.Uri.file(path.join(root, 'sub', 'page.html')));
    assert.equal(opened.length, 1, 'the page opened once the server listened');
    assert.equal(opened[0], new URL('sub/page.html', api.state().url).href);
    await first;
    await run('liveServe.stop');
  });

  await step('relative paths in liveServe.args start from the workspace folder', async () => {
    // A certificate pair, made by the bundled server's --https into a folder of the test's own.
    const certs = path.join(root, 'certs');
    const made = await selfSigned(path.join(ext.extensionPath, 'bin', process.platform === 'win32' ? 'live-serve.exe' : 'live-serve'), path.join(root, 'cert-cache'));
    fs.mkdirSync(certs, { recursive: true });
    fs.copyFileSync(made, path.join(certs, 'site.pem'));
    fs.copyFileSync(path.join(path.dirname(made), 'key.pem'), path.join(certs, 'site-key.pem'));
    const cfg = vscode.workspace.getConfiguration('liveServe');
    await cfg.update('args', ['--cert', 'certs/site.pem', '--key', 'certs/site-key.pem'], vscode.ConfigurationTarget.Workspace);
    try {
      api.takeError();
      const started = await run('liveServe.start');
      assert.ok(started, `started (error: ${api.takeError()})`);
      assert.match(api.state().url, /^https:\/\/127\.0\.0\.1:\d+\/$/);
      const page = await getTls(api.state().url, fs.readFileSync(made));
      assert.equal(page.status, 200);
      assert.match(page.body, /Test site/);
      await run('liveServe.stop');
    } finally {
      await cfg.update('args', undefined, vscode.ConfigurationTarget.Workspace);
      fs.rmSync(certs, { recursive: true, force: true });
      fs.rmSync(path.join(root, 'cert-cache'), { recursive: true, force: true });
    }
  });

  await step('a root folder that does not exist yet is named, not blamed on the binary', async () => {
    const cfg = vscode.workspace.getConfiguration('liveServe');
    await cfg.update('root', 'dist', vscode.ConfigurationTarget.Workspace);
    try {
      api.takeError();
      assert.ok(!(await run('liveServe.start')));
      assert.equal(api.state(), null);
      assert.equal(api.takeError(), `live-serve: folder ${path.join(root, 'dist')} does not exist.`);
    } finally {
      await cfg.update('root', undefined, vscode.ConfigurationTarget.Workspace);
    }
  });
};

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

assert.equal(process.platform, 'win32', 'Run the probe on a real Windows runner');
assert(process.env.ORKEVA_BROWSER_TOOLS, 'ORKEVA_BROWSER_TOOLS must identify the isolated playwright-core installation');
assert(/^[a-z]:[\\/]/i.test(process.env.SystemRoot ?? ''), 'SystemRoot must be a Windows installation path');
const require = createRequire(path.join(process.env.ORKEVA_BROWSER_TOOLS, 'package.json'));
const { chromium } = require('playwright-core');
const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const nonce = randomBytes(18).toString('hex');
const windowTitle = 'OrkevaNativeFolderProbe-' + nonce;
const folderName = '项目 Ω 选择';
const scratch = path.resolve(await realpath(await mkdtemp(path.join(tmpdir(), 'orkeva-native-folder-probe-'))));
const fixtureParent = path.join(scratch, 'picker-fixture');
const fixture = path.join(fixtureParent, folderName);
const reportFile = path.resolve(process.argv[2] ?? path.join(tmpdir(), 'orkeva-native-folder-probe.json'));
const report = { scope: 'isolated-loopback-Node-plus-headed-Edge (not built Orkeva)', ownership: 'Intentionally unowned', observations: [] };
let browser, localURL, active, count = 0;
const publicResult = (result) => result.status === 'selected'
  ? { status: 'selected', matchesSyntheticFixture: result.path === fixture }
  : { status: result.status, reason: result.reason, hresult: result.hresult };
const read = name => readFile(new URL(name, import.meta.url), 'utf8');
const dialogSource = await read('./system-folder-dialog.ps1');
const verifierSource = await read('./system-folder-verifier.ps1');
const pageHtml = `<!doctype html><meta charset="utf-8"><title>${windowTitle}</title><h1>Orkeva system folder feasibility probe</h1>
  <button id="pick">New Project</button><pre aria-live="polite" id="result"></pre>
  <script>
    const button = document.getElementById('pick'), result = document.getElementById('result');
    button.onclick = async () => {
      button.disabled = true; result.textContent = '';
      try {
        const response = await fetch('/pick', {method:'POST', headers:{'x-orkeva-probe':'${nonce}', 'content-type':'application/json'}, body:'{}'});
        result.textContent = JSON.stringify(await response.json());
      } catch { result.textContent = '{"status":"unavailable","reason":"request-failed"}'; }
      finally { button.disabled = false; }
    };
  </script>`;

function startPowerShell(script, env, timeout, windowsHide = true) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-NoLogo', '-STA', '-EncodedCommand', encoded], {
    env: { ...process.env, ...env },
    cwd: scratch,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide,
  });
  const processInfo = { child, reason: undefined, exited: false };
  let out = '', err = '';
  const collect = (chunk) => {
    if (out.length + chunk.length > 128 * 1024) {
      processInfo.reason = 'oversized-result';
      child.kill();
    } else out += chunk;
  };
  child.stdout.setEncoding('utf8').on('data', collect);
  child.stderr.setEncoding('utf8').on('data', chunk => { if (err.length < 16 * 1024) err += chunk.slice(0, 16 * 1024 - err.length); });
  const alarm = setTimeout(() => {
    if (processInfo.exited) return;
    processInfo.reason = 'timeout';
    child.kill();
  }, timeout);
  const completion = new Promise(resolve => {
    child.on('error', () => { processInfo.reason ??= 'spawn-error'; });
    child.on('close', code => {
      processInfo.exited = true;
      clearTimeout(alarm);
      if (processInfo.reason) { resolve({ status: 'unavailable', reason: processInfo.reason }); return; }
      if (code !== 0) {
        resolve({ status: 'unavailable', reason: 'native-process-exited', code, stderr: err });
        return;
      }
      try { resolve(JSON.parse(out)); }
      catch { resolve({ status: 'unavailable', reason: 'invalid-native-output', stderr: err }); }
    });
  });
  return Object.assign(processInfo, { completion, stop(reason) {
    if (processInfo.exited || child.exitCode !== null) return;
    processInfo.reason = reason;
    child.kill();
  } });
}
async function verify(action, operation) {
  const observer = startPowerShell(verifierSource, {
    ORKEVA_PROBE_ACTION: action,
    ORKEVA_PROBE_TITLE: windowTitle,
    ORKEVA_PROBE_FOLDER_NAME: folderName,
    ...(operation ? { ORKEVA_PROBE_DIALOG_PID: String(operation.child.pid ?? '') } : {}),
  }, 35_000);
  const outcome = await observer.completion;
  report.observations.push(outcome);
  console.log('Windows observation:', JSON.stringify(outcome));
  return outcome;
}

const server = createServer((req, res) => {
  const incoming = req.headers;
  const origin = new URL(localURL);
  if (incoming.host !== origin.host) { res.writeHead(403).end(); return; }
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(pageHtml);
    return;
  }
  if (req.method !== 'POST' || req.url !== '/pick' ||
      incoming.origin !== localURL || incoming['sec-fetch-site'] !== 'same-origin' ||
      incoming['x-orkeva-probe'] !== nonce || incoming['content-type'] !== 'application/json' ||
      incoming['content-length'] !== '2') {
    res.writeHead(403).end();
    return;
  }
  req.resume();
  if (active && !active.exited) { res.writeHead(409).end(); return; }
  const operation = Object.assign(startPowerShell(dialogSource, { ORKEVA_PROBE_FIXTURE_PARENT: fixtureParent }, 45_000), {
    number: ++count, requestClosed: false, start: performance.now(),
  });
  active = operation;
  res.on('close', () => {
    if (res.writableEnded || operation.exited) return;
    operation.requestClosed = true;
    operation.stop('browser-request-closed');
  });
  void operation.completion.then(result => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(publicResult(result)));
  });
});
async function waitFor(get, label, timeout = 10_000) {
  const start = performance.now();
  do {
    const value = get();
    if (value) return value;
    await sleep(25);
  } while (performance.now() - start < timeout);
  throw new Error(label);
}
async function open(page) {
  const previous = count;
  await page.getByRole('button', { name: 'New Project' }).click({ timeout: 8_000 });
  return await waitFor(() => active?.number > previous && active, 'Edge click did not start a real Windows dialog process');
}
const assertNative = (visible, desktop) => {
  assert.equal(visible.status, 'ok', visible.reason ?? visible.status);
  assert.equal(visible.nativeVisible, true);
  assert.equal(visible.nativeClass, '#32770');
  assert.equal(visible.edgeSession, desktop.session, 'The Edge renderer is not in the interactive verifier session');
  assert.equal(visible.nativeSession, desktop.session, 'The native dialog is not in the interactive Edge session');
  assert.equal(visible.owner, 'none', 'This probe must not invent or attach a parent HWND');
};

try {
  await mkdir(fixture, { recursive: true });
  const desktop = await verify('desktop');
  assert.equal(desktop.status, 'ok', 'Hosted runner lacks a verified WinSta0 interactive input desktop');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  localURL = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ channel: 'msedge', headless: false, timeout: 25_000 });
  const page = await browser.newPage();
  await page.goto(localURL);
  const before = await verify('edge');
  assert.equal(before.status, 'ok', before.reason ?? before.status);
  assert.equal(before.edgeSession, desktop.session);
  assert.equal(before.edgeForeground, true, 'Edge was not naturally in front before initiating the picker; result would be ambiguous');

  const selecting = await open(page);
  const selectedWindow = await verify('select', selecting);
  assertNative(selectedWindow, desktop);
  const selected = await selecting.completion;
  report.selected = publicResult(selected);
  assert.equal(selected.status, 'selected', JSON.stringify(publicResult(selected)));
  assert.equal(selected.path, fixture, 'The native dialog did not return the exact chosen Unicode absolute path');
  assert.equal((await stat(selected.path)).isDirectory(), true);
  await page.waitForFunction(() => document.querySelector('#result').textContent.includes('matchesSyntheticFixture'), undefined, { timeout: 5_000 });
  const afterSelect = await verify('edge');

  const cancelling = await open(page);
  const cancelledWindow = await verify('cancel', cancelling);
  assertNative(cancelledWindow, desktop);
  const cancelled = await cancelling.completion;
  report.cancelled = publicResult(cancelled);
  assert.equal(cancelled.status, 'cancelled', JSON.stringify(publicResult(cancelled)));
  await page.waitForFunction(() => document.querySelector('#result').textContent.includes('cancelled'), undefined, { timeout: 5_000 });
  const afterCancel = await verify('edge');

  const closing = await open(page);
  const closeWindow = await verify('observe', closing);
  assertNative(closeWindow, desktop);
  await page.close({ runBeforeUnload: false });
  await waitFor(() => closing.exited, 'Closing the initiating Edge page left the native dialog process running', 7_000);
  report.closed = { requestClosed: closing.requestClosed, nativeExited: closing.exited, reason: closing.reason };
  assert.equal(closing.requestClosed, true, 'Edge page closure did not cancel the pending HTTP request');
  assert.equal(closing.reason, 'browser-request-closed');

  const appearedInFront = [selectedWindow, cancelledWindow, closeWindow].every(item => item.dialogForeground);
  report.foreground = {
    allThreeDialogs: appearedInFront,
    edgeAfterSelection: afterSelect.edgeForeground,
    edgeAfterCancel: afterCancel.edgeForeground,
  };
  assert(appearedInFront, 'At least one unowned native dialog opened behind Edge; do not enable this in the product');
  assert.equal(afterSelect.edgeForeground, true, 'Edge did not regain foreground after native selection');
  assert.equal(afterCancel.edgeForeground, true, 'Edge did not regain foreground after native cancellation');
  report.passed = true;
  console.log('PASS: real isolated Edge click, foreground, exact Unicode Windows path, cancellation, and initiating-page-close cleanup. Not an owned/modal dialog or a product acceptance test.');
} catch (error) {
  report.passed = false;
  report.failure = error.message;
  console.error('PROBE NOT PASSED:', error.message);
  process.exitCode = 1;
} finally {
  active?.stop('probe-finished');
  if (browser) await browser.close().catch(() => {});
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify(report, null, 2));
  await writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
  await rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

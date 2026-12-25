import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

assert.equal(process.platform, 'win32', 'Native product acceptance requires interactive Windows');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted', 'Native fixtures require an isolated GitHub-hosted profile');
assert(process.env.ORKEVA_BROWSER_TOOLS, 'ORKEVA_BROWSER_TOOLS must locate pinned Playwright Core');
assert.match(process.env.SystemRoot ?? '', /^[A-Z]:[\\/]/i);
const require = createRequire(path.join(process.env.ORKEVA_BROWSER_TOOLS, 'package.json'));
const { chromium } = require('playwright-core');
const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const verifier = fileURLToPath(new URL('./native-system-picker-verifier.ps1', import.meta.url));
const worktree = fileURLToPath(new URL('../../', import.meta.url));
const reportFile = process.argv[2] ?? path.join(tmpdir(), 'orkeva-native-picker-acceptance.json');
const runPowerShell = promisify(execFile);
const report = { scope: 'Production Orkeva, headed Microsoft Edge, real native Windows picker', observations: [] };
const upperDrive = value => value.replace(/^[a-z]:/i, drive => drive.toUpperCase());
const runnerHome = upperDrive(await realpath(homedir()));
assert.match(runnerHome, /^[A-Z]:\\[^\\]/, 'The Windows runner profile must be a local directory');
assert((await stat(runnerHome)).isDirectory(), 'The Windows runner profile does not resolve to a directory');
const scratch = upperDrive(await realpath(await mkdtemp(path.join(tmpdir(), 'ork-native-'))));
const data = path.join(scratch, 'data');
const projectName = '工作 Ω 根目录';
const inProjectFile = '项目内 β 文件.txt';
const outsideFile = 'outside 独立 fixture.txt';
const browserFile = 'browser upload fixture.txt';
const titleToken = 'OrkevaAcceptance ' + randomUUID();
const nativeRoute = '/api/workspace/native-picker';
const requests = [];
const pageErrors = [];
let browser, server, serverDone, serverError, firstFixture;
let serverOutput = '';

function nativeDiagnostic(httpStatus, value) {
  const diagnostic = { httpStatus };
  if (['capability', 'selected', 'cancelled', 'error'].includes(value?.status)) diagnostic.status = value.status;
  if (['platform', 'non-interactive', 'unavailable', 'not-selectable', 'unsupported-location', 'permission', 'busy'].includes(value?.reason)) diagnostic.reason = value.reason;
  if (typeof value?.available === 'boolean') diagnostic.available = value.available;
  return diagnostic;
}

async function observe(action, details = {}) {
  const { entry, alternateName, helper } = details;
  const { stdout } = await runPowerShell(powershell, ['-NoProfile', '-NonInteractive', '-NoLogo', '-STA', '-File', verifier], {
    env: {
      ...process.env, ORKEVA_ACCEPT_ACTION: action, ORKEVA_ACCEPT_EDGE_TITLE: titleToken,
      ORKEVA_ACCEPT_SERVER_PID: String(server?.pid ?? ''), ORKEVA_ACCEPT_HELPER_AFTER: String(Date.now()),
      ORKEVA_ACCEPT_ENTRY_NAME: entry ?? '', ORKEVA_ACCEPT_ENTRY_ALT: alternateName ?? '',
      ORKEVA_ACCEPT_FIXTURE_ROOT: firstFixture ?? '',
      ORKEVA_ACCEPT_HELPER_PID: String(helper?.helperPid ?? ''), ORKEVA_ACCEPT_HELPER_STARTED: helper?.helperStarted ?? '',
    },
    cwd: scratch, windowsHide: true, timeout: 35_000, maxBuffer: 128 * 1024, encoding: 'utf8',
  });
  const observation = JSON.parse(stdout);
  report.observations.push(observation);
  console.log('Windows observation:', JSON.stringify(observation));
  assert.equal(observation.status, 'ok', observation.reason ?? observation.status);
  return observation;
}

async function startServer() {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const url = 'http://127.0.0.1:' + port;
  server = spawn(process.execPath, [path.join(worktree, 'apps/server/dist/index.js')], {
    cwd: worktree, windowsHide: true,
    // Keep the real Shell profile. Overriding USERPROFILE/HOME can break known folders.
    env: { ...process.env, PORT: String(port), ORKEVA_DATA_DIR: data },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverDone = new Promise(resolve => {
    server.once('error', error => { serverError = error; resolve(); });
    server.once('exit', (code, signal) => { serverError = new Error('Built server exited: ' + (code ?? signal)); resolve(); });
  });
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', bytes => { serverOutput = (serverOutput + bytes.toString()).slice(-8_000); });
  }
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (serverError) throw serverError;
    const health = await fetch(url + '/api/health', { signal: AbortSignal.timeout(750) }).catch(() => undefined);
    if (health?.ok) { await health.body?.cancel(); return url; }
    await pause(50);
  }
  throw new Error('Built Orkeva server never became ready');
}

try {
  const desktop = await observe('desktop');
  assert(desktop.interactive && desktop.session > 0 && desktop.station === 'WinSta0' && desktop.desktop === desktop.inputDesktop);
  // The production picker starts at os.homedir(); only create a unique isolated
  // child in that real runner profile. Never replace or enumerate the profile.
  firstFixture = await mkdtemp(path.join(runnerHome, '000 Orkeva 项目 Ω 选择 '));
  const firstPath = upperDrive(await realpath(firstFixture));
  assert.equal(path.dirname(firstPath), runnerHome, 'The folder fixture did not resolve directly under the runner profile');
  const firstName = path.basename(firstPath);
  const project = path.join(firstPath, projectName);
  await Promise.all([mkdir(project), mkdir(data)]);
  await Promise.all([
    writeFile(path.join(data, 'settings.json'), JSON.stringify({ filePickerProvider: 'system', locale: 'en-US' })),
    writeFile(path.join(project, inProjectFile), 'registered workspace reference'),
    writeFile(path.join(firstPath, outsideFile), 'isolated sibling fixture'),
    writeFile(path.join(scratch, browserFile), 'browser-owned File fixture'),
  ]);
  const url = await startServer();
  browser = await chromium.launch({ channel: 'msedge', headless: false, timeout: 25_000 });
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1100, height: 750 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const route = new URL(request.url()).pathname;
    if (request.method() === 'POST' && route.startsWith('/api/')) requests.push({ route, body: request.postDataJSON() });
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const prefs = await page.request.get(url + '/api/settings');
  assert.equal((await prefs.json()).settings.filePickerProvider, 'system');
  const capability = await page.evaluate(async pathname => {
    const response = await fetch(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-orkeva-workspace-picker': '1' },
      body: JSON.stringify({ action: 'capability' }),
      signal: AbortSignal.timeout(18_000),
    });
    return { httpStatus: response.status, value: await response.json() };
  }, nativeRoute).catch(() => undefined);
  report.capability = capability ? nativeDiagnostic(capability.httpStatus, capability.value) : { state: 'no-response' };
  console.log('Native capability response:', JSON.stringify(report.capability));
  await page.evaluate(title => { document.title = title; }, titleToken);
  const appButton = name => page.getByRole('button', { name, exact: true });
  const add = appButton('Add local project');
  const form = page.getByRole('dialog', { name: 'Add local project', exact: true });
  const projectPath = form.getByLabel('Directory path', { exact: true });
  const draft = page.getByPlaceholder(/Describe your goal/);
  const interior = page.getByRole('dialog', { name: /^Select (folder|file)$/i });
  const nativePicks = () => requests.filter(r => r.route === nativeRoute && r.body.action === 'pick');
  const writes = () => requests.filter(r => r.route === '/api/projects').length;
  const countAppBrowse = () => requests.filter(r => r.route === '/api/workspace/picker' && r.body.action === 'browse').length;
  const verifyEdge = async () => {
    const outcome = await observe('edge');
    assert.equal(outcome.edgeSession, desktop.session);
    assert.equal(outcome.edgeForeground, true, 'Edge was not naturally foreground');
  };
  const isPick = request => new URL(request.url()).pathname === nativeRoute &&
    request.method() === 'POST' && request.postDataJSON()?.action === 'pick';
  const native = async (label, mode, action, trigger, entryOptions = {}) => {
    await verifyEdge();
    const previousPicks = nativePicks().length;
    const previousBrowses = countAppBrowse();
    await page.evaluate(() => {
      delete window.__orkevaAcceptanceClick;
      document.addEventListener('click', () => { window.__orkevaAcceptanceClick = Date.now(); }, { once: true, capture: true });
    });
    const ready = observe(action, { mode, ...entryOptions });
    // Drain independent waiters on any UI failure. An observer cannot outlive its timeout.
    void ready.catch(() => {});
    const request = page.waitForRequest(isPick, { timeout: 20_000 });
    void request.catch(() => {});
    const response = page.waitForResponse(r => isPick(r.request()), { timeout: 30_000 }).then(async value => {
      const body = await value.json().catch(() => undefined);
      const safe = nativeDiagnostic(value.status(), body);
      console.log('Native picker HTTP response:', JSON.stringify({ case: label, ...safe }));
      return { body, safe };
    });
    void response.catch(() => {});
    await trigger.click();
    const click = await page.evaluate(() => window.__orkevaAcceptanceClick);
    assert.equal(typeof click, 'number');
    const handle = await request;
    assert.equal(handle.postDataJSON().mode, mode);
    assert.equal(await interior.count(), 0, 'System opened an Orkeva picker instead of going straight to Windows');
    let observed;
    try { observed = await ready; }
    catch (error) {
      const nativeResponse = await Promise.race([
        response.then(result => result.safe, () => ({ state: 'no-response' })),
        pause(750).then(() => ({ state: 'still-pending' })),
      ]);
      report.observations.push({ case: label, state: 'observer-failed', nativeResponse });
      console.error('Native observer failed:', JSON.stringify({ case: label, nativeResponse }));
      throw error;
    }
    assert.equal(observed.nativeVisible, true);
    assert.equal(observed.nativeClass, '#32770');
    assert.equal(observed.nativeSession, desktop.session);
    assert.equal(observed.dialogForeground, true);
    assert.equal(observed.owner, 'none');
    const result = action === 'observe' ? undefined : (await response).body;
    if (action !== 'observe') {
      assert(result, 'The native route returned no JSON response');
      await verifyEdge();
    }
    assert.equal(nativePicks().length, previousPicks + 1, 'one click opened more than one native chooser');
    assert.equal(countAppBrowse(), previousBrowses, 'native chooser also opened an in-app directory browser');
    report.observations.push({
      case: label, result: result?.status ?? 'dialog-open',
      clickToObservedForegroundUpperBoundMs: Math.max(0, observed.confirmedForegroundAtMs - click),
    });
    return { result, observed, body: handle.postDataJSON() };
  };

  const keepDraft = 'Keep this native-picker draft ';
  await draft.fill(keepDraft);
  await appButton('Select project').click();
  const newFromComposer = page.getByRole('dialog', { name: 'Select project', exact: true })
    .getByRole('button', { name: 'New project', exact: true });
  const cancelled = await native('composer directory cancel', 'directory', 'cancel', newFromComposer);
  assert.deepEqual(cancelled.result, { status: 'cancelled' });
  assert.equal(await form.count(), 0);
  assert.equal(await draft.inputValue(), keepDraft);
  assert.equal(writes(), 0);
  assert.equal(await page.getByText(/System path picker unavailable|Could not choose|cannot be selected/i).count(), 0);

  const first = await native('sidebar directory select', 'directory', 'select', add, { entry: firstName });
  assert.deepEqual(first.result, { status: 'selected', kind: 'directory', path: path.dirname(project) });
  await projectPath.waitFor();
  assert.equal(await projectPath.inputValue(), path.dirname(project));
  assert.equal(writes(), 0, 'native selection registered a project without Create');
  const formName = form.getByLabel('Display name', { exact: true });
  await formName.fill('Native project fixture');
  const reselect = form.getByRole('button', { name: 'Choose folder…', exact: true });
  const second = await native('project form directory reselect', 'directory', 'select', reselect, { entry: projectName });
  assert.equal(second.body.initialPath, path.dirname(project));
  assert.deepEqual(second.result, { status: 'selected', kind: 'directory', path: project });
  assert.equal(await projectPath.inputValue(), project);
  assert.equal(await formName.inputValue(), 'Native project fixture');
  assert.equal(await draft.inputValue(), keepDraft);
  assert.equal(writes(), 0);
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await form.waitFor({ state: 'hidden' });
  assert.equal(await draft.inputValue(), keepDraft);
  assert.equal(writes(), 0, 'canceling registration wrote a project');

  // Sidebar Create intentionally navigates to another project-keyed composer.
  // Composer-scoped Create instead changes its active project without remounting the draft.
  await appButton('Select project').click();
  const scoped = await native('composer directory select', 'directory', 'select', newFromComposer, { entry: firstName });
  assert.deepEqual(scoped.result, { status: 'selected', kind: 'directory', path: path.dirname(project) });
  await projectPath.waitFor();
  assert.equal(await projectPath.inputValue(), path.dirname(project));
  await formName.fill('Native project fixture');
  const scopedReselect = await native('composer project form directory reselect', 'directory', 'select', reselect, { entry: projectName });
  assert.equal(scopedReselect.body.initialPath, path.dirname(project));
  assert.deepEqual(scopedReselect.result, { status: 'selected', kind: 'directory', path: project });
  assert.equal(await projectPath.inputValue(), project);
  assert.equal(await formName.inputValue(), 'Native project fixture');
  assert.equal(await draft.inputValue(), keepDraft);
  assert.equal(writes(), 0);
  const createdPromise = page.waitForResponse(response => new URL(response.url()).pathname === '/api/projects'
    && response.request().method() === 'POST' && response.ok());
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  const created = await (await createdPromise).json();
  assert.equal(created.disposition, 'created');
  assert.equal(created.requestedPath, project);
  assert.equal(created.resolvedPath, project);
  assert.equal(created.project.repoPath, project);
  await form.waitFor({ state: 'hidden' });
  await appButton('Select project').getByText('Native project fixture', { exact: true }).waitFor();
  assert.equal(writes(), 1);
  assert.equal(await draft.inputValue(), keepDraft);

  const openMentions = async () => {
    await draft.press('End');
    await draft.press('@');
    const browse = appButton('Browse project files…');
    await browse.waitFor();
    return browse;
  };
  const selectedFile = await native('scoped project-file select', 'file', 'select', await openMentions(), { entry: inProjectFile, alternateName: path.parse(inProjectFile).name });
  assert.equal(selectedFile.body.projectId, created.project.id);
  assert.deepEqual(selectedFile.result, { status: 'selected', kind: 'file', relativePath: inProjectFile });
  await appButton(inProjectFile).waitFor();
  assert.equal(await draft.inputValue(), keepDraft);
  const rejected = await native('out-of-project file rejection', 'file', 'select-parent-fixture', await openMentions(), {
    entry: outsideFile, alternateName: path.parse(outsideFile).name,
  });
  assert.equal(rejected.body.projectId, created.project.id);
  assert.equal(rejected.result.status, 'error');
  assert(['not-selectable', 'unsupported-location', 'permission'].includes(rejected.result.reason));
  assert(!('path' in rejected.result) && !('relativePath' in rejected.result), 'rejected file path leaked into the response');
  await page.getByText(/cannot be selected here|location is not supported|Access to this location was denied/i).waitFor();
  assert.equal(await appButton(outsideFile).count(), 0);
  assert.equal(await appButton(inProjectFile).count(), 1);
  assert.equal(await interior.count(), 0, 'invalid native result opened a second chooser');
  assert.equal(await draft.inputValue(), keepDraft);

  const beforeFile = nativePicks().length;
  await appButton('Add items').click();
  const [browserChooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByText('Add file', { exact: true }).click()]);
  await browserChooser.setFiles(path.join(scratch, browserFile));
  await appButton(browserFile).waitFor();
  assert.equal(nativePicks().length, beforeFile, 'System browser byte import was rerouted to a host path picker');

  const active = await native('pending native dialog before page close', 'directory', 'observe', add);
  await page.close({ runBeforeUnload: false });
  const gone = await observe('exited', { helper: active.observed });
  assert.equal(gone.nativeExited, true, 'Closing the browser page left its exact native picker process running');
  assert.equal(writes(), 1);
  assert.equal(requests.filter(r => r.route === '/api/tasks').length, 0, 'using the picker submitted a task');
  assert.deepEqual(pageErrors, []);
  report.passed = true;
  console.log('PASS: production Orkeva in headed Edge used genuine unowned Windows dialogs; verified directory selection/cancel/reselect, scoped file result, cancel/close cleanup, and browser-owned byte import.');
} catch (error) {
  report.passed = false;
  report.failure = error.message;
  process.exitCode = 1;
  console.error(serverOutput, error);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) { server.kill(); await serverDone; }
  try {
    await writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
  } finally {
    const cleanup = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
    // Only remove the directories allocated by this invocation.
    await Promise.all([rm(scratch, cleanup), ...(firstFixture ? [rm(firstFixture, cleanup)] : [])]);
  }
}

import { exerciseReducedMotion } from './reduced-motion-browser.mjs';
import { exerciseStoragePathLayout } from './storage-path-layout-browser.mjs';
import { exerciseTaskMoveReceipts } from './task-move-receipt-browser.mjs';
import { exerciseComposerSendShortcut } from './composer-send-shortcut-browser.mjs';
import { exerciseShortcutContrast } from './shortcut-contrast-browser.mjs';
import { exerciseModelBrowserLayout } from './model-browser-layout-browser.mjs';
import { exerciseWelcomeProjectWorkspace } from './welcome-project-workspace-browser.mjs';
import { exerciseBrowserCaptureFix } from './browser-capture-fix.mjs';
import { exerciseBrowserWorkbenchViewport } from './browser-workbench-viewport-browser.mjs';
import { exerciseBrowserPreviewRapidPan } from './browser-preview-rapid-pan-browser.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { exerciseComponentAccessibility } from './component-accessibility-browser.mjs';
import { exerciseNodeComposerHistory } from './node-composer-history-browser.mjs';
import { exerciseNodeConfigRunGuard } from './node-config-run-guard-browser.mjs';
import { exerciseNodeConfigReceipts } from './node-config-receipts-browser.mjs';
import { exerciseCanvasEditing } from './canvas-editing-browser.mjs';
import { exerciseEdgeControlSemantics } from './edge-control-semantics-browser.mjs';
import { exerciseNodeConfigFields } from './node-config-fields-browser.mjs';
import { exerciseCutEdgeOwnership } from './cut-edge-ownership-browser.mjs';
import { exerciseExplicitAutoLayoutEntries } from './explicit-auto-layout-browser.mjs';
import { exerciseGuardConsentOwnership } from './guard-consent-ownership-browser.mjs';
import { exerciseCanvasNodeNames } from './canvas-node-names-browser.mjs';
import { exerciseCanvasDropContract } from './canvas-drop-contract-browser.mjs';
import { exerciseCheckpointRestoreOwnership } from './checkpoint-restore-ownership-browser.mjs';
import { exerciseCanvasNodeKeyboardBoundary, exerciseCanvasToolRunActivation } from './canvas-node-keyboard-boundary-browser.mjs';
import { exerciseEdgeKeyboardInspection } from './edge-keyboard-inspection-browser.mjs';
import { exerciseInspectorViewportFit } from './inspector-viewport-fit-browser.mjs';
import { exerciseInspectorNavigationSwitch } from './inspector-navigation-switch-browser.mjs';
import { exerciseHttpResponseState } from './http-response-state-browser.mjs';
import { exerciseToolWorkbenchReading } from './tool-workbench-reading-browser.mjs';
import { exerciseToolWorkbenchRunOwnership } from './tool-workbench-run-ownership-browser.mjs';
import { exerciseWorkbenchControlSemantics } from './workbench-control-semantics-browser.mjs';
import { exerciseDatabaseObservation } from './database-observation-browser.mjs';
import { exerciseCanvasPortOwnership } from './canvas-port-ownership-browser.mjs';
import { exerciseToolWorkbenchStdinOwnership, exerciseToolWorkbenchFixOwnership } from './tool-workbench-ownership-browser.mjs';
import { exerciseNetworkFieldOwnership } from './network-field-ownership-browser.mjs';
import { exerciseSettingsReadRecovery } from './settings-read-recovery-browser.mjs';
import { exerciseSettingsNumeric } from './settings-numeric-browser.mjs';
import { exerciseCanvasGuardrailDrafts } from './canvas-guardrail-drafts-browser.mjs';
import { exerciseComposerAttachmentCapacity } from './composer-attachment-capacity-browser.mjs';
import { exerciseAttachmentProvenance } from './attachment-provenance-browser.mjs';
import { exerciseAttachmentSourceDisclosure } from './attachment-source-disclosure-browser.mjs';
import { exerciseWelcomeSubmitOwnership } from './welcome-submit-ownership-browser.mjs';
import { exerciseComposerDraftOwner } from './composer-draft-owner-browser.mjs';
import { exerciseChatStopVisit, exerciseChatStopReceipts } from './chat-stop-visit-browser.mjs';
import { exerciseOrdinarySendReceipt } from './ordinary-send-receipt-browser.mjs';
import { exerciseLastTaskStartup } from './last-task-startup-browser.mjs';
import { exerciseSidebarRenameReceipts } from './sidebar-rename-receipt-browser.mjs';
import { exerciseSidebarVisibility } from './sidebar-visibility-browser.mjs';
import { exerciseTaskActions } from './task-actions-browser.mjs';
import { exerciseTaskSelectionAndProjectRetry } from './task-activation-project-loading-browser.mjs';
import { exerciseActiveTaskProject } from './active-task-project-browser.mjs';
import { exerciseTitlebarProjectRetry } from './titlebar-project-retry-browser.mjs';
import { exerciseTaskReadRecovery } from './task-read-recovery-browser.mjs';
import { exerciseSearchProjectReadRecovery } from './search-project-read-browser.mjs';
import { exerciseSearchTaskProjects } from './search-task-project-browser.mjs';
import { exerciseNewCanvasOwnership } from './new-canvas-ownership-browser.mjs';
import { exerciseDirectToolReturnSurface } from './direct-tool-return-surface-browser.mjs';
import { exerciseWelcomeToolOwnership } from './welcome-tool-ownership-browser.mjs';
import { exerciseEditorUri } from './editor-uri-browser.mjs';
import { exerciseProjectSettingsOwnership } from './project-settings-ownership-browser.mjs';
import { exerciseFilePreviewReading } from './file-preview-reading-browser.mjs';
import { exerciseFilePreviewRetry } from './file-preview-retry-browser.mjs';
import { exerciseNetworkProbeOwnership } from './network-probe-ownership-browser.mjs';
import { exerciseConversationDisclosure } from './conversation-disclosure-browser.mjs';
import { exerciseDecisionCurrentVisit, exerciseDecisionVisitIsolation } from './decision-visit-browser.mjs';
import { exerciseNodeFooterTargets } from './node-inspector-actions-browser.mjs';
import { exerciseArchivedInspectorActions } from './archived-inspector-actions-browser.mjs';
import { exerciseArtifactDecisionTargets, exerciseArtifactRevisions, exerciseArtifactEditorOwnership, exerciseArtifactHttpAcknowledgement, exerciseArtifactCanvasActionFeedback } from './artifact-decision-browser.mjs';
import { exerciseConversationHistoryConfirmation } from './conversation-history-confirmation-browser.mjs';
import { exerciseChatInstanceConflict } from './chat-instance-conflict-browser.mjs';
import { exerciseHistoryEditOwnership } from './history-edit-ownership-browser.mjs';
import { exerciseMarkdownReading } from './markdown-reading-browser.mjs';
import { exerciseMarkdownOrderedLists } from './markdown-ordered-lists-browser.mjs';
import { exerciseMarkdownFences } from './markdown-fences-browser.mjs';
import { exerciseMarkdownTable } from './markdown-table-browser.mjs';
import { exerciseConversationComposerFit } from './conversation-composer-fit-browser.mjs';
import { exerciseConversationActionTargets, exerciseConversationCodeFences } from './conversation-action-targets-browser.mjs';
import { exerciseMcpSettingsRebase } from './mcp-settings-rebase-browser.mjs';
import { exerciseMcpRemovalTargets } from './mcp-removal-browser.mjs';
import { exerciseMcpCatalogOwnership } from './mcp-catalog-ownership-browser.mjs';
import { exerciseStorageOwnership } from './storage-ownership-browser.mjs';
import { exerciseComposerPopovers } from './composer-popovers-browser.mjs';
import { exerciseDraftAttachmentActions, exerciseMoveDestinationActions, exerciseModelEmptyActions } from './business-action-composition-browser.mjs';
import { exerciseComposerFileSearch } from './composer-file-search-browser.mjs';
import { exerciseShortcutAlternatePaint } from './shortcut-alternate-paint-browser.mjs';
import { exerciseShortcutGestureLabels } from './shortcut-gesture-label-browser.mjs';
import { exerciseSlashSuggestions } from './slash-suggestions-browser.mjs';
import { exerciseVisibleIconActions } from './visible-icon-action-browser.mjs';
import { exerciseTooltipHitTesting } from './tooltip-hit-testing-browser.mjs';
import { exerciseSearchEverywhere, exerciseShortSearchEverywhere, exerciseSearchCommandEligibility } from './search-everywhere-browser.mjs';
import { exerciseMacroDraftSaveOwnership } from './macro-draft-save-browser.mjs';
import { exerciseMacroRecordingOwner } from './macro-recording-owner-browser.mjs';
import { exerciseMacroRecordingPreview } from './macro-recording-preview-browser.mjs';
import { exerciseMacroIdentityAndReset } from './macro-identity-reset-browser.mjs';
import { exerciseNativeButtonActivation } from './native-button-activation-browser.mjs';
import { exerciseKeybindingNativeActivation, exerciseSharedSwitchActivation } from './keybinding-native-activation-browser.mjs';
import { exercisePassiveModifiers } from './passive-modifier-browser.mjs';
import { exerciseEditorNativeKeys } from './editor-native-keys-browser.mjs';
import { exerciseKeybindingCaptureSave } from './keybinding-capture-save-browser.mjs';
import { exerciseKeymapSheetOwner } from './keymap-sheet-owner-browser.mjs';
import { exerciseKeymapSettingsIntent } from './keymap-settings-intent-browser.mjs';
import { exerciseKeymapPlatformRoundtrip } from './keymap-platform-roundtrip-browser.mjs';
import { exerciseShortcutChordRoundtrip } from './shortcut-chord-roundtrip-browser.mjs';
import { exerciseShortcutEscapeContinuation } from './shortcut-escape-continuation-browser.mjs';
import { exerciseShortcutConflictTruthfulness } from './shortcut-conflict-truthfulness-browser.mjs';
import { exerciseShortcutExclusiveScope } from './shortcut-exclusive-scope-browser.mjs';
import { exercisePhysicalEditorKeyboard } from './keybinding-physical-editor-browser.mjs';
import { exerciseSidebarActionNames, exerciseSidebarMenuAnchors } from './sidebar-menu-anchors-browser.mjs';
import { exerciseKeybindingMenuAnchors } from './keybinding-menu-anchor-browser.mjs';
import { exerciseModelSelectAnchor, exerciseSelectAnchor } from './select-anchor-browser.mjs';
import { exerciseRoleModelRecovery } from './role-model-recovery-browser.mjs';
import { exerciseAssistantRoutingIntents } from './assistant-routing-intents-browser.mjs';
import { exerciseDetachedProviderRate, exerciseProviderGeneralPricingIsolation, exerciseProviderRate } from './provider-rate-browser.mjs';
import { exerciseProviderEditorDraft, exerciseProviderEditorLabels, exerciseProviderEditorNestedDraft, exerciseProviderEditorRawValidation, exerciseProviderEditorLifetime, exerciseProviderPasswordTargets } from './provider-editor-save-browser.mjs';
import { exerciseModelPricing, exerciseModelPricingDraftParking, exerciseModelPricingRecovery, exerciseModelPricingResetTargets, exerciseModelPricingTouch } from './model-pricing-browser.mjs';
import { exerciseProviderModelActions } from './provider-model-actions-browser.mjs';
import { exerciseProviderDiscoveryOwnership } from './provider-discovery-ownership-browser.mjs';
import { exerciseProviderResourceLoading } from './provider-resource-loading-browser.mjs';
import { exerciseProviderTemplateActions } from './provider-template-actions-browser.mjs';
import { exerciseProviderEnabledOwnership } from './provider-enabled-ownership-browser.mjs';
import { exerciseProviderDeleteOwnership } from './provider-delete-ownership-browser.mjs';
import { exerciseModelCurrency } from './model-currency-browser.mjs';
import { exerciseDialogTabVisibility } from './dialog-tab-visibility-browser.mjs';
import { exercisePlanningRecovery, exerciseWorkingTreeReadiness } from './canvas-readiness-browser.mjs';
import { exerciseGraphlessWorkbenchActions, exerciseSettingsCloseScope } from './workbench-shortcut-scopes-browser.mjs';
import { exerciseAssistantReadingPlacement } from './assistant-reading-placement-browser.mjs';
import { exerciseAssistantDrawerFocus } from './assistant-drawer-focus-browser.mjs';
import { exerciseChangesDrawerLayout } from './changes-drawer-layout-browser.mjs';
import { exerciseChangesNodeNavigation } from './changes-node-navigation-browser.mjs';
import { exercisePaneSizing } from './pane-sizing-browser.mjs';
import { exerciseDocumentLocale } from './document-locale-browser.mjs';
import { exerciseFontScale } from './font-scale-browser.mjs';
import { exerciseSettingsSegmentedAccessibility } from './settings-segmented-accessibility-browser.mjs';
import { exerciseSelectionComponents } from './selection-components-browser.mjs';
import { exerciseTitleBarHitTargets } from './titlebar-hit-targets-browser.mjs';
import { exerciseNodeDeleteOwnership } from './node-delete-ownership-browser.mjs';
import { exerciseGraphCommandOwnership } from './graph-command-ownership-browser.mjs';
import { exerciseNumpadShortcutDecision } from './shortcut-numpad-decision-browser.mjs';
import { exerciseSettingsTransactions } from './settings-transaction-browser.mjs';
import { exerciseCreateFormPending } from './create-form-pending-browser.mjs';
import { exerciseProjectRegistrationDisposition } from './project-registration-disposition-browser.mjs';
import { exerciseNativeEditorForms } from './native-editor-form-browser.mjs';
import { exerciseTaskLifecycleOwnership } from './task-lifecycle-ownership-browser.mjs';
import { exerciseTitleBarRenameReceipt } from './titlebar-rename-receipt-browser.mjs';
import { exercisePickerEditableShortcut } from './picker-editable-shortcut-browser.mjs';
import { exercisePickerProviderStartup } from './picker-provider-startup-browser.mjs';
import { exerciseNativePickerOwnership, exercisePickerPlacesActions } from './picker-owned-surfaces-browser.mjs';
import { exerciseActionButtons } from './action-buttons-browser.mjs';
import { exerciseWorkspacePickerAffordances } from './workspace-picker-affordances.mjs';
import { exerciseWorkspacePickerShortcuts } from './workspace-picker-shortcuts.mjs';
import { exercisePickerSelectionState } from './picker-selection-state-browser.mjs';

const [checkout = '.', reportFile = 'workspace-picker-results.json', policy = 'gate'] = process.argv.slice(2);
const { ORKEVA_BROWSER_TOOLS, ORKEVA_BROWSER_EXECUTABLE } = process.env;
assert(ORKEVA_BROWSER_TOOLS, 'ORKEVA_BROWSER_TOOLS must identify the isolated installation of playwright-core');
assert(['gate', 'report'].includes(policy), 'Use gate (candidate) or report (baseline)');
const require = createRequire(path.join(path.resolve(ORKEVA_BROWSER_TOOLS), 'package.json'));
const { chromium } = require('playwright-core');
const pickerRoute = '/api/workspace/picker';
const folderCount = 12;
const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'ork-picker-')));
const home = path.join(scratch, 'home');
const data = path.join(scratch, 'data');
const serverEntry = path.resolve(checkout, 'apps/server/dist/index.js');
let browser, server, serverResult;
let logs = '';

function canonical(value) {
  return process.platform === 'win32' ? value.replace(/^[a-z]:/i, drive => drive.toUpperCase()) : value;
}

async function fixtures() {
  const cache = path.join(data, 'cache');
  await Promise.all([mkdir(home), mkdir(cache, { recursive: true })]);
  // This filesystem/browser smoke needs no external catalog or connected providers.
  // Seed the application's supported fresh cache before the real server boots.
  await Promise.all([
    writeFile(path.join(cache, 'models-catalog.json'), JSON.stringify({ syncedAt: Date.now(), providerCount: 0, models: [] })),
    writeFile(path.join(data, 'settings.json'), JSON.stringify({
      filePickerProvider: 'orkeva', locale: 'en-US',
      network: { proxyMode: 'manual', proxyUrl: 'http://127.0.0.1:1', noProxy: '127.0.0.1' },
    })),
  ]);
  let current = canonical(home);
  const visits = [];
  for (let i = 0; i <= folderCount; i++) {
    const entry = i === folderCount ? '00 ready 项目' : '00 step ' + String(i + 1).padStart(2, '0');
    const next = path.join(current, entry);
    await Promise.all([
      mkdir(next),
      mkdir(path.join(current, '.hidden row')),
      writeFile(path.join(current, 'ordinary file.txt'), 'not a folder'),
      ...Array.from({ length: 20 }, (_, n) => mkdir(path.join(current, 'folder ' + (101 + n)))),
    ]);
    visits.push({ dir: current, visible: next });
    current = next;
  }
  const old = path.join(home, 'race old');
  const latest = path.join(home, 'race latest');
  await Promise.all([
    mkdir(path.join(old, 'older response only'), { recursive: true }),
    mkdir(path.join(latest, 'latest response only'), { recursive: true }),
  ]);
  return { visits, old, latest };
}

async function unusedPort() {
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  return port;
}

async function startServer() {
  const port = await unusedPort();
  const url = 'http://127.0.0.1:' + port;
  const start = performance.now();
  let exited, startupError;
  server = spawn(process.execPath, [serverEntry], {
    cwd: path.resolve(checkout),
    env: { ...process.env, ORKEVA_DATA_DIR: data, HOME: home, USERPROFILE: home, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  serverResult = new Promise(resolve => {
    server.once('error', error => { startupError = error; resolve(); });
    server.once('exit', (code, signal) => { exited = String(code ?? signal); resolve(); });
  });
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', bytes => { logs = (logs + bytes.toString()).slice(-10_000); });
  }
  while (performance.now() - start < 20_000) {
    if (startupError || exited !== undefined) throw startupError ?? new Error('Orkeva exited: ' + exited);
    const health = await fetch(url + '/api/health', { signal: AbortSignal.timeout(750) }).catch(() => undefined);
    if (health?.ok) {
      await health.body?.cancel();
      return { url, serverStartupMs: Math.round(performance.now() - start) };
    }
    await pause(25);
  }
  throw new Error('Built Orkeva did not become ready');
}

// Measure from the actual browser input event through a painted, actionable row.
// Do not include Playwright actionability/polling latency or use network response time as a proxy.
async function timeVisibleRow(page, action, eventType, expectedPath) {
  await page.evaluate(({ eventType, expectedPath }) => {
    delete window.__orkevaPickerTiming;
    document.addEventListener(eventType, () => {
      const start = performance.now();
      const observer = new MutationObserver(check);
      function check() {
        const row = [...document.querySelectorAll('[role=option]')].find(el => el.title === expectedPath);
        if (!row || row.closest('[aria-busy=true]') || row.getClientRects().length === 0) return;
        observer.disconnect();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (row.isConnected && !row.closest('[aria-busy=true]')) {
            window.__orkevaPickerTiming = { ms: Math.round(performance.now() - start) };
          }
        }));
      }
      observer.observe(document.body, { attributes: true, childList: true, subtree: true });
      check();
    }, { capture: true, once: true });
  }, { eventType, expectedPath });
  await action();
  const result = await page.waitForFunction(() => window.__orkevaPickerTiming);
  return (await result.jsonValue()).ms;
}

try {
  const { visits, old, latest } = await fixtures();
  const browserOptions = ORKEVA_BROWSER_EXECUTABLE
    ? { executablePath: ORKEVA_BROWSER_EXECUTABLE, args: process.platform === 'linux' ? ['--no-sandbox'] : [] }
    : { channel: 'msedge' };
  browser = await chromium.launch(browserOptions);
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(20_000);
  const requests = [];
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST') requests.push({ route: new URL(request.url()).pathname, body: request.postDataJSON() });
  });
  const { url, serverStartupMs } = await startServer();
  await page.context().route('**/*', route => new URL(route.request().url()).origin === url
    ? route.continue() : route.abort('blockedbyclient'));
  await page.context().routeWebSocket('**/*', socket => new URL(socket.url()).origin === url.replace(/^http:/, 'ws:')
    ? socket.connectToServer() : socket.close());
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const add = page.getByRole('button', { name: 'Add local project', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Select folder', exact: true });
  const row = name => dialog.getByRole('option', { name, exact: true });
  const choose = dialog.getByRole('button', { name: 'Select folder', exact: true });
  const projectPath = page.getByLabel('Directory path', { exact: true });
  const firstPickerMs = await timeVisibleRow(page, () => add.click(), 'click', visits[0].visible);
  assert.equal(await projectPath.count(), 0, 'project form appeared before confirmation');
  assert.equal(await row('ordinary file.txt').count(), 0, 'file appeared in the directory chooser');
  assert.equal(await row('.hidden row').count(), 0, 'hidden directory appeared without opting in');

  const location = dialog.getByRole('textbox', { name: 'Location', exact: true });
  const modern = await location.isVisible();
  if (policy === 'gate') assert(modern, 'candidate must have a directly editable address');
  // Base and candidate start the clock on their actual navigation gesture.
  const navigationGesture = modern ? 'click' : 'dblclick';
  const navigationMs = [];
  for (let index = 1; index < visits.length; index++) {
    const { dir, visible } = visits[index];
    const enter = row(path.basename(dir));
    navigationMs.push(await timeVisibleRow(page, () => enter[navigationGesture](), navigationGesture, visible));
    assert.equal(await row(path.basename(visible)).count(), 1);
  }
  const browses = requests.filter(request => request.route === pickerRoute && request.body.action === 'browse');
  assert.deepEqual(browses.map(request => request.body.path),
    [undefined, ...visits.slice(1).map(visit => visit.dir)], 'timed visits must be one real browse for each previously unseen path');

  const sorted = [...navigationMs].sort((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(sorted.length * p) - 1];
  const timing = {
    platform: process.platform, browser: browser.version(), serverStartupMs, firstPickerMs, navigationGesture, navigationMs,
    navigationP50Ms: percentile(0.5), navigationP95Ms: percentile(0.95), navigationMaxMs: sorted.at(-1),
  };
  console.log(JSON.stringify(timing, null, 2));
  await writeFile(reportFile, JSON.stringify(timing, null, 2) + '\n');

  // An invalid path is reported but cannot select the directory still visible behind it.
  const editLocation = async target => {
    if (!(await location.isVisible())) await dialog.getByRole('button', { name: 'Edit location', exact: true }).click();
    await location.fill(target);
    await location.press('Enter');
  };
  await editLocation(path.join(home, 'does not exist'));
  await dialog.getByRole('alert').getByText('This location no longer exists.', { exact: true }).waitFor();
  assert(await choose.isDisabled(), 'invalid address could select the previous listing');

  // Preserve a real server result but delay forwarding it, then navigate elsewhere.
  // Only this race simulation is routed; timing above used untouched browser networking.
  const oldReady = Promise.withResolvers();
  const releaseOld = Promise.withResolvers();
  const oldDone = Promise.withResolvers();
  await page.route(url + pickerRoute, async route => {
    const body = route.request().postDataJSON();
    if (body?.action !== 'browse' || body.path !== canonical(old)) return route.continue();
    try {
      const response = await route.fetch();
      const data = await response.json();
      if (!response.ok() || data.status !== 'listing') throw new Error('older browse did not reach real filesystem');
      oldReady.resolve();
      await releaseOld.promise;
      await route.fulfill({ response }).catch(() => {}); // An aborted older request may already be detached.
    } catch (error) {
      oldReady.reject(error);
    } finally {
      oldDone.resolve();
    }
  });
  try {
    await editLocation(canonical(old));
    const deadline = new AbortController();
    try {
      await Promise.race([
        oldReady.promise,
        pause(20_000, undefined, { signal: deadline.signal }).then(() => { throw new Error('older browse never reached server'); }),
      ]);
    } finally { deadline.abort(); }
    assert(await choose.isDisabled(), 'pending address could select the previous listing');
    if (modern) {
      assert.equal(await row(path.basename(visits.at(-1).visible)).count(), 0, 'pending navigation still exposes previous rows');
    }
    await editLocation(canonical(latest));
    await row('latest response only').waitFor();
  } finally { releaseOld.resolve(); }
  await oldDone.promise;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await row('older response only').count(), 0, 'older browse replaced a newer result');
  await row('latest response only').waitFor();
  await choose.click();
  await projectPath.waitFor();
  assert.equal(await projectPath.inputValue(), canonical(latest));
  assert.equal(requests.filter(request => request.route === '/api/projects').length, 0, 'choosing a directory created a project');
  assert.deepEqual(pageErrors, []);
  if (policy === 'gate') {
    await exerciseWorkspacePickerShortcuts(page, { visits, requests });
    await exerciseWorkspacePickerAffordances(page, { url, visits, requests });
    for (const locale of ['en-US', 'zh-CN']) {
      for (const scenario of ['selection', 'pagination', 'retry', 'cursor', 'folder-cursor']) {
        await exercisePickerSelectionState(browser, { url }, { locale, scenario });
      }
    }

    // System host paths and browser-backed file inputs are different. Native
    // Windows paths are asserted separately by the headed Windows acceptance.
    const systemSetting = await page.request.patch(url + '/api/settings', { data: { filePickerProvider: 'system' } });
    assert(systemSetting.ok(), await systemSetting.text());
    await page.reload({ waitUntil: 'domcontentloaded' });
    const addItems = page.getByRole('button', { name: 'Add items', exact: true });
    await addItems.waitFor(); // Composer mounts only once persisted settings have loaded.
    if (process.platform !== 'win32') {
      await add.click();
      await page.getByText('System path picker unavailable. Select Orkeva in Settings.', { exact: true }).waitFor();
      assert.equal(await dialog.count(), 0, 'unsupported System path selection silently fell back');
      assert.equal(await projectPath.count(), 0, 'unsupported System path selection opened a project form');
    }
    // Playwright intercepts the browser-owned file dialog request; it does not
    // assert how the operating-system dialog itself renders.
    await addItems.click();
    const [nativeChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByText('Add file', { exact: true }).click(),
    ]);
    assert.equal(await dialog.count(), 0, 'System file attachment opened the Orkeva picker');
    await nativeChooser.setFiles(path.join(home, 'ordinary file.txt'));
    await page.getByText('ordinary file.txt', { exact: true }).waitFor();
    await exerciseActionButtons(page, { url, projectRoot: latest, requests });
    await exerciseTooltipHitTesting(browser, { url });
    await exerciseComponentAccessibility(browser, { url, projectRoot: latest, alternateProjectRoot: old });
    await exercisePickerEditableShortcut(page, { url, requests });
    for (const locale of ['en-US', 'zh-CN']) {
      for (const scenario of ['system', 'orkeva', 'retry', 'sparse-retry', 'cancel', 'browser-ready', 'browser-delayed']) {
        await exercisePickerProviderStartup(browser, { url }, { locale, scenario });
      }
    }
    for (const locale of ['en-US', 'zh-CN']) {
      await exerciseNativePickerOwnership(browser, { url }, locale);
      await exercisePickerPlacesActions(browser, { url }, locale);
    }
    await exerciseNativeEditorForms(page, { url });
    for (const locale of ['en-US', 'zh-CN']) await exerciseProjectRegistrationDisposition(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) {
      for (const scenario of ['archive', 'rename', 'rename-retry', 'delete', 'remove-project']) {
        await exerciseTaskLifecycleOwnership(browser, { url, projectRoot: latest }, locale, scenario);
      }
    }
    for (const locale of ['en-US', 'zh-CN']) await exerciseTitleBarRenameReceipt(browser, { url, projectRoot: latest }, { locale });
    await exerciseSettingsTransactions(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) await exerciseSettingsReadRecovery(browser, { url }, locale);
    await exerciseSearchEverywhere(browser, { url });
    await exerciseMacroRecordingOwner(browser, { url });
    await exerciseMacroRecordingPreview(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) {
      await exerciseMacroDraftSaveOwnership(browser, { url }, locale);
      for (const scenario of ['settings', 'panel', 'search', 'search-id', 'reset']) {
        await exerciseMacroIdentityAndReset(browser, { url }, locale, scenario);
      }
    }
    await exerciseSearchCommandEligibility(browser, { url });
    await exerciseCanvasEditing(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) await exerciseNodeConfigReceipts(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseNodeConfigRunGuard(browser, { url }, locale);
    await exerciseEdgeControlSemantics(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) await exerciseNodeConfigFields(browser, { url, projectRoot: latest }, { locale });
    await exerciseCutEdgeOwnership(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) await exerciseGuardConsentOwnership(browser, { url, projectRoot: latest }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseExplicitAutoLayoutEntries(browser, { url, projectRoot: latest }, locale);
    await exerciseNodeFooterTargets(browser, { url, projectRoot: latest });
    await exerciseArchivedInspectorActions(browser, { url, projectRoot: latest });
    await exerciseArtifactDecisionTargets(browser, { url, projectRoot: latest });
    await exerciseArtifactDecisionTargets(browser, { url, projectRoot: latest }, { locale: 'zh-CN' });
    await exerciseArtifactRevisions(browser, { url, projectRoot: latest });
    await exerciseArtifactEditorOwnership(browser, { url, projectRoot: latest });
    await exerciseArtifactHttpAcknowledgement(browser, { url, projectRoot: latest });
    await exerciseArtifactCanvasActionFeedback(browser, { url, projectRoot: latest });
    await exerciseDecisionCurrentVisit(browser, { url, projectRoot: latest });
    await exerciseDecisionCurrentVisit(browser, { url, projectRoot: latest }, { locale: 'zh-CN' });
    await exerciseDecisionVisitIsolation(browser, { url, projectRoot: latest });
    await exerciseCanvasNodeKeyboardBoundary(browser, { url, projectRoot: latest });
    await exerciseEdgeKeyboardInspection(browser, { url, projectRoot: latest });
    await exerciseInspectorViewportFit(browser, { url, projectRoot: latest });
    // Only this scenario requires native scrolling to animate independently
    // of media emulation. Keep the primary browser's original host behavior.
    const motionBrowser = await chromium.launch({
      ...browserOptions, args: [...(browserOptions.args ?? []), '--enable-smooth-scrolling'],
    });
    try {
      for (const locale of ['en-US', 'zh-CN']) await exerciseReducedMotion(motionBrowser, { url, projectRoot: latest }, locale);
    } finally { await motionBrowser.close(); }
    await exerciseInspectorNavigationSwitch(browser, { url, projectRoot: latest });
    await exerciseCanvasToolRunActivation(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) await exerciseCanvasNodeNames(browser, { url, projectRoot: latest }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseCanvasDropContract(browser, { url, projectRoot: latest }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseCheckpointRestoreOwnership(browser, { url, projectRoot: latest }, locale);
    await exerciseToolWorkbenchStdinOwnership(browser, { url, projectRoot: latest });
    await exerciseToolWorkbenchFixOwnership(browser, { url, projectRoot: latest });
    for (const [locale, width] of [['en-US', 1280], ['zh-CN', 392]]) await exerciseBrowserCaptureFix(browser, { url, projectRoot: latest }, { locale, width });
    await exerciseBrowserWorkbenchViewport(browser, { url, projectRoot: latest });
    await exerciseBrowserPreviewRapidPan(browser, { url, projectRoot: latest });
    await exerciseToolWorkbenchRunOwnership(browser, { url, projectRoot: latest });
    await exerciseHttpResponseState(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) await exerciseToolWorkbenchReading(browser, { url, projectRoot: latest }, locale);
    await exerciseWorkbenchControlSemantics(browser, { url, projectRoot: latest });
    await exerciseDatabaseObservation(browser, { url, projectRoot: latest });
    await exerciseCanvasPortOwnership(browser, { url, projectRoot: latest });
    await exerciseNetworkFieldOwnership(browser, { url });
    await exerciseSettingsNumeric(browser, { url });
    await exerciseCanvasGuardrailDrafts(browser, { url });
    await exerciseNetworkFieldOwnership(browser, { url }, { locale: 'zh-CN', touch: true });
    await exerciseNetworkProbeOwnership(browser, { url });
    await exerciseNetworkProbeOwnership(browser, { url }, { locale: 'zh-CN', touch: true });
    await exerciseProjectSettingsOwnership(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) await exerciseEditorUri(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseFilePreviewReading(browser, { url, projectRoot: latest }, locale);
    await exerciseFilePreviewRetry(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) await exerciseLastTaskStartup(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseSidebarRenameReceipts(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseSidebarVisibility(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseTaskActions(browser, { url, projectRoot: latest }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseTaskSelectionAndProjectRetry(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseActiveTaskProject(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseTitlebarProjectRetry(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseTaskReadRecovery(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseSearchProjectReadRecovery(browser, { url }, locale);
    await exerciseSearchTaskProjects(browser, { url });
    await exerciseComposerDraftOwner(browser, { url });
    await exerciseChatStopReceipts(browser, { url });
    await exerciseChatStopVisit(browser, { url });
    await exerciseWelcomeSubmitOwnership(browser, { url });
    await exerciseComposerAttachmentCapacity(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) await exerciseAttachmentProvenance(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) await exerciseAttachmentSourceDisclosure(browser, { url }, locale);
    await exerciseComposerSendShortcut(browser, { url });
    for (const locale of ['en-US','zh-CN']) await exerciseOrdinarySendReceipt(browser, { url }, locale);
    await exerciseNewCanvasOwnership(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) await exerciseWelcomeToolOwnership(browser, { url, projectRoot: latest }, { locale });
    for (const locale of ['en-US', 'zh-CN']) await exerciseDirectToolReturnSurface(browser, { url, projectRoot: latest }, locale);
    await exerciseConversationDisclosure(browser, { url, projectRoot: latest });
    await exerciseConversationDisclosure(browser, { url, projectRoot: latest }, { locale: 'zh-CN' });
    await exerciseConversationActionTargets(browser, { url, projectRoot: latest });
    await exerciseMarkdownReading(browser, { url, projectRoot: latest });
    await exerciseMarkdownFences(browser, { url, projectRoot: latest });
    await exerciseMarkdownTable(browser, { url, projectRoot: latest });
    await exerciseMarkdownOrderedLists(browser, { url });
    await exerciseConversationComposerFit(browser, { url, projectRoot: latest });
    await exerciseConversationHistoryConfirmation(browser, { url, projectRoot: latest });
    await exerciseChatInstanceConflict(browser, { url, projectRoot: latest });
    await exerciseHistoryEditOwnership(browser, { url, projectRoot: latest });
    await exerciseConversationCodeFences(browser, { url, projectRoot: latest });
    await exerciseNodeComposerHistory(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) await exerciseCreateFormPending(browser, { url }, locale);
    await exerciseComposerPopovers(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) {
      const config = { url, projectRoot: latest };
      await exerciseDraftAttachmentActions(browser, config, locale);
      await exerciseComposerFileSearch(browser, config, locale);
      await exerciseMoveDestinationActions(browser, config, locale);
      await exerciseTaskMoveReceipts(browser, config, { locale });
      await exerciseModelEmptyActions(browser, config, locale, 'retry');
      await exerciseModelEmptyActions(browser, config, locale, 'configure');
    }
    await exerciseShortcutAlternatePaint(browser, { url });
    await exerciseShortcutGestureLabels(browser, { url });
    await exerciseShortcutGestureLabels(browser, { url }, 'zh-CN');
    for (const locale of ['en-US', 'zh-CN']) await exerciseSlashSuggestions(browser, { url }, locale);
    await exerciseVisibleIconActions(browser, { url, projectRoot: latest });
    await exerciseVisibleIconActions(browser, { url, projectRoot: latest }, 'zh-CN');
    await exerciseNumpadShortcutDecision(browser, { url });
    await exerciseTitleBarHitTargets(browser, { url });
    await exerciseGraphCommandOwnership(browser, { url, projectRoot: latest });
    await exerciseNodeDeleteOwnership(browser, { url, projectRoot: latest });
    await exerciseNativeButtonActivation(browser, { url, projectRoot: latest });
    await exerciseSettingsSegmentedAccessibility(browser, { url });
    await exerciseFontScale(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) await exerciseSelectionComponents(browser, { url, projectRoot: latest }, { locale });
    for (const locale of ['en-US', 'zh-CN']) await exerciseDocumentLocale(browser, { url }, locale);
    await exerciseSettingsCloseScope(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) await exercisePaneSizing(browser, { url, projectRoot: latest }, locale);
    await exerciseGraphlessWorkbenchActions(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) {
      await exerciseAssistantReadingPlacement(browser, { url }, locale);
      for (const scenario of ['dock', 'close', 'open', 'macro', 'isolation']) {
        await exerciseAssistantDrawerFocus(browser, { url }, { locale, scenario });
      }
    }
    for (const locale of ['en-US', 'zh-CN']) {
      for (const width of [1280, 392]) {
        for (const overflowPath of [false, true]) {
          await exerciseChangesDrawerLayout(browser, { url, projectRoot: latest }, { locale, width, overflowPath });
        }
        await exerciseChangesNodeNavigation(browser, { url, projectRoot: latest }, { locale, width });
      }
    }
    for (const locale of ['en-US', 'zh-CN']) await exerciseWelcomeProjectWorkspace(browser, { url, projectRoot: latest }, locale);
    for (const theme of ['dark', 'light']) for (const width of [1280,392]) await exerciseShortcutContrast(browser, { url }, { theme, width });
    await exerciseWorkingTreeReadiness(browser, { url, projectRoot: latest });
    await exercisePlanningRecovery(browser, { url, projectRoot: latest });
    await exerciseDialogTabVisibility(browser, { url });
    await exerciseProviderModelActions(browser, { url });
    await exerciseProviderDiscoveryOwnership(browser, { url });
    for (const locale of ['en-US','zh-CN']) for (const [width,height] of [[1280,820],[390,820],[720,390]]) await exerciseModelBrowserLayout(browser,{url},{locale,width,height});
    await exerciseProviderResourceLoading(browser, { url });
    await exerciseProviderTemplateActions(browser, { url });
    await exerciseProviderEnabledOwnership(browser, { url });
    await exerciseProviderDeleteOwnership(browser, { url });
    await exerciseModelCurrency(browser, { url });
    await exerciseMcpRemovalTargets(browser, { url });
    await exerciseMcpSettingsRebase(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) await exerciseMcpCatalogOwnership(browser, { url }, locale);
    for (const locale of ['en-US', 'zh-CN']) {
      await exerciseStorageOwnership(browser, { url }, locale);
      await exerciseStoragePathLayout(browser, { url }, { locale });
    }
    await exerciseModelPricing(browser, { url });
    await exerciseModelPricingResetTargets(browser, { url });
    await exerciseModelPricingRecovery(browser, { url });
    await exerciseModelPricingDraftParking(browser, { url });
    await exerciseModelPricingTouch(browser, { url });
    await exerciseProviderRate(browser, { url });
    await exerciseDetachedProviderRate(browser, { url });
    await exerciseProviderGeneralPricingIsolation(browser, { url });
    await exerciseProviderEditorDraft(browser, { url });
    await exerciseProviderEditorNestedDraft(browser, { url });
    await exerciseProviderEditorRawValidation(browser, { url });
    await exerciseProviderEditorLifetime(browser, { url });
    await exerciseProviderEditorLabels(browser, { url });
    await exerciseProviderPasswordTargets(browser, { url });
    await exerciseKeybindingMenuAnchors(browser, { url });
    await exerciseSidebarMenuAnchors(browser, { url, projectRoot: latest });
    await exerciseSidebarActionNames(browser, { url });
    await exerciseSelectAnchor(browser, { url });
    await exerciseModelSelectAnchor(browser, { url });
    await exerciseRoleModelRecovery(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) await exerciseAssistantRoutingIntents(browser, { url }, locale);
    await exerciseKeybindingNativeActivation(browser, { url });
    await exercisePassiveModifiers(browser, { url, projectRoot: latest });
    for (const locale of ['en-US', 'zh-CN']) {
      for (const scenario of ['plain', 'ime', 'custom-left', 'custom-ctrl', 'reverse', 'capture', 'picker']) {
        await exerciseEditorNativeKeys(browser, { url }, { locale, scenario });
      }
    }
    await exerciseKeymapPlatformRoundtrip(browser, { url });
    await exerciseKeymapSettingsIntent(browser, { url });
    await exerciseKeymapSheetOwner(browser, { url });
    await exerciseShortcutChordRoundtrip(browser, { url });
    await exerciseShortcutEscapeContinuation(browser, { url });
    await exerciseShortcutConflictTruthfulness(browser, { url });
    await exerciseShortcutExclusiveScope(browser, { url });
    for (const locale of ['en-US', 'zh-CN']) await exercisePhysicalEditorKeyboard(browser, { url }, { locale });
    for (const locale of ['en-US', 'zh-CN']) await exerciseKeybindingCaptureSave(browser, { url }, { locale });
    await exerciseSharedSwitchActivation(browser, { url });
    await exerciseShortSearchEverywhere(browser, { url });
    assert.deepEqual(pageErrors, []);

    // Absolute budgets only. Baseline comparisons are diagnostic, not a noisy relative gate.
    assert(timing.firstPickerMs <= 4_000, 'cold first picker exceeded 4s');
    assert(timing.navigationP50Ms <= 900, 'typical previously unseen directory exceeded 900ms');
    assert(timing.navigationP95Ms <= 2_500, 'a previously unseen directory exceeded 2.5s');
  }
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  await browser?.close();
  if (server) {
    server.kill();
    await serverResult;
  }
  await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

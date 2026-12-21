# Test-only observation and UI Automation; never part of the product or dialog helper.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class OrkevaProbeWindows {
    private delegate bool WindowCallback(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr dialog, int controlId);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SendMessageTimeout(
        IntPtr window, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder text, int length, out int needed);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

    public static uint ProcessFor(IntPtr window) {
        uint process;
        GetWindowThreadProcessId(window, out process);
        return process;
    }
    public static IntPtr Owner(IntPtr window) { return GetWindow(window, 4); } // GW_OWNER
    public static string ClassOf(IntPtr window) {
        var text = new StringBuilder(256);
        GetClassName(window, text, text.Capacity);
        return text.ToString();
    }
    private static string NameOf(IntPtr handle) {
        var text = new StringBuilder(256);
        int needed;
        return handle != IntPtr.Zero && GetUserObjectInformation(handle, 2, text, text.Capacity * 2, out needed) ? text.ToString() : null;
    }
    public static string StationName() { return NameOf(GetProcessWindowStation()); }
    public static string DesktopName() { return NameOf(GetThreadDesktop(GetCurrentThreadId())); }
    public static string InputDesktopName() {
        IntPtr desktop = OpenInputDesktop(0, false, 0x0001); // DESKTOP_READOBJECTS
        if (desktop == IntPtr.Zero) return null;
        try { return NameOf(desktop); }
        finally { CloseDesktop(desktop); }
    }
    public static IntPtr FindEdge(string titleToken) {
        IntPtr result = IntPtr.Zero;
        EnumWindows(delegate(IntPtr window, IntPtr _) {
            if (!IsWindowVisible(window) || ClassOf(window) != "Chrome_WidgetWin_1") return true;
            var text = new StringBuilder(1024);
            GetWindowText(window, text, text.Capacity);
            if (text.ToString().IndexOf(titleToken, StringComparison.Ordinal) < 0) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }
    public static bool ClickNativeDialogButton(IntPtr dialog, uint expectedProcess, int controlId) {
        // Test only: never act on an arbitrary foreground window or activate one.
        if ((controlId != 1 && controlId != 2) || ProcessFor(dialog) != expectedProcess ||
            ClassOf(dialog) != "#32770" || GetForegroundWindow() != dialog || !IsWindowVisible(dialog))
            return false;
        IntPtr button = GetDlgItem(dialog, controlId);
        if (button == IntPtr.Zero || ProcessFor(button) != expectedProcess ||
            GetAncestor(button, 2) != dialog || // GA_ROOT
            !String.Equals(ClassOf(button), "Button", StringComparison.OrdinalIgnoreCase) ||
            !IsWindowVisible(button) || !IsWindowEnabled(button))
            return false;
        UIntPtr result;
        return SendMessageTimeout(button, 0x00F5, IntPtr.Zero, IntPtr.Zero, 2, 2000, out result)
            != IntPtr.Zero || !IsWindowVisible(dialog); // BM_CLICK; SMTO_ABORTIFHUNG
    }
    public static IntPtr FindDialog(uint expectedProcess) {
        IntPtr result = IntPtr.Zero;
        EnumWindows(delegate(IntPtr window, IntPtr _) {
            if (!IsWindowVisible(window) || ClassOf(window) != "#32770" || ProcessFor(window) != expectedProcess) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
function Result($value) {
  [Console]::WriteLine((ConvertTo-Json -InputObject $value -Depth 5 -Compress))
}
function Until($timeoutMs, [ScriptBlock] $get) {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  do {
    $candidate = & $get
    if ($candidate) { return $candidate }
    Start-Sleep -Milliseconds 50
  } while ($timer.ElapsedMilliseconds -lt $timeoutMs)
}
function InvokeButton($root, $window, $helperProcess, $id, $observation) {
  $observation.stage = 'find-native-button'
  $observation.buttonId = $id
  $conditions = [System.Windows.Automation.Condition[]] @(
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $id)
    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  )
  $condition = [System.Windows.Automation.AndCondition]::new($conditions)
  $button = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
  $observation.uiaButtonFound = $null -ne $button
  $invoke = $null
  if ($null -ne $button -and $button.Current.IsEnabled -and -not $button.Current.IsOffscreen -and
      $button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref] $invoke)) {
    $observation.stage = 'invoke-uia-button'
    try {
      $invoke.Invoke()
      $observation.buttonMethod = 'UIAutomation.Invoke'
      return
    } catch {
      $observation.uiaInvokeError = $_.Exception.GetBaseException().Message
      if (-not [OrkevaProbeWindows]::IsWindowVisible($window)) {
        $observation.buttonMethod = 'UIAutomation.Invoke'
        return
      }
    }
  }
  $observation.stage = 'click-native-button'
  if ([OrkevaProbeWindows]::ClickNativeDialogButton($window, $helperProcess, [int] $id)) {
    $observation.buttonMethod = 'Win32.BM_CLICK'
    return
  }
  throw "Windows did not expose an invokable control or a matching visible foreground native button with ID $id"
}

$action = $env:ORKEVA_PROBE_ACTION
$token = $env:ORKEVA_PROBE_TITLE
$station = [OrkevaProbeWindows]::StationName()
$desktop = [OrkevaProbeWindows]::DesktopName()
$inputDesktop = [OrkevaProbeWindows]::InputDesktopName()
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$observation = @{
  status = 'ok'; action = $action; session = $session; station = $station
  desktop = $desktop; inputDesktop = $inputDesktop; interactive = [Environment]::UserInteractive
}
try {
  if (-not $observation.interactive -or $session -eq 0 -or $station -ne 'WinSta0' -or -not $inputDesktop -or $inputDesktop -ne $desktop) {
    $observation.status = 'no-interactive-desktop'
    Result $observation
    exit 0
  }
  if ($action -eq 'desktop') { Result $observation; exit 0 }
  $edge = Until 5000 {
    $window = [OrkevaProbeWindows]::FindEdge($token)
    if ($window -ne [IntPtr]::Zero) { $window }
  }
  if (-not $edge) { throw 'Visible Edge workbench window not found' }
  $edgeProcess = Get-Process -Id ([OrkevaProbeWindows]::ProcessFor($edge))
  if ($edgeProcess.ProcessName -ne 'msedge') { throw 'Work area window is not Microsoft Edge' }
  $observation.edgeSession = $edgeProcess.SessionId
  $observation.edgeForeground = [OrkevaProbeWindows]::GetForegroundWindow() -eq $edge
  if ($action -eq 'edge') { Result $observation; exit 0 }

  $nativeProcess = Get-Process -Id ([int] $env:ORKEVA_PROBE_DIALOG_PID)
  $observation.nativeSession = $nativeProcess.SessionId
  $window = Until 15000 {
    $handle = [OrkevaProbeWindows]::FindDialog($nativeProcess.Id)
    if ($handle -ne [IntPtr]::Zero) { $handle }
  }
  if (-not $window) { throw 'No visible native folder dialog appeared in the test desktop' }
  $observation.nativeVisible = $true
  $observation.nativeClass = [OrkevaProbeWindows]::ClassOf($window)
  $observation.owner = if ([OrkevaProbeWindows]::Owner($window) -eq [IntPtr]::Zero) { 'none' }
    elseif ([OrkevaProbeWindows]::Owner($window) -eq $edge) { 'edge' }
    else { 'other' }
  $observation.edgeEnabledWhileOpen = [OrkevaProbeWindows]::IsWindowEnabled($edge)
  # Read-only. Do not bring the dialog, browser or another window to the foreground.
  $observed = Until 1750 {
    if ([OrkevaProbeWindows]::GetForegroundWindow() -eq $window) { $true }
  }
  $observation.dialogForeground = [bool] $observed
  if ($action -eq 'observe') { Result $observation; exit 0 }

  $tree = [System.Windows.Automation.AutomationElement]::FromHandle($window)
  if ($action -eq 'cancel') {
    InvokeButton $tree $window $nativeProcess.Id '2' $observation # IDCANCEL, independent of Windows display language.
  } elseif ($action -eq 'select') {
    $observation.stage = 'find-native-fixture-row'
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::NameProperty, $env:ORKEVA_PROBE_FOLDER_NAME)
    $item = Until 5000 {
      $candidates = $tree.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
      foreach ($candidate in $candidates) {
        $selection = $null
        if ($candidate.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref] $selection)) { return $selection }
      }
    }
    if ($null -eq $item) { throw 'Unicode fixture row did not expose a real native selection control' }
    $observation.stage = 'select-native-fixture-row'
    $item.Select()
    $observation.fixtureRowSelected = $true
    InvokeButton $tree $window $nativeProcess.Id '1' $observation # IDOK.
  } else { throw 'Unsupported verifier action' }
  $observation.stage = 'completed'
  Result $observation
} catch {
  $observation.status = 'verifier-error'
  $observation.reason = $_.Exception.GetBaseException().Message
  Result $observation
}

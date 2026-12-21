# Test-only observation and UI Automation; never part of the product or dialog helper.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class OrkevaNativeAcceptance {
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
    public static string TitleOf(IntPtr window) {
        var text = new StringBuilder(1024);
        GetWindowText(window, text, text.Capacity);
        return text.ToString();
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
      if (-not [OrkevaNativeAcceptance]::IsWindowVisible($window)) {
        $observation.buttonMethod = 'UIAutomation.Invoke'
        return
      }
    }
  }
  $observation.stage = 'click-native-button'
  if ([OrkevaNativeAcceptance]::ClickNativeDialogButton($window, $helperProcess, [int] $id)) {
    $observation.buttonMethod = 'Win32.BM_CLICK'
    return
  }
  throw "Windows did not expose an invokable control or a matching visible foreground native button with ID $id"
}

$action = $env:ORKEVA_ACCEPT_ACTION
$token = $env:ORKEVA_ACCEPT_EDGE_TITLE
$station = [OrkevaNativeAcceptance]::StationName()
$desktop = [OrkevaNativeAcceptance]::DesktopName()
$inputDesktop = [OrkevaNativeAcceptance]::InputDesktopName()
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
  if ($action -eq 'exited') {
    $helperId = [int] $env:ORKEVA_ACCEPT_HELPER_PID
    $started = $env:ORKEVA_ACCEPT_HELPER_STARTED
    $gone = Until 7000 {
      $running = Get-Process -Id $helperId -ErrorAction SilentlyContinue
      if ($null -eq $running -or $running.StartTime.ToUniversalTime().Ticks.ToString() -ne $started) { $true }
    }
    $observation.nativeExited = [bool] $gone
    Result $observation
    exit 0
  }

  $edge = Until 5000 {
    $window = [OrkevaNativeAcceptance]::FindEdge($token)
    if ($window -ne [IntPtr]::Zero) { $window }
  }
  if (-not $edge) { throw 'Visible Edge workbench window not found' }
  $edgeProcess = Get-Process -Id ([OrkevaNativeAcceptance]::ProcessFor($edge))
  if ($edgeProcess.ProcessName -ne 'msedge') { throw 'Work area window is not Microsoft Edge' }
  $observation.edgeSession = $edgeProcess.SessionId
  if ($action -eq 'edge') {
    $observation.edgeForeground = [bool] (Until 1750 {
      if ([OrkevaNativeAcceptance]::GetForegroundWindow() -eq $edge) { $true }
    })
    Result $observation
    exit 0
  }

  # Independently discover the product-launched helper, never a PID reported by
  # the webpage. A visible native dialog need not expose a title through Win32.
  $serverId = [int] $env:ORKEVA_ACCEPT_SERVER_PID
  $earliest = [long] $env:ORKEVA_ACCEPT_HELPER_AFTER
  if ($serverId -le 0 -or $earliest -le 0) { throw 'Built server PID and observer start are required' }
  $children = @{}
  $observed = Until 15000 {
    foreach ($process in (Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId = $serverId AND Name = 'powershell.exe'")) {
      $processId = [int] $process.ProcessId
      $sta = $process.CommandLine -match '(?i)(?:^|\s)(?:-STA|"-STA")(?=\s|$)'
      $encoded = $process.CommandLine -match '(?i)(?:^|\s)(?:-EncodedCommand|"-EncodedCommand")(?=\s|$)'
      if (-not $children.ContainsKey($processId)) {
        $children[$processId] = @{ processId = $processId; sta = $sta; encoded = $encoded; newlyStarted = $false; visibleCommonDialog = $false }
      }
      $summary = $children[$processId]
      if (-not $sta -or -not $encoded) { continue }
      $candidate = Get-Process -Id $processId -ErrorAction SilentlyContinue
      if ($null -eq $candidate) { continue }
      try { $started = [DateTimeOffset]::new($candidate.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds() }
      catch { continue }
      if ($started -lt $earliest) { continue }
      $summary.newlyStarted = $true
      $owned = [OrkevaNativeAcceptance]::FindDialog([uint32] $processId)
      if ($owned -ne [IntPtr]::Zero) {
        $summary.visibleCommonDialog = $true
        return @{ window = $owned; process = $candidate }
      }
    }
  }
  $observation.directChildCount = $children.Count
  $observation.directChildren = @($children.Values | Select-Object -First 12)
  if (-not $observed) { throw 'No visible common dialog from a newly launched direct STA child of the built server' }
  $window = $observed.window
  $nativeProcess = $observed.process
  $observation.helperPid = $nativeProcess.Id
  $observation.helperStarted = $nativeProcess.StartTime.ToUniversalTime().Ticks.ToString()
  $observation.nativeSession = $nativeProcess.SessionId
  $observation.nativeVisible = $true
  $observation.nativeClass = [OrkevaNativeAcceptance]::ClassOf($window)
  $observation.nativeTitle = [OrkevaNativeAcceptance]::TitleOf($window)
  $observation.owner = if ([OrkevaNativeAcceptance]::Owner($window) -eq [IntPtr]::Zero) { 'none' }
    elseif ([OrkevaNativeAcceptance]::Owner($window) -eq $edge) { 'edge' }
    else { 'other' }
  # Read only: never activate windows or set an owner. If Windows does not
  # naturally put the helper in front, leave it untouched and fail the test.
  $foreground = Until 1750 {
    if ([OrkevaNativeAcceptance]::GetForegroundWindow() -eq $window) { $true }
  }
  $observation.dialogForeground = [bool] $foreground
  $observation.confirmedForegroundAtMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if (-not $foreground -or $observation.nativeSession -ne $session -or $observation.edgeSession -ne $session -or $observation.owner -ne 'none') {
    throw 'The real dialog did not naturally appear unowned in front of Edge on its input desktop'
  }
  if ($action -eq 'observe') { Result $observation; exit 0 }

  $tree = [System.Windows.Automation.AutomationElement]::FromHandle($window)
  if ($action -eq 'cancel') {
    InvokeButton $tree $window $nativeProcess.Id '2' $observation
  } elseif ($action -eq 'select') {
    $observation.stage = 'find-native-fixture-row'
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::NameProperty, $env:ORKEVA_ACCEPT_ENTRY_NAME)
    if ($env:ORKEVA_ACCEPT_ENTRY_ALT) {
      # Explorer may hide known extensions. Only the exact alternate display
      # name of the isolated fixture is allowed; the API result remains exact.
      $alt = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::NameProperty, $env:ORKEVA_ACCEPT_ENTRY_ALT)
      $condition = [System.Windows.Automation.OrCondition]::new($condition, $alt)
    }
    $item = Until 5000 {
      foreach ($candidate in $tree.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
        $selection = $null
        if ($candidate.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref] $selection)) { return $selection }
      }
    }
    if ($null -eq $item) { throw 'Exact fixture row did not expose a real native selection control' }
    $item.Select()
    InvokeButton $tree $window $nativeProcess.Id '1' $observation
  } elseif ($action -eq 'select-fixture-path') {
    $observation.stage = 'find-native-file-name-editor'
    # English hosted runner, scopes limited to the exact verified dialog and the
    # real File name control. Type only an isolated generated fixture path.
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::NameProperty, 'File name:')
    $editCondition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    $valuePattern = Until 5000 {
      foreach ($nameControl in $tree.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
        $editor = if ($nameControl.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit) {
          $nameControl
        } else { $nameControl.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCondition) }
        $value = $null
        if ($null -ne $editor -and $editor.Current.IsEnabled -and -not $editor.Current.IsOffscreen -and
            $editor.Current.ProcessId -eq $nativeProcess.Id -and
            $editor.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref] $value) -and
            -not $value.Current.IsReadOnly) { return $value }
      }
    }
    if ($null -eq $valuePattern) { throw 'Native File name editor did not expose a writable UIA Value pattern' }
    $valuePattern.SetValue($env:ORKEVA_ACCEPT_FIXTURE_PATH)
    InvokeButton $tree $window $nativeProcess.Id '1' $observation
  } else { throw 'Unsupported verifier action' }
  $observation.stage = 'completed'
  Result $observation
} catch {
  $observation.status = 'verifier-error'
  $observation.reason = $_.Exception.GetBaseException().Message
  Result $observation
}

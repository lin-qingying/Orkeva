# Test-only observation and UI Automation; never part of the product or dialog helper.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$source = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class OrkevaNativeAcceptance {
    private delegate bool WindowCallback(IntPtr window, IntPtr data);
    #pragma warning disable 0649 // native layout fields are populated by Win32
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect {
        public int Left, Top, Right, Bottom;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo {
        public uint Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Rect CaretRect;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput {
        public int X, Y;
        public uint Data, Flags, Time;
        public UIntPtr Extra;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct KeyInput {
        public ushort VirtualKey, Scan;
        public uint Flags, Time;
        public UIntPtr Extra;
    }
    [StructLayout(LayoutKind.Explicit)]
    private struct InputData {
        [FieldOffset(0)] public MouseInput Mouse;
        [FieldOffset(0)] public KeyInput Key;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Input {
        public uint Type;
        public InputData Data;
    }
    #pragma warning restore 0649
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo details);
    [DllImport("user32.dll")] private static extern IntPtr GetLastActivePopup(IntPtr window);
    [DllImport("user32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool PostMessageW(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr control);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, [In] Input[] inputs, int size);
    [DllImport("kernel32.dll")] private static extern bool ProcessIdToSessionId(uint process, out uint session);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentProcessId();
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr dialog, int controlId);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SendMessageTimeout(
        IntPtr window, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern IntPtr ReadTextMessage(
        IntPtr window, uint message, IntPtr wParam, StringBuilder text, uint flags, uint timeout, out UIntPtr result);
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
    private static string DialogDenial(IntPtr dialog, uint expectedProcess, long expectedStart, bool foreground) {
        if (dialog == IntPtr.Zero || expectedProcess == 0 || ProcessFor(dialog) != expectedProcess) return "different-pid";
        if (ClassOf(dialog) != "#32770") return "different-class";
        if (!IsWindowVisible(dialog)) return "not-visible";
        try {
            using (var p = Process.GetProcessById((int)expectedProcess)) {
                if (p.StartTime.ToUniversalTime().Ticks != expectedStart) return "different-start";
            }
        } catch (InvalidOperationException) { return "helper-exited"; }
          catch (ArgumentException) { return "helper-exited"; }
          catch (System.ComponentModel.Win32Exception) { return "helper-unreadable"; }
        uint testSession, dialogSession;
        if (!ProcessIdToSessionId(GetCurrentProcessId(), out testSession) || testSession == 0) return "test-session";
        if (!ProcessIdToSessionId(expectedProcess, out dialogSession) || dialogSession != testSession) return "different-session";
        if (!String.Equals(StationName(), "WinSta0", StringComparison.OrdinalIgnoreCase)) return "window-station";
        if (!String.Equals(DesktopName(), "Default", StringComparison.OrdinalIgnoreCase)) return "thread-desktop";
        if (!String.Equals(InputDesktopName(), "Default", StringComparison.OrdinalIgnoreCase)) return "input-desktop";
        if (foreground) {
            if (GetForegroundWindow() != dialog) return "not-foreground";
            if (!IsWindowEnabled(dialog)) return "not-enabled";
        }
        return null;
    }
    private static string RelatedWindow(IntPtr control, IntPtr dialog, uint expectedProcess) {
        if (control == IntPtr.Zero) return "none";
        if (control == dialog) return "dialog";
        if (GetAncestor(control, 2) == dialog) return "dialog-child";
        if (ProcessFor(control) == expectedProcess) return ClassOf(control) == "#32770" ? "helper-dialog" : "helper-window";
        return ClassOf(control) == "Chrome_WidgetWin_1" ? "browser-window" : "other-window";
    }
    public static string ObserveDialogState(IntPtr dialog, uint expectedProcess) {
        var info = new GuiThreadInfo { Size = (uint)Marshal.SizeOf(typeof(GuiThreadInfo)) };
        bool available = GetGUIThreadInfo(0, ref info); // actual foreground input queue
        IntPtr fg = GetForegroundWindow();
        int buttons = 0, acceptButtons = 0, cancelButtons = 0;
        if (ProcessFor(dialog) == expectedProcess) {
            EnumChildWindows(dialog, delegate(IntPtr child, IntPtr _) {
                if (ProcessFor(child) != expectedProcess ||
                    !String.Equals(ClassOf(child), "Button", StringComparison.OrdinalIgnoreCase)) return true;
                buttons++;
                if (IsNativeButton(child, dialog, expectedProcess, 1)) acceptButtons++;
                if (IsNativeButton(child, dialog, expectedProcess, 2)) cancelButtons++;
                return true;
            }, IntPtr.Zero);
        }
        return "visible=" + IsWindowVisible(dialog) + ",enabled=" + IsWindowEnabled(dialog) +
            ",foreground=" + RelatedWindow(fg, dialog, expectedProcess) +
            ",foregroundRoot=" + RelatedWindow(GetAncestor(fg, 2), dialog, expectedProcess) +
            ",active=" + (available ? RelatedWindow(info.Active, dialog, expectedProcess) : "unavailable") +
            ",focus=" + (available ? RelatedWindow(info.Focus, dialog, expectedProcess) : "unavailable") +
            ",lastPopup=" + RelatedWindow(GetLastActivePopup(dialog), dialog, expectedProcess) +
            ",buttons=" + buttons + ",enabledAccept=" + acceptButtons + ",enabledCancel=" + cancelButtons;
    }
    public static string CloseExactDialog(IntPtr dialog, uint expectedProcess, long expectedStart) {
        // Same operation as the close box; never terminate a process or move
        // focus. Our verified native helper, not the foreground queue, owns
        // the destination, so a later OS focus change cannot retarget it.
        var denial = DialogDenial(dialog, expectedProcess, expectedStart, false);
        if (denial != null) return denial;
        bool posted = PostMessageW(dialog, 0x0010, IntPtr.Zero, IntPtr.Zero); // WM_CLOSE
        int error = Marshal.GetLastWin32Error();
        return posted ? "posted" : "post-error=" + error;
    }
    private static bool IsNativeButton(IntPtr button, IntPtr dialog, uint expectedProcess, int controlId) {
        return button != IntPtr.Zero && ProcessFor(button) == expectedProcess &&
            GetAncestor(button, 2) == dialog && GetDlgCtrlID(button) == controlId && // GA_ROOT
            String.Equals(ClassOf(button), "Button", StringComparison.OrdinalIgnoreCase) &&
            IsWindowVisible(button) && IsWindowEnabled(button);
    }
    public static bool ClickNativeDialogButton(IntPtr dialog, uint expectedProcess, long expectedStart, int controlId) {
        if ((controlId != 1 && controlId != 2) || DialogDenial(dialog, expectedProcess, expectedStart, true) != null) return false;
        IntPtr button = GetDlgItem(dialog, controlId);
        if (!IsNativeButton(button, dialog, expectedProcess, controlId)) {
            button = IntPtr.Zero;
            EnumChildWindows(dialog, delegate(IntPtr candidate, IntPtr _) {
                if (!IsNativeButton(candidate, dialog, expectedProcess, controlId)) return true;
                button = candidate;
                return false;
            }, IntPtr.Zero);
        }
        if (button == IntPtr.Zero || DialogDenial(dialog, expectedProcess, expectedStart, true) != null) return false;
        UIntPtr result;
        return SendMessageTimeout(button, 0x00F5, IntPtr.Zero, IntPtr.Zero, 2, 1200, out result)
            != IntPtr.Zero || !IsWindowVisible(dialog); // BM_CLICK; SMTO_ABORTIFHUNG
    }
    public static string SendExactDialogKey(IntPtr dialog, uint expectedProcess, long expectedStart, int controlId) {
        if (controlId != 1 && controlId != 2) return "invalid-key";
        // Equivalent to the tester pressing Escape or Enter in the actual
        // foreground native dialog. Never activate another window.
        ushort key = (ushort)(controlId == 2 ? 0x1B : 0x0D);
        var inputs = new[] {
            new Input { Type = 1, Data = new InputData { Key = new KeyInput { VirtualKey = key } } },
            new Input { Type = 1, Data = new InputData { Key = new KeyInput { VirtualKey = key, Flags = 2 } } }
        };
        var denial = DialogDenial(dialog, expectedProcess, expectedStart, true);
        if (denial != null) return denial;
        var size = Marshal.SizeOf(typeof(Input));
        uint sent = SendInput((uint)inputs.Length, inputs, size);
        int error = Marshal.GetLastWin32Error();
        return "sent=" + sent + ",win32Error=" + (sent == (uint)inputs.Length ? 0 : error) + ",inputSize=" + size;
    }
    public static string TitleOf(IntPtr window) {
        var text = new StringBuilder(1024);
        GetWindowText(window, text, text.Capacity);
        return text.ToString();
    }
    public static IntPtr FindDialog(uint expectedProcess) {
        IntPtr result = IntPtr.Zero;
        EnumWindows(delegate(IntPtr window, IntPtr _) {
            if (ClassOf(window) != "#32770" || ProcessFor(window) != expectedProcess || Owner(window) != IntPtr.Zero) return true;
            // A Shell alert may temporarily hide or disable its actual owner.
            if (!IsWindowVisible(window) && FindOwnedAlert(window, expectedProcess) == IntPtr.Zero) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }
    public static IntPtr FindOwnedAlert(IntPtr main, uint expectedProcess) {
        IntPtr result = IntPtr.Zero;
        if (main == IntPtr.Zero || ProcessFor(main) != expectedProcess) return result;
        EnumWindows(delegate(IntPtr window, IntPtr _) {
            if (window == main || ProcessFor(window) != expectedProcess ||
                ClassOf(window) != "#32770" || !IsWindowVisible(window)) return true;
            IntPtr owner = Owner(window);
            for (int depth = 0; depth < 8 && owner != IntPtr.Zero && ProcessFor(owner) == expectedProcess; depth++) {
                if (owner == main) {
                    if (result == IntPtr.Zero || GetForegroundWindow() == window) result = window;
                    return GetForegroundWindow() != window;
                }
                owner = Owner(owner);
            }
            return true;
        }, IntPtr.Zero);
        return result;
    }
    public static string ReadAlertText(IntPtr main, IntPtr alert, uint expectedProcess) {
        // Inspection only. All returned text remains in the verifier process;
        // the report uses classifications and booleans, never paths or strings.
        if (alert == IntPtr.Zero || FindOwnedAlert(main, expectedProcess) != alert) return String.Empty;
        var result = new StringBuilder(2048);
        result.AppendLine(TitleOf(alert));
        int reads = 0;
        EnumChildWindows(alert, delegate(IntPtr child, IntPtr _) {
            if (ProcessFor(child) != expectedProcess || GetAncestor(child, 2) != alert ||
                !String.Equals(ClassOf(child), "Static", StringComparison.OrdinalIgnoreCase)) return true;
            var text = new StringBuilder(2048);
            UIntPtr copied;
            ReadTextMessage(child, 0x000D, new IntPtr(text.Capacity), text, 2, 100, out copied); // WM_GETTEXT
            result.AppendLine(text.ToString());
            return ++reads < 8;
        }, IntPtr.Zero);
        return result.ToString();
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
function RecordDialog($observation, $window, $helperProcess, $checkpoint) {
  if ($null -eq $observation.transitions) { $observation.transitions = [Collections.Generic.List[object]]::new() }
  if ($observation.transitions.Count -lt 12) {
    $observation.transitions.Add(@{ checkpoint = $checkpoint; window = [OrkevaNativeAcceptance]::ObserveDialogState($window, $helperProcess) })
  }
}
function ConfirmDismissed($observation, $window, $helperProcess, $checkpoint, $timeout) {
  $closed = [bool] (Until $timeout { if (-not [OrkevaNativeAcceptance]::IsWindowVisible($window)) { $true } })
  RecordDialog $observation $window $helperProcess $checkpoint
  $closed
}
function TestAlertLocation($message, [string[]] $expected) {
  foreach ($entry in $expected) {
    if (-not [string]::IsNullOrWhiteSpace($entry) -and
        $message.IndexOf($entry, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  }
  return $false
}
function CheckShellAlert($observation, $window, $helperProcess) {
  $alert = [OrkevaNativeAcceptance]::FindOwnedAlert($window, $helperProcess)
  if ($alert -eq [IntPtr]::Zero) { return }
  $message = [OrkevaNativeAcceptance]::ReadAlertText($window, $alert, $helperProcess)
  $title = [OrkevaNativeAcceptance]::TitleOf($alert)
  # Newer Shell alerts may use DirectUI text rather than Win32 Static controls.
  # Keep the accessibility strings in memory and only report the checks below.
  if ($message.Trim() -eq $title.Trim()) {
    try {
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($alert)
      $text = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
      $read = 0
      foreach ($control in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $text)) {
        if (++$read -gt 12) { break }
        $data = $control.Current
        if ($data.ProcessId -eq $helperProcess -and -not $data.IsOffscreen -and -not [string]::IsNullOrWhiteSpace($data.Name) -and
            $data.Name -ne $title) { $message += "`n" + $data.Name.Substring(0, [Math]::Min(2048, $data.Name.Length)) }
      }
    } catch { } # A disappearing alert is still an alert; no diagnostic text escapes.
  }
  $category = if ($message -match 'Location is not available|位置不可用|无法访问此位置') { 'location-unavailable' }
    elseif ($message -match 'Access is denied|拒绝访问|访问被拒绝') { 'access-denied' }
    elseif ($message -match 'cannot find|not found|找不到') { 'location-not-found' }
    else { 'other-owned-shell-dialog' }
  $profile = [Environment]::GetFolderPath([System.Environment+SpecialFolder]::UserProfile)
  $desktopPath = [Environment]::GetFolderPath([System.Environment+SpecialFolder]::DesktopDirectory)
  $documentsPath = [Environment]::GetFolderPath([System.Environment+SpecialFolder]::MyDocuments)
  $defaultDesktop = if ($profile) { [IO.Path]::Combine($profile, 'Desktop') }
  $defaultDocuments = if ($profile) { [IO.Path]::Combine($profile, 'Documents') }
  $observation.stage = 'owned-shell-alert'
  $observation.nativeAlert = @{
    category = $category
    foreground = [OrkevaNativeAcceptance]::GetForegroundWindow() -eq $alert
    detailTextAvailable = ($message.Trim() -ne $title.Trim())
    mentionsFixture = (TestAlertLocation $message @($env:ORKEVA_ACCEPT_FIXTURE_ROOT, $env:ORKEVA_ACCEPT_FIXTURE_PATH, $env:ORKEVA_ACCEPT_ENTRY_NAME))
    mentionsDesktop = (TestAlertLocation $message @($desktopPath, $defaultDesktop))
    mentionsDocuments = (TestAlertLocation $message @($documentsPath, $defaultDocuments))
  }
  throw "Windows Shell showed an owned native alert: $category"
}
function CancelDialog($window, $helperProcess, $observation) {
  # Begin as soon as this exact freshly launched dialog was seen in front.
  $observation.stage = 'native-cancel-key'
  $start = [long] $observation.helperStarted
  $observation.keyboard = [OrkevaNativeAcceptance]::SendExactDialogKey($window, $helperProcess, $start, 2)
  if ($observation.keyboard -match '^sent=2,' -and
      (ConfirmDismissed $observation $window $helperProcess 'after-escape' 450)) {
    $observation.buttonMethod = 'Win32.SendInput.Escape'
    return
  }
  CheckShellAlert $observation $window $helperProcess
  RecordDialog $observation $window $helperProcess 'before-close-box'
  $observation.stage = 'native-dialog-close-box'
  $observation.closeBox = [OrkevaNativeAcceptance]::CloseExactDialog($window, $helperProcess, $start)
  if ($observation.closeBox -eq 'posted' -and
      (ConfirmDismissed $observation $window $helperProcess 'after-close-box' 1800)) {
    $observation.buttonMethod = 'Win32.WM_CLOSE'
    return
  }
  RecordDialog $observation $window $helperProcess 'before-cancel-button'
  $tree = [System.Windows.Automation.AutomationElement]::FromHandle($window)
  InvokeButton $tree $window $helperProcess '2' $observation
}
function InvokeButton($root, $window, $helperProcess, $id, $observation) {
  CheckShellAlert $observation $window $helperProcess
  $observation.stage = 'find-native-button'
  $observation.buttonId = $id
  $observation.uiaButtonFound = $false
  $expectedNames = if ($id -eq '2') { @('Cancel', '取消') } else { @('Select Folder', 'Open', '选择文件夹', '打开') }
  $condition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  $invoke = Until 3500 {
    if (-not [OrkevaNativeAcceptance]::IsWindowVisible($window)) { return }
    foreach ($button in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
      try {
        $control = $button.Current
        if ($control.ProcessId -ne $helperProcess -or -not $control.IsEnabled -or $control.IsOffscreen -or
            ($control.AutomationId -ne $id -and $control.Name.Replace('&', '').Trim() -notin $expectedNames)) { continue }
        $observation.uiaButtonFound = $true
        $candidate = $null
        if ($button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref] $candidate)) { return $candidate }
      } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
    }
  }
  if ($null -ne $invoke) {
    $observation.stage = 'invoke-uia-button'
    try { $invoke.Invoke() } catch { $observation.uiaInvokeFailed = $true }
    if (Until 650 { if (-not [OrkevaNativeAcceptance]::IsWindowVisible($window)) { $true } }) {
      $observation.buttonMethod = 'UIAutomation.Invoke'
      return
    }
  }
  $observation.stage = 'click-native-button'
  $start = [long] $observation.helperStarted
  RecordDialog $observation $window $helperProcess 'before-matching-native-button'
  if ([OrkevaNativeAcceptance]::ClickNativeDialogButton($window, $helperProcess, $start, [int] $id) -and
      (Until 500 { if (-not [OrkevaNativeAcceptance]::IsWindowVisible($window)) { $true } })) {
    $observation.buttonMethod = 'Win32.BM_CLICK'
    return
  }
  $observation.stage = 'native-dialog-key'
  RecordDialog $observation $window $helperProcess 'before-key-fallback'
  $observation.keyboardFallback = [OrkevaNativeAcceptance]::SendExactDialogKey($window, $helperProcess, $start, [int] $id)
  if ($observation.keyboardFallback -match '^sent=2,') {
    $observation.buttonMethod = if ($id -eq '2') { 'Win32.SendInput.Escape' } else { 'Win32.SendInput.Enter' }
    return
  }
  throw "Windows did not expose a usable control, and the exact verified foreground dialog did not accept the keyboard fallback for ID $id"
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
  $observation.nativeVisible = [OrkevaNativeAcceptance]::IsWindowVisible($window)
  $observation.nativeClass = [OrkevaNativeAcceptance]::ClassOf($window)
  $observation.owner = if ([OrkevaNativeAcceptance]::Owner($window) -eq [IntPtr]::Zero) { 'none' }
    elseif ([OrkevaNativeAcceptance]::Owner($window) -eq $edge) { 'edge' }
    else { 'other' }
  # Read only: never activate windows or set an owner. If Windows does not
  # naturally put the helper in front, leave it untouched and fail the test.
  $stable = [Diagnostics.Stopwatch]::StartNew()
  $foreground = Until 2750 {
    CheckShellAlert $observation $window $nativeProcess.Id
    if ([OrkevaNativeAcceptance]::GetForegroundWindow() -eq $window -and [OrkevaNativeAcceptance]::IsWindowEnabled($window)) {
      if ($stable.ElapsedMilliseconds -ge 150) { $true }
    } else { $stable.Restart() }
  }
  CheckShellAlert $observation $window $nativeProcess.Id
  $observation.nativeVisible = [OrkevaNativeAcceptance]::IsWindowVisible($window)
  $observation.dialogForeground = [bool] $foreground
  $observation.confirmedForegroundAtMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if (-not $foreground -or $observation.nativeSession -ne $session -or $observation.edgeSession -ne $session -or $observation.owner -ne 'none') {
    throw 'The real dialog did not naturally appear unowned in front of Edge on its input desktop'
  }
  if ($action -eq 'observe') { Result $observation; exit 0 }

  RecordDialog $observation $window $nativeProcess.Id 'initial-foreground'
  if ($action -eq 'cancel') {
    CancelDialog $window $nativeProcess.Id $observation
  } elseif ($action -eq 'select') {
    $tree = [System.Windows.Automation.AutomationElement]::FromHandle($window)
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
      CheckShellAlert $observation $window $nativeProcess.Id
      foreach ($candidate in $tree.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
        $selection = $null
        if ($candidate.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref] $selection)) { return $selection }
      }
    }
    if ($null -eq $item) { throw 'Exact fixture row did not expose a real native selection control' }
    $observation.stage = 'select-native-fixture-row'
    $item.Select()
    $observation.fixtureRowSelected = $true
    InvokeButton $tree $window $nativeProcess.Id '1' $observation
  } elseif ($action -eq 'select-fixture-path') {
    $tree = [System.Windows.Automation.AutomationElement]::FromHandle($window)
    $observation.stage = 'find-native-file-name-editor'
    # English hosted runner, scopes limited to the exact verified dialog and the
    # real File name control. Type only an isolated generated fixture path.
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::NameProperty, 'File name:')
    $editCondition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    $valuePattern = Until 5000 {
      CheckShellAlert $observation $window $nativeProcess.Id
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

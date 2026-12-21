// Microsoft's Common Item Dialog vtable/flags:
// https://learn.microsoft.com/windows/win32/shell/common-file-dialog
// https://learn.microsoft.com/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifiledialog-setfiletypes
// Desktop: https://learn.microsoft.com/windows/win32/api/winuser/nf-winuser-openinputdesktop
// Session: https://learn.microsoft.com/windows/win32/api/wtsapi32/ne-wtsapi32-wts_info_class
// WTS identifies the actual logged-on account; a window-station SID may instead
// describe the logon session. Show(NULL) does not invent a browser-window owner.
// COMDLG_FILTERSPEC contains two LPCWSTR pointers; filter text is validated data.
export const windowsNativePickerScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
  $request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
  $source = @'
using System;
using System.Diagnostics;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;

[ComImport]
[Guid("42F85136-DB7E-439C-85F1-E4075D135FC8")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFileDialog
{
    [PreserveSig] int Show(IntPtr owner);
    [PreserveSig] int SetFileTypes(uint count, IntPtr filterSpecs);
    [PreserveSig] int SetFileTypeIndex(uint index);
    [PreserveSig] int GetFileTypeIndex(out uint index);
    [PreserveSig] int Advise(IntPtr events, out uint cookie);
    [PreserveSig] int Unadvise(uint cookie);
    [PreserveSig] int SetOptions(uint options);
    [PreserveSig] int GetOptions(out uint options);
    [PreserveSig] int SetDefaultFolder(IntPtr item);
    [PreserveSig] int SetFolder([MarshalAs(UnmanagedType.Interface)] IShellItem item);
    [PreserveSig] int GetFolder(out IntPtr item);
    [PreserveSig] int GetCurrentSelection(out IntPtr item);
    [PreserveSig] int SetFileName(IntPtr name);
    [PreserveSig] int GetFileName(out IntPtr name);
    [PreserveSig] int SetTitle(IntPtr title);
    [PreserveSig] int SetOkButtonLabel(IntPtr label);
    [PreserveSig] int SetFileNameLabel(IntPtr label);
    [PreserveSig] int GetResult([MarshalAs(UnmanagedType.Interface)] out IShellItem item);
    [PreserveSig] int AddPlace(IntPtr item, uint placement);
    [PreserveSig] int SetDefaultExtension(IntPtr extension);
    [PreserveSig] int Close(int hresult);
    [PreserveSig] int SetClientGuid(ref Guid guid);
    [PreserveSig] int ClearClientData();
    [PreserveSig] int SetFilter(IntPtr filter);
}

[ComImport]
[Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellItem
{
    [PreserveSig] int BindToHandler(IntPtr context, ref Guid handler, ref Guid type, out IntPtr result);
    [PreserveSig] int GetParent(out IntPtr item);
    [PreserveSig] int GetDisplayName(uint kind, out IntPtr name);
    [PreserveSig] int GetAttributes(uint mask, out uint attributes);
    [PreserveSig] int Compare(IntPtr item, uint hint, out int order);
}

public static class OrkevaWindowsNativePicker
{
    private static readonly Guid CLSID_FileOpenDialog = new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7");
    private const uint FOS_NOCHANGEDIR = 0x00000008;
    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;
    private const uint FOS_ALLOWMULTISELECT = 0x00000200;
    private const uint FOS_PATHMUSTEXIST = 0x00000800;
    private const uint FOS_FILEMUSTEXIST = 0x00001000;
    private const uint FOS_NODEREFERENCELINKS = 0x00100000;
    private const uint FOS_DONTADDTORECENT = 0x02000000;
    private const uint SIGDN_FILESYSPATH = 0x80058000;
    private const int UserCancelled = unchecked((int)0x800704C7);
    private const int WTSConnectState = 8;
    private const int WTSActive = 0;
    private const int WTSUserName = 5;
    private const int WTSDomainName = 7;
    private const int UOI_NAME = 2;
    private const uint DESKTOP_READOBJECTS = 0x0001;

    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool GetUserObjectInformationW(IntPtr handle, int index, StringBuilder data, int size, out int needed);
    [DllImport("wtsapi32.dll", ExactSpelling = true)]
    private static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int kind, out IntPtr data, out uint size);
    [DllImport("wtsapi32.dll", ExactSpelling = true)]
    private static extern void WTSFreeMemory(IntPtr data);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHCreateItemFromParsingName(
        string path, IntPtr bind, ref Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItem item);

    private static string ObjectName(IntPtr handle)
    {
        var name = new StringBuilder(256);
        int needed;
        return handle != IntPtr.Zero && GetUserObjectInformationW(handle, UOI_NAME, name, name.Capacity * 2, out needed)
            ? name.ToString() : null;
    }

    private static string SessionName(int session, int kind)
    {
        IntPtr data;
        uint size;
        if (!WTSQuerySessionInformationW(IntPtr.Zero, session, kind, out data, out size)) return null;
        try {
            if (data == IntPtr.Zero || size < 2 || size > 1024 || size % 2 != 0) return null;
            var value = Marshal.PtrToStringUni(data, (int)size / 2).TrimEnd('\0');
            return String.IsNullOrWhiteSpace(value) || value.IndexOf('\0') != -1 ? null : value;
        } finally {
            if (data != IntPtr.Zero) WTSFreeMemory(data);
        }
    }

    // Return only constant denial codes; never print desktop/account data.
    public static string InteractiveDenial()
    {
        if (!Environment.UserInteractive) return "user-interactive";
        if (Thread.CurrentThread.GetApartmentState() != ApartmentState.STA) return "apartment";
        int session;
        using (var process = Process.GetCurrentProcess()) { session = process.SessionId; }
        if (session <= 0) return "session-zero";
        IntPtr state;
        uint size;
        if (!WTSQuerySessionInformationW(IntPtr.Zero, session, WTSConnectState, out state, out size))
            return "session-query";
        try {
            if (state == IntPtr.Zero || size < sizeof(int)) return "session-query";
            if (Marshal.ReadInt32(state) != WTSActive) return "session-inactive";
        } finally {
            if (state != IntPtr.Zero) WTSFreeMemory(state);
        }
        if (!String.Equals(ObjectName(GetProcessWindowStation()), "WinSta0", StringComparison.OrdinalIgnoreCase))
            return "window-station";
        var current = ObjectName(GetThreadDesktop(GetCurrentThreadId()));
        if (!String.Equals(current, "Default", StringComparison.OrdinalIgnoreCase)) return "thread-desktop";
        var input = OpenInputDesktop(0, false, DESKTOP_READOBJECTS);
        if (input == IntPtr.Zero) return "input-desktop-access";
        try {
            if (!String.Equals(ObjectName(input), current, StringComparison.OrdinalIgnoreCase)) return "input-desktop";
        } finally {
            CloseDesktop(input);
        }

        var user = SessionName(session, WTSUserName);
        if (user == null) return "session-user";
        var domain = SessionName(session, WTSDomainName);
        if (domain == null) return "session-domain";
        try {
            var expected = new NTAccount(domain, user).Translate(typeof(SecurityIdentifier));
            using (var identity = WindowsIdentity.GetCurrent()) {
                return identity.User != null && identity.User.Equals(expected) ? null : "principal-mismatch";
            }
        } catch (SystemException) { return "principal-resolution"; }
    }

    public static string Pick(bool folder, string startFolder, string filterPattern, out string denial)
    {
        denial = null;
        var instance = Activator.CreateInstance(Type.GetTypeFromCLSID(CLSID_FileOpenDialog, true));
        IShellItem item = null;
        IShellItem start = null;
        IntPtr nativePath = IntPtr.Zero;
        IntPtr filter = IntPtr.Zero;
        IntPtr filterText = IntPtr.Zero;
        try {
            var dialog = (IFileDialog)instance;
            uint options;
            Marshal.ThrowExceptionForHR(dialog.GetOptions(out options));
            options &= ~(FOS_ALLOWMULTISELECT | FOS_PICKFOLDERS | FOS_FILEMUSTEXIST);
            options |= FOS_DONTADDTORECENT | FOS_NOCHANGEDIR | FOS_FORCEFILESYSTEM
                | FOS_PATHMUSTEXIST | FOS_NODEREFERENCELINKS | (folder ? FOS_PICKFOLDERS : FOS_FILEMUSTEXIST);
            Marshal.ThrowExceptionForHR(dialog.SetOptions(options));
            var iid = typeof(IShellItem).GUID;
            Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(startFolder, IntPtr.Zero, ref iid, out start));
            Marshal.ThrowExceptionForHR(dialog.SetFolder(start));
            if (!folder && !String.IsNullOrEmpty(filterPattern)) {
                filterText = Marshal.StringToCoTaskMemUni(filterPattern);
                filter = Marshal.AllocCoTaskMem(IntPtr.Size * 2);
                Marshal.WriteIntPtr(filter, 0, filterText);
                Marshal.WriteIntPtr(filter, IntPtr.Size, filterText);
                Marshal.ThrowExceptionForHR(dialog.SetFileTypes(1, filter));
            }
            denial = InteractiveDenial();
            if (denial != null) return null;
            Console.WriteLine("{\"status\":\"showing\"}");
            int status = dialog.Show(IntPtr.Zero);
            if (status == UserCancelled) return null;
            Marshal.ThrowExceptionForHR(status);
            Marshal.ThrowExceptionForHR(dialog.GetResult(out item));
            Marshal.ThrowExceptionForHR(item.GetDisplayName(SIGDN_FILESYSPATH, out nativePath));
            var path = Marshal.PtrToStringUni(nativePath);
            if (String.IsNullOrEmpty(path)) throw new InvalidOperationException();
            return path;
        } finally {
            if (nativePath != IntPtr.Zero) Marshal.FreeCoTaskMem(nativePath);
            if (item != null) Marshal.ReleaseComObject(item);
            if (start != null) Marshal.ReleaseComObject(start);
            Marshal.ReleaseComObject(instance);
            if (filter != IntPtr.Zero) Marshal.FreeCoTaskMem(filter);
            if (filterText != IntPtr.Zero) Marshal.FreeCoTaskMem(filterText);
        }
    }
}
'@
  Add-Type -TypeDefinition $source -Language CSharp
  $denial = [OrkevaWindowsNativePicker]::InteractiveDenial()
  if ($null -ne $denial) {
    [Console]::WriteLine((ConvertTo-Json @{ status = 'non-interactive'; diagnostic = $denial } -Compress))
    exit 0
  }
  if ($request.action -eq 'capability') {
    [Console]::WriteLine('{"status":"available"}')
    exit 0
  }
  if ($request.action -ne 'pick' -or -not $request.initialPath -or @('directory', 'file') -notcontains $request.mode) {
    [Console]::WriteLine('{"status":"unavailable"}')
    exit 0
  }
  $path = [OrkevaWindowsNativePicker]::Pick($request.mode -eq 'directory', $request.initialPath, $request.filterPattern, [ref]$denial)
  $result = if ($null -ne $denial) { @{ status = 'non-interactive'; diagnostic = $denial } }
    elseif ($null -eq $path) { @{ status = 'cancelled' } } else { @{ status = 'selected'; path = $path } }
  [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress))
} catch {
  [Console]::WriteLine('{"status":"unavailable"}')
}
`;

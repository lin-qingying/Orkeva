# Isolated CI feasibility probe; never loaded by Orkeva.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
  if (-not [Environment]::UserInteractive -or [System.Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {
    [Console]::WriteLine('{"status":"unavailable","reason":"no-interactive-desktop"}')
    exit 0
  }
  $source = @'
using System;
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

public static class OrkevaWindowsFolderDialog
{
    private static readonly Guid CLSID_FileOpenDialog = new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7");
    private const uint FOS_NOCHANGEDIR = 0x00000008;
    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;
    private const uint FOS_ALLOWMULTISELECT = 0x00000200;
    private const uint FOS_PATHMUSTEXIST = 0x00000800;
    private const uint FOS_DONTADDTORECENT = 0x02000000;
    private const uint FolderOptions = FOS_DONTADDTORECENT | FOS_NOCHANGEDIR | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST;
    private const uint SIGDN_FILESYSPATH = 0x80058000;
    private const int UserCancelled = unchecked((int)0x800704C7);

    private static object CreateDialog()
    {
        return Activator.CreateInstance(Type.GetTypeFromCLSID(CLSID_FileOpenDialog, true));
    }

    private static void Configure(IFileDialog dialog)
    {
        uint options;
        Marshal.ThrowExceptionForHR(dialog.GetOptions(out options));
        Marshal.ThrowExceptionForHR(dialog.SetOptions((options & ~FOS_ALLOWMULTISELECT) | FolderOptions));
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHCreateItemFromParsingName(
        string path, IntPtr bind, ref Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItem item);

    public static string Pick(string fixtureParent)
    {
        object instance = CreateDialog();
        IShellItem item = null;
        IShellItem startingFolder = null;
        IntPtr nativePath = IntPtr.Zero;
        try
        {
            var dialog = (IFileDialog)instance;
            Configure(dialog);
            // Test-only starting folder so UI Automation can select an actual row.
            var iid = typeof(IShellItem).GUID;
            Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(fixtureParent, IntPtr.Zero, ref iid, out startingFolder));
            Marshal.ThrowExceptionForHR(dialog.SetFolder(startingFolder));
            int status = dialog.Show(IntPtr.Zero);
            if (status == UserCancelled) return null;
            Marshal.ThrowExceptionForHR(status);
            Marshal.ThrowExceptionForHR(dialog.GetResult(out item));
            Marshal.ThrowExceptionForHR(item.GetDisplayName(SIGDN_FILESYSPATH, out nativePath));
            var path = Marshal.PtrToStringUni(nativePath);
            if (String.IsNullOrEmpty(path))
                throw new InvalidOperationException("Native folder dialog returned no filesystem path.");
            return path;
        }
        finally
        {
            if (nativePath != IntPtr.Zero) Marshal.FreeCoTaskMem(nativePath);
            if (item != null) Marshal.ReleaseComObject(item);
            if (startingFolder != null) Marshal.ReleaseComObject(startingFolder);
            Marshal.ReleaseComObject(instance);
        }
    }
}
'@
  Add-Type -TypeDefinition $source -Language CSharp
  $path = [OrkevaWindowsFolderDialog]::Pick($env:ORKEVA_PROBE_FIXTURE_PARENT)
  $result = if ($null -eq $path) { @{ status = 'cancelled' } } else { @{ status = 'selected'; path = $path } }
  [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress))
} catch {
  $errorCode = $_.Exception.GetBaseException().HResult
  [Console]::WriteLine((ConvertTo-Json -InputObject @{ status = 'unavailable'; reason = 'native-dialog-error'; hresult = $errorCode } -Compress))
}

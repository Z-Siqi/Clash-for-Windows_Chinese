param([Parameter(Mandatory = $true)][ValidateSet('Install','Remove')][string]$Action)
$ErrorActionPreference = 'Stop'

# PnPUtil can update an existing driver but cannot create a root network device.
# Use the system SetupAPI directly. The WDK's DevCon is not redistributable.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class CfwTapDriver {
    [StructLayout(LayoutKind.Sequential)]
    private struct Device {
        public int Size;
        public Guid Class;
        public uint Instance;
        public IntPtr Reserved;
    }
    [DllImport("setupapi.dll", SetLastError=true)]
    private static extern IntPtr SetupDiCreateDeviceInfoList(ref Guid type, IntPtr parent);
    [DllImport("setupapi.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    private static extern bool SetupDiCreateDeviceInfo(IntPtr list, string name, ref Guid type, string description, IntPtr parent, int flags, ref Device device);
    [DllImport("setupapi.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    private static extern bool SetupDiSetDeviceRegistryProperty(IntPtr list, ref Device device, int property, byte[] data, int count);
    [DllImport("setupapi.dll", SetLastError=true)]
    private static extern bool SetupDiCallClassInstaller(int action, IntPtr list, ref Device device);
    [DllImport("setupapi.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    private static extern bool SetupDiGetDeviceInstanceId(IntPtr list, ref Device device, StringBuilder id, int size, out int needed);
    [DllImport("setupapi.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    private static extern bool SetupDiOpenDeviceInfo(IntPtr list, string id, IntPtr parent, int flags, ref Device device);
    [DllImport("setupapi.dll")]
    private static extern bool SetupDiDestroyDeviceInfoList(IntPtr list);
    [DllImport("newdev.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    private static extern bool UpdateDriverForPlugAndPlayDevices(IntPtr parent, string hardware, string inf, int flags, out bool reboot);

    private static void Check(bool ok) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    public static string Apply(string inf, string removeId) {
        Guid net = new Guid("4D36E972-E325-11CE-BFC1-08002BE10318");
        IntPtr list = SetupDiCreateDeviceInfoList(ref net, IntPtr.Zero);
        Check(list != new IntPtr(-1));
        const int RegisterDevice = 0x19, Remove = 5, GenerateId = 1, HardwareId = 1;
        try {
            Device device = new Device { Size = Marshal.SizeOf(typeof(Device)) };
            if (!String.IsNullOrEmpty(removeId)) {
                Check(SetupDiOpenDeviceInfo(list, removeId, IntPtr.Zero, 0, ref device));
                Check(SetupDiCallClassInstaller(Remove, list, ref device));
                return "";
            }
            Check(SetupDiCreateDeviceInfo(list, "Net", ref net, null, IntPtr.Zero, GenerateId, ref device));
            byte[] multi = Encoding.Unicode.GetBytes("tap0901\0\0");
            Check(SetupDiSetDeviceRegistryProperty(list, ref device, HardwareId, multi, multi.Length));
            Check(SetupDiCallClassInstaller(RegisterDevice, list, ref device));
            try {
                int needed;
                StringBuilder id = new StringBuilder(256);
                Check(SetupDiGetDeviceInstanceId(list, ref device, id, id.Capacity, out needed));
                bool reboot;
                Check(UpdateDriverForPlugAndPlayDevices(IntPtr.Zero, "tap0901", inf, 0, out reboot));
                return id.ToString();
            } catch {
                SetupDiCallClassInstaller(Remove, list, ref device);
                throw;
            }
        } finally { SetupDiDestroyDeviceInfoList(list); }
    }
}
'@

if ($Action -eq 'Remove') {
    $adapter = @(Get-CimInstance -ClassName Win32_NetworkAdapter -Filter "NetConnectionID='cfw-tap' AND ServiceName='tap0901'")
    if ($adapter.Count -ne 1 -or -not $adapter[0].PNPDeviceID) { throw 'Cannot identify the cfw-tap device.' }
    [void][CfwTapDriver]::Apply('', $adapter[0].PNPDeviceID)
    exit 0
}

$inf = Join-Path $PSScriptRoot 'tap-9.27.0\OemVista.inf'
if (-not (Test-Path -LiteralPath $inf -PathType Leaf)) { throw 'Missing TAP package.' }
[CfwTapDriver]::Apply($inf, '')

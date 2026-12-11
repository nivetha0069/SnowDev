# Replaces a Windows program's own icon (its first icon group) with the images of an .ico file.
# The taskbar, Task Manager and Explorer fall back to this icon whenever they can't match a running window to a
# shortcut, so without it a packaged Electron app shows Electron's icon there. Uses Windows' resource API: nothing
# to install. Run by package-win.mjs:  set-exe-icon.ps1 -Exe <path to .exe> -Icon <path to .ico>
param([Parameter(Mandatory = $true)][string]$Exe, [Parameter(Mandatory = $true)][string]$Icon)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class ExeIcon {
    const int RT_ICON = 3, RT_GROUP_ICON = 14;
    const uint LOAD_LIBRARY_AS_DATAFILE = 0x2;

    delegate bool EnumNameProc(IntPtr module, IntPtr type, IntPtr name, IntPtr param);
    delegate bool EnumLangProc(IntPtr module, IntPtr type, IntPtr name, ushort lang, IntPtr param);

    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);
    [DllImport("kernel32", SetLastError = true)] static extern bool FreeLibrary(IntPtr module);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool EnumResourceNames(IntPtr module, IntPtr type, EnumNameProc proc, IntPtr param);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool EnumResourceLanguages(IntPtr module, IntPtr type, IntPtr name, EnumLangProc proc, IntPtr param);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
    [DllImport("kernel32", SetLastError = true)] static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort lang, byte[] data, uint size);
    [DllImport("kernel32", SetLastError = true)] static extern bool EndUpdateResource(IntPtr update, bool discard);

    static bool IsId(IntPtr p) { return ((ulong)p.ToInt64() >> 16) == 0; }

    /// The program's first icon group (the one Windows shows) and its language: a number, or a name.
    static void FirstGroup(string exe, out int id, out string name, out ushort lang) {
        var ids = new List<int>(); var names = new List<string>(); ushort found = 1033;
        IntPtr module = LoadLibraryEx(exe, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
        if (module == IntPtr.Zero) throw new Exception("Can't open " + exe + " (error " + Marshal.GetLastWin32Error() + ").");
        try {
            EnumResourceNames(module, (IntPtr)RT_GROUP_ICON, (m, t, n, p) => {
                if (IsId(n)) ids.Add(n.ToInt32()); else names.Add(Marshal.PtrToStringUni(n));
                return true;
            }, IntPtr.Zero);
            names.Sort(StringComparer.Ordinal); ids.Sort();
            // Named groups sort before numbered ones in a program's resources.
            id = names.Count > 0 ? -1 : (ids.Count > 0 ? ids[0] : 1);
            name = names.Count > 0 ? names[0] : null;
            IntPtr key = name != null ? Marshal.StringToHGlobalUni(name) : (IntPtr)id;
            try {
                bool first = true;
                EnumResourceLanguages(module, (IntPtr)RT_GROUP_ICON, key, (m, t, n, l, p) => { if (first) { found = l; first = false; } return true; }, IntPtr.Zero);
            } finally { if (name != null) Marshal.FreeHGlobal(key); }
            lang = found;
        } finally { FreeLibrary(module); }
    }

    public static string Set(string exe, byte[] ico) {
        if (ico.Length < 6 || BitConverter.ToUInt16(ico, 0) != 0 || BitConverter.ToUInt16(ico, 2) != 1) throw new Exception("Not an .ico file.");
        int count = BitConverter.ToUInt16(ico, 4);
        if (count < 1 || ico.Length < 6 + 16 * count) throw new Exception("The .ico file has no images.");
        int id; string name; ushort lang;
        FirstGroup(exe, out id, out name, out lang);

        // The group: the .ico's directory, with each image's file offset replaced by its resource number.
        var group = new byte[6 + 14 * count];
        Array.Copy(ico, 0, group, 0, 6);
        var images = new List<byte[]>();
        for (int i = 0; i < count; i++) {
            int entry = 6 + 16 * i;
            int size = BitConverter.ToInt32(ico, entry + 8), offset = BitConverter.ToInt32(ico, entry + 12);
            if (offset < 0 || size < 0 || offset + size > ico.Length) throw new Exception("The .ico file is cut short.");
            var image = new byte[size];
            Array.Copy(ico, offset, image, 0, size);
            images.Add(image);
            Array.Copy(ico, entry, group, 6 + 14 * i, 12);
            BitConverter.GetBytes((ushort)(i + 1)).CopyTo(group, 6 + 14 * i + 12);
        }

        IntPtr update = BeginUpdateResource(exe, false);
        if (update == IntPtr.Zero) throw new Exception("Can't change " + exe + " (error " + Marshal.GetLastWin32Error() + "). Is it running?");
        IntPtr key = name != null ? Marshal.StringToHGlobalUni(name) : (IntPtr)id;
        try {
            for (int i = 0; i < count; i++) {
                if (!UpdateResource(update, (IntPtr)RT_ICON, (IntPtr)(i + 1), lang, images[i], (uint)images[i].Length)) throw new Exception("Writing image " + (i + 1) + " failed (error " + Marshal.GetLastWin32Error() + ").");
            }
            if (!UpdateResource(update, (IntPtr)RT_GROUP_ICON, key, lang, group, (uint)group.Length)) throw new Exception("Writing the icon group failed (error " + Marshal.GetLastWin32Error() + ").");
        } catch { EndUpdateResource(update, true); throw; }
        finally { if (name != null) Marshal.FreeHGlobal(key); }
        if (!EndUpdateResource(update, false)) throw new Exception("Saving " + exe + " failed (error " + Marshal.GetLastWin32Error() + ").");
        return count + " images into icon group " + (name ?? id.ToString()) + " (language " + lang + ")";
    }
}
'@

$done = [ExeIcon]::Set((Resolve-Path -LiteralPath $Exe).Path, [System.IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Icon).Path))
Write-Output "icon: $done"

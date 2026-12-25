# Starts the app from a packaged zip the way a user would and fails unless its window opens and stays
# open. "The process is still running" is not enough: a startup failure shows a message box
# (`show_fatal_error`), which keeps the process alive until somebody closes it.
#
#   pwsh -NoProfile -File smoke-test.ps1 -ZipPath NotelikeusRust-<version>-<target>.zip
#
# The app gets a throwaway data folder and an unreachable loopback backend, so a release package with
# the hosted service compiled in still touches no real account or data.
param(
    [Parameter(Mandatory)] [string] $ZipPath,
    # Run install.ps1 and start the installed copy. This replaces any copy installed for this user.
    [switch] $Install,
    [string] $ScreenshotPath,
    [int] $WindowTimeoutSeconds = 60,
    [int] $StaySeconds = 15
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class SmokeWindows {
    public class Info { public IntPtr Handle; public string Title; public string Class; public int Left, Top, Width, Height; }

    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    delegate bool EnumProc(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr param);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr dialog, int id);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr size, StringBuilder text);
    [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr window);

    public static Info[] Visible(int processId) {
        var found = new List<Info>();
        EnumWindows((window, param) => {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != processId || !IsWindowVisible(window)) return true;
            var title = new StringBuilder(256);
            var name = new StringBuilder(256);
            Rect rect;
            GetWindowTextW(window, title, title.Capacity);
            GetClassNameW(window, name, name.Capacity);
            GetWindowRect(window, out rect);
            found.Add(new Info { Handle = window, Title = title.ToString(), Class = name.ToString(),
                Left = rect.Left, Top = rect.Top, Width = rect.Right - rect.Left, Height = rect.Bottom - rect.Top });
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    // The text of a message box is its static control, id 0xFFFF; WM_GETTEXT reads it across processes.
    public static string MessageBoxText(IntPtr dialog) {
        var text = new StringBuilder(4096);
        SendMessageW(GetDlgItem(dialog, 0xFFFF), 0x000D, (IntPtr)text.Capacity, text);
        return text.ToString();
    }
}
'@

# The app's window, or $null while there is none. Throws when the app has exited or shows an error.
function Get-AppWindow([Diagnostics.Process] $Process) {
    if ($Process.HasExited) { throw "The app exited with code $($Process.ExitCode) instead of staying open." }
    $windows = [SmokeWindows]::Visible($Process.Id)
    # The error box has the same title as the app's window; only its class (#32770) tells them apart.
    $dialog = $windows | Where-Object { $_.Class -eq '#32770' } | Select-Object -First 1
    if ($dialog) { throw "The app showed an error instead of starting: $([SmokeWindows]::MessageBoxText($dialog.Handle))" }
    $windows | Where-Object { $_.Title -eq 'Notelikeus' -and $_.Width -gt 100 -and $_.Height -gt 100 } | Select-Object -First 1
}

function Save-Screenshot([string] $Path) {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = [Drawing.Bitmap]::new($screen.Width, $screen.Height)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen($screen.Location, [Drawing.Point]::Empty, $screen.Size)
        $bitmap.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

$work = Join-Path ([IO.Path]::GetTempPath()) "notelikeus-smoke-$([guid]::NewGuid().ToString('N'))"
$unpacked = Join-Path $work 'package'
$dataDir = Join-Path $work 'data'
$environment = @{
    NLK_RUST_DATA_DIR    = $dataDir
    NLK_SUPABASE_URL     = 'http://127.0.0.1:9'
    NLK_SUPABASE_KEY     = 'smoke-test'
    NLK_ATTACHMENTS_URL  = 'http://127.0.0.1:9'
    NLK_CAPTCHA_PAGE_URL = 'http://127.0.0.1:9'
}
$saved = @{}
$process = $null
try {
    New-Item -ItemType Directory -Path $unpacked | Out-Null
    Expand-Archive -LiteralPath $ZipPath -DestinationPath $unpacked
    $exe = Join-Path $unpacked 'notelikeus.exe'
    if ($Install) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $unpacked 'install.ps1')
        if ($LASTEXITCODE -ne 0) { throw "install.ps1 failed with exit code $LASTEXITCODE" }
        $exe = Join-Path $env:LOCALAPPDATA 'Programs\NotelikeusRust\notelikeus.exe'
    }
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "No executable at $exe" }

    foreach ($name in $environment.Keys) {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $environment[$name], 'Process')
    }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $process = Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) -PassThru
    $null = $process.Handle # Keeps ExitCode readable after the process ends.

    while (-not ($window = Get-AppWindow $process)) {
        if ($clock.Elapsed.TotalSeconds -gt $WindowTimeoutSeconds) {
            throw "The app is running but opened no window within $WindowTimeoutSeconds seconds."
        }
        Start-Sleep -Milliseconds 250
    }
    Write-Host ("Window '{0}' ({1}x{2}) opened after {3:N1}s." -f $window.Title, $window.Width, $window.Height, $clock.Elapsed.TotalSeconds)

    $clock.Restart()
    while ($clock.Elapsed.TotalSeconds -lt $StaySeconds) {
        Start-Sleep -Milliseconds 500
        $window = Get-AppWindow $process
        if (-not $window) { throw 'The app closed its window by itself.' }
    }
    if ([SmokeWindows]::IsHungAppWindow($window.Handle)) { throw 'The window stopped responding.' }
    if (-not (Test-Path -LiteralPath (Join-Path $dataDir 'data-key.protected') -PathType Leaf)) {
        throw 'The app did not create its DPAPI-protected data key.'
    }
    Write-Host "$exe started, kept its window open for ${StaySeconds}s and created its data key."
}
finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
    if ($process) {
        if ($ScreenshotPath) {
            # Evidence only: a runner without a readable desktop must not hide the real result.
            try { Save-Screenshot $ScreenshotPath } catch { Write-Warning "No screenshot: $_" }
        }
        if (-not $process.HasExited) {
            $process.Kill()
            $process.WaitForExit()
        }
    }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

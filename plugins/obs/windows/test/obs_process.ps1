<#
  Starts and stops the portable test OBS for the StreamWizard plugin load
  test (SWIRL-100). Called by scripts/obs-plugin/windows-load-test.sh.

  Only ever acts on the process it started, identified by PID *and* its
  executable path (-Exe, the portable obs64.exe). Any other obs64.exe, the
  user's installed OBS included, is never stopped, signalled or touched.

    -Action preflight -Exe <obs64.exe> [-Port 4466] [-CheckPortFree 1]
        exit 0 if no process runs from -Exe (and nothing listens on -Port),
        else 2
    -Action start -Exe <obs64.exe> [-SetEnv NAME=VALUE]
        starts it in its bin\64bit dir with --portable --multi
        --disable-updater --disable-missing-files-check --verbose; prints
        "pid=<PID>". -SetEnv: one environment variable for that OBS only
        (its name must start with SWL_PLUGIN_, e.g. SWL_PLUGIN_TRACE_DIR,
        SWIRL-194); nothing else gets it
    -Action stop -Exe <obs64.exe> -ObsPid <PID> [-GraceS 15]
        CloseMainWindow(), waits up to -GraceS s, then kills only that PID;
        prints "stop=graceful|forced|gone"; exit 3 if PID is not -Exe
#>
param(
    [Parameter(Mandatory = $true)][ValidateSet('preflight', 'start', 'stop')][string]$Action,
    [Parameter(Mandatory = $true)][string]$Exe,
    [int]$ObsPid = 0,
    [int]$Port = 4466,
    [int]$CheckPortFree = 1,
    [int]$GraceS = 15,
    [string]$SetEnv = ''
)

$ErrorActionPreference = 'Stop'

function Say([string]$msg) { Write-Output "[obs-process] $msg" }

function Get-ExePath([int]$id) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
    if ($p) { return $p.ExecutablePath }
    return $null
}

# What a process that does not exit shows: a dialog, or a hung UI thread.
function Show-Windows([int]$id) {
    Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class SwlWin {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
}
'@
    $script:wins = @()
    [void][SwlWin]::EnumWindows({ param($h, $l)
            $o = 0; [void][SwlWin]::GetWindowThreadProcessId($h, [ref]$o)
            if ($o -eq $id -and [SwlWin]::IsWindowVisible($h)) {
                $t = New-Object Text.StringBuilder 256
                [void][SwlWin]::GetWindowText($h, $t, 256)
                $script:wins += "window '$t' hung=$([SwlWin]::IsHungAppWindow($h))"
            }
            $true }, [IntPtr]::Zero)
    if ($script:wins.Count -eq 0) { Say "PID ${id}: no visible window" }
    foreach ($w in $script:wins) { Say "PID ${id}: $w" }
}

$Exe = [System.IO.Path]::GetFullPath($Exe)

switch ($Action) {
    'preflight' {
        # Read-only: list processes started from our portable obs64.exe.
        $ours = @(Get-CimInstance Win32_Process -Filter "Name = 'obs64.exe'" |
                Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -eq $Exe) })
        if ($ours.Count -gt 0) {
            Say ("portable OBS already running: PID " + (($ours | ForEach-Object { $_.ProcessId }) -join ', '))
            exit 2
        }
        if ($CheckPortFree -ne 0) {
            $listen = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
            if ($listen.Count -gt 0) {
                $owner = $listen[0].OwningProcess
                Say "port $Port is already in use by PID $owner ($(Get-ExePath $owner))"
                exit 2
            }
        }
        exit 0
    }
    'start' {
        if (-not (Test-Path -LiteralPath $Exe)) { Say "no $Exe"; exit 1 }
        $dir = Split-Path -Parent $Exe
        if ($SetEnv -ne '') {
            $eq = $SetEnv.IndexOf('=')
            $name = if ($eq -gt 0) { $SetEnv.Substring(0, $eq) } else { '' }
            if ($name -cnotmatch '^SWL_PLUGIN_[A-Z0-9_]+$') { Say "-SetEnv: not a SWL_PLUGIN_* variable"; exit 1 }
            # This PowerShell process only: Start-Process passes it on to OBS.
            [Environment]::SetEnvironmentVariable($name, $SetEnv.Substring($eq + 1), 'Process')
            Say "OBS starts with $name set"
        }
        $p = Start-Process -FilePath $Exe -WorkingDirectory $dir -PassThru -WindowStyle Minimized `
            -ArgumentList @('--portable', '--multi', '--disable-updater', '--disable-missing-files-check', '--verbose')
        Write-Output "pid=$($p.Id)"
        exit 0
    }
    'stop' {
        if ($ObsPid -le 0) { Say 'no -ObsPid'; exit 1 }
        $p = Get-Process -Id $ObsPid -ErrorAction SilentlyContinue
        if (-not $p) { Write-Output 'stop=gone'; exit 0 }
        $path = Get-ExePath $ObsPid
        if (-not $path -or ($path -ne $Exe)) {
            Say "PID $ObsPid is '$path', not $Exe; not touching it"
            exit 3
        }
        $closed = $p.CloseMainWindow()
        if (-not $closed) { Say "PID ${ObsPid}: no main window to close" }
        if ($p.WaitForExit($GraceS * 1000)) {
            Write-Output 'stop=graceful'
            exit 0
        }
        # Same check right before the kill: still our portable OBS.
        $path = Get-ExePath $ObsPid
        if ($path -and ($path -eq $Exe)) {
            Show-Windows $ObsPid
            Say "PID $ObsPid did not exit in $GraceS s; killing that PID only"
            Stop-Process -Id $ObsPid -Force
            [void]$p.WaitForExit(5000)
        }
        Write-Output 'stop=forced'
        exit 0
    }
}

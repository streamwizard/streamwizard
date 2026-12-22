<#
  SWIRL-101 glass-to-glass latency test in the portable test OBS, over
  obs-websocket (127.0.0.1, auth off). Run by
  scripts/obs-plugin/windows-latency-test.sh, one action per call:

    -Action list-monitors
        creates a temporary Display Capture (monitor_capture) in a temporary
        scene, prints every monitor it offers as "monitor [i] <name>", removes
        both again
    -Action prepare -KeysFile <file> -RecDir <dir> [-Fps 30] [-Monitor <text>]
            [-CaptureMethod -1|0|1|2] [-NoDisplay 0|1] [-LiveTimeoutS 90]
        1920x1080 canvas at -Fps (30 or 60); MKV recording, track 1 only,
        into -RecDir; scene 'swl-latency' with
          swl-latency-plugin   StreamWizard source, the output key, LEFT half
                               (960x1080, stretched), MUTED, track 1 only
          swl-latency-display  Display Capture of the monitor whose name
                               contains -Monitor (or "#<i>" for the i-th of
                               list-monitors), cursor off, RIGHT half
                               (960x1080, stretched); left out with -NoDisplay 1
        -CaptureMethod: -1 the source's default, 0 auto, 1 DXGI, 2 WGC.
        Waits until the display capture and the plugin source show video.
    -Action record-start     checks again, then StartRecord
    -Action record-stop      StopRecord; prints "path=<recording>"

  Audio monitoring: every input is set to and checked for
  OBS_MONITORING_TYPE_NONE; any other value fails the run. Monitoring is
  never turned on. The plugin source is muted as well (the test needs no
  audio).

  -KeysFile holds output keys, one per line (the first one is used); it is
  deleted as soon as it is read. The key is never printed.
  Exit 0 on success, 1 on failure.
#>
param(
    [Parameter(Mandatory = $true)][ValidateSet('list-monitors', 'prepare', 'record-start', 'record-stop')][string]$Action,
    [int]$Port = 4466,
    [int]$ObsPid = 0,
    [string]$KeysFile = '',
    [string]$RecDir = '',
    [ValidateSet(30, 60)][int]$Fps = 30,
    [string]$Monitor = 'LG HDR 4K',
    [ValidateRange(-1, 2)][int]$CaptureMethod = -1,
    [ValidateRange(0, 1)][int]$NoDisplay = 0,
    [int]$LiveTimeoutS = 90,
    [int]$TimeoutS = 60
)

$ErrorActionPreference = 'Stop'
$PluginKind = 'streamwizard_source'
$DisplayKind = 'monitor_capture'
$Scene = 'swl-latency'
$ListScene = 'swl-latency-list'
$PluginName = 'swl-latency-plugin'
$DisplayName = 'swl-latency-display'
$ListName = 'swl-latency-list-display'
$MonitorNone = 'OBS_MONITORING_TYPE_NONE'
$CanvasW = 1920
$CanvasH = 1080
$RequestTimeoutMs = 15000
$None = [System.Threading.CancellationToken]::None

class TestFailure : System.Exception {
    TestFailure([string]$msg) : base($msg) {}
}

function Fail([string]$msg) { throw [TestFailure]::new($msg) }

function Say([string]$msg) { Write-Output "[latency] $msg" }

function Check([bool]$condition, [string]$msg) {
    if (-not $condition) { Fail $msg }
    Say "ok: $msg"
}

function Assert-ObsAlive {
    if ($ObsPid -gt 0 -and -not (Get-Process -Id $ObsPid -ErrorAction SilentlyContinue)) {
        Fail 'OBS exited'
    }
}

function Connect-Obs([string]$url, [datetime]$deadline) {
    $last = $null
    while ((Get-Date) -lt $deadline) {
        Assert-ObsAlive
        $ws = New-Object System.Net.WebSockets.ClientWebSocket
        $ws.Options.AddSubProtocol('obswebsocket.json')
        try {
            $task = $ws.ConnectAsync([Uri]$url, $None)
            if ($task.Wait(5000) -and $ws.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
                return $ws
            }
            $last = 'connect timed out'
        } catch {
            $last = $_.Exception.GetBaseException().Message
        }
        $ws.Dispose()
        Start-Sleep -Seconds 1
    }
    Fail "obs-websocket not reachable at ${url}: $last"
}

function Receive-Json($ws) {
    $buffer = New-Object byte[] 65536
    $stream = New-Object System.IO.MemoryStream
    do {
        $task = $ws.ReceiveAsync([ArraySegment[byte]]::new($buffer), $None)
        if (-not $task.Wait($RequestTimeoutMs)) { Fail 'no message from obs-websocket in time' }
        $result = $task.Result
        if ($result.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) {
            Fail "obs-websocket closed the connection: $($result.CloseStatus) $($result.CloseStatusDescription)"
        }
        $stream.Write($buffer, 0, $result.Count)
    } while (-not $result.EndOfMessage)
    return [System.Text.Encoding]::UTF8.GetString($stream.ToArray()) | ConvertFrom-Json
}

function Send-Json($ws, $message) {
    $json = ConvertTo-Json -InputObject $message -Depth 10 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $task = $ws.SendAsync([ArraySegment[byte]]::new($bytes), [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $None)
    if (-not $task.Wait($RequestTimeoutMs)) { Fail 'send to obs-websocket timed out' }
}

# Never puts request data (it may hold a key) into an error message.
function Invoke-Raw($ws, [string]$type, [hashtable]$data) {
    $id = [guid]::NewGuid().ToString('N')
    Send-Json $ws @{ op = 6; d = @{ requestType = $type; requestId = $id; requestData = $data } }
    while ($true) {
        $msg = Receive-Json $ws
        if ($msg.op -eq 7 -and $msg.d.requestId -eq $id) { return $msg.d }
    }
}

function Invoke-Request($ws, [string]$type, [hashtable]$data = @{}) {
    $d = Invoke-Raw $ws $type $data
    # 207 = NotReady: obs-websocket answers it while OBS is still starting (or
    # switching scene collections). Seen on a fresh start: wait, do not fail.
    $until = (Get-Date).AddSeconds(30)
    while (-not $d.requestStatus.result -and $d.requestStatus.code -eq 207 -and (Get-Date) -lt $until) {
        Start-Sleep -Milliseconds 500
        $d = Invoke-Raw $ws $type $data
    }
    if (-not $d.requestStatus.result) { Fail "$type failed: code $($d.requestStatus.code)" }
    return $d.responseData
}

# $null when the request fails (e.g. monitor type of an input without audio).
function Try-Request($ws, [string]$type, [hashtable]$data = @{}) {
    $d = Invoke-Raw $ws $type $data
    if (-not $d.requestStatus.result) { return $null }
    return $d.responseData
}

function Open-Obs {
    $ws = Connect-Obs "ws://127.0.0.1:$Port" (Get-Date).AddSeconds($TimeoutS)
    $hello = Receive-Json $ws
    if ($hello.op -ne 0) { Fail "expected Hello (op 0), got op $($hello.op)" }
    if ($hello.d.authentication) { Fail 'obs-websocket wants authentication; the test config was not used' }
    Send-Json $ws @{ op = 1; d = @{ rpcVersion = 1; eventSubscriptions = 0 } }
    $identified = Receive-Json $ws
    if ($identified.op -ne 2) { Fail "expected Identified (op 2), got op $($identified.op)" }
    return $ws
}

function Close-Obs($ws) {
    if (-not $ws) { return }
    try {
        if ($ws.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
            [void]$ws.CloseAsync([System.Net.WebSockets.WebSocketCloseStatus]::NormalClosure, 'done', $None).Wait(3000)
        }
    } catch {}
    $ws.Dispose()
}

# Every input that has audio must have monitoring NONE. Sets NONE on any
# input of this test that differs (never anything else) and fails on any
# other input that monitors.
function Assert-MonitoringOff($ws) {
    $inputs = @((Invoke-Request $ws 'GetInputList').inputs)
    $n = 0
    foreach ($i in $inputs) {
        $r = Try-Request $ws 'GetInputAudioMonitorType' @{ inputName = $i.inputName }
        if ($null -eq $r) { continue }
        if ($r.monitorType -ne $MonitorNone) {
            if ($i.inputName -eq $PluginName -or $i.inputName -eq $DisplayName -or $i.inputName -eq $ListName) {
                [void](Invoke-Request $ws 'SetInputAudioMonitorType' @{ inputName = $i.inputName; monitorType = $MonitorNone })
                $r = Invoke-Request $ws 'GetInputAudioMonitorType' @{ inputName = $i.inputName }
            }
            if ($r.monitorType -ne $MonitorNone) { Fail "input '$($i.inputName)' monitors audio ($($r.monitorType))" }
        }
        $n++
    }
    Check ($n -ge 0) "audio monitoring OFF ($MonitorNone) on all $n audio input(s)"
}

function Assert-PluginAudio($ws) {
    $got = (Invoke-Request $ws 'GetInputAudioTracks' @{ inputName = $PluginName }).inputAudioTracks
    foreach ($k in 1..6) {
        $want = ($k -eq 1)
        if ([bool]$got."$k" -ne $want) { Fail "'$PluginName' audio track $k is $($got."$k"), want $want" }
    }
    $m = (Invoke-Request $ws 'GetInputMute' @{ inputName = $PluginName }).inputMuted
    Check ([bool]$m) "'$PluginName' muted, audio on track 1 only"
}

function Item-Id($ws, [string]$scene, [string]$name) {
    return (Invoke-Request $ws 'GetSceneItemId' @{ sceneName = $scene; sourceName = $name }).sceneItemId
}

function Place($ws, [string]$name, [int]$x) {
    $id = Item-Id $ws $Scene $name
    [void](Invoke-Request $ws 'SetSceneItemTransform' @{
            sceneName          = $Scene
            sceneItemId        = $id
            sceneItemTransform = @{
                positionX       = $x
                positionY       = 0
                alignment       = 5
                boundsType      = 'OBS_BOUNDS_STRETCH'
                boundsAlignment = 0
                boundsWidth     = $CanvasW / 2
                boundsHeight    = $CanvasH
            }
        })
}

function Source-Size($ws, [string]$scene, [string]$name) {
    $id = Item-Id $ws $scene $name
    $t = (Invoke-Request $ws 'GetSceneItemTransform' @{ sceneName = $scene; sceneItemId = $id }).sceneItemTransform
    return @([int]$t.sourceWidth, [int]$t.sourceHeight)
}

function Profile-Param($ws, [string]$cat, [string]$name) {
    $r = Invoke-Request $ws 'GetProfileParameter' @{ parameterCategory = $cat; parameterName = $name }
    if ($null -ne $r.parameterValue) { return [string]$r.parameterValue }
    return [string]$r.defaultParameterValue
}

function Set-ProfileParam($ws, [string]$cat, [string]$name, [string]$value) {
    [void](Invoke-Request $ws 'SetProfileParameter' @{ parameterCategory = $cat; parameterName = $name; parameterValue = $value })
    $got = Profile-Param $ws $cat $name
    if ($got -ne $value) { Fail "profile $cat/$name is '$got', want '$value'" }
}

# The monitor list of a monitor_capture input: @(@{name; value; enabled}).
# OBS 32 on Windows calls the property "monitor_id" (a device path); older
# versions "monitor" (an index).
function Monitor-Items($ws, [string]$name) {
    foreach ($prop in @('monitor_id', 'monitor')) {
        $r = Try-Request $ws 'GetInputPropertiesListPropertyItems' @{ inputName = $name; propertyName = $prop }
        if ($null -ne $r -and @($r.propertyItems).Count -gt 0) {
            $items = @()
            foreach ($it in @($r.propertyItems)) {
                $items += , @{ name = [string]$it.itemName; value = $it.itemValue; enabled = [bool]$it.itemEnabled; prop = $prop }
            }
            return , $items
        }
    }
    Fail "input '$name' lists no monitors (property monitor_id / monitor)"
}

function Print-Monitors($items) {
    for ($i = 0; $i -lt $items.Count; $i++) {
        Say ("monitor [{0}] {1}{2}" -f $i, $items[$i].name, $(if ($items[$i].enabled) { '' } else { ' (disabled)' }))
    }
}

function Pick-Monitor($items, [string]$want) {
    if ($want -match '^#(\d+)$') {
        $i = [int]$Matches[1]
        if ($i -ge $items.Count) { Fail "no monitor #$i ($($items.Count) monitors)" }
        return $items[$i]
    }
    $hits = @($items | Where-Object { $_.name.IndexOf($want, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
    if ($hits.Count -eq 0) { Fail "no monitor whose name contains '$want' (set SWL_G2G_MONITOR; see the list above)" }
    if ($hits.Count -gt 1) { Say "warning: $($hits.Count) monitors match '$want'; using the first" }
    return $hits[0]
}

function Do-ListMonitors {
    $ws = Open-Obs
    try {
        $kinds = @((Invoke-Request $ws 'GetInputKindList' @{ unversioned = $true }).inputKinds)
        Check ($kinds -contains $DisplayKind) "input kind $DisplayKind is registered"
        $scenes = @((Invoke-Request $ws 'GetSceneList').scenes | ForEach-Object { $_.sceneName })
        if (-not ($scenes -contains $ListScene)) { [void](Invoke-Request $ws 'CreateScene' @{ sceneName = $ListScene }) }
        [void](Invoke-Request $ws 'CreateInput' @{
                sceneName = $ListScene; inputName = $ListName; inputKind = $DisplayKind
                inputSettings = @{ capture_cursor = $false }; sceneItemEnabled = $false
            })
        try {
            $items = Monitor-Items $ws $ListName
            Print-Monitors $items
            Say "property: $($items[0].prop)"
        } finally {
            [void](Try-Request $ws 'RemoveInput' @{ inputName = $ListName })
            [void](Try-Request $ws 'RemoveScene' @{ sceneName = $ListScene })
        }
    } finally {
        Close-Obs $ws
    }
}

function Do-Prepare {
    if (-not $KeysFile) { Fail '-KeysFile is required for prepare' }
    if (-not $RecDir) { Fail '-RecDir is required for prepare' }
    $keys = @(Get-Content -LiteralPath $KeysFile | Where-Object { $_.Trim() -ne '' })
    Remove-Item -LiteralPath $KeysFile -Force
    if ($keys.Count -lt 1) { Fail 'no output key in the keys file (does the account have an active output key?)' }
    $key = $keys[0].Trim()
    $keys = $null
    Say "ok: read the output key; the keys file is deleted"

    $ws = Open-Obs
    try {
        $version = Invoke-Request $ws 'GetVersion'
        Say ("OBS {0} / obs-websocket {1}" -f $version.obsVersion, $version.obsWebSocketVersion)
        $kinds = @((Invoke-Request $ws 'GetInputKindList' @{ unversioned = $true }).inputKinds)
        Check ($kinds -contains $PluginKind) "input kind $PluginKind is registered"
        if (-not $NoDisplay) { Check ($kinds -contains $DisplayKind) "input kind $DisplayKind is registered" }
        Check (-not (Invoke-Request $ws 'GetRecordStatus').outputActive) 'not recording yet'

        $v = Invoke-Request $ws 'GetVideoSettings'
        if ($v.baseWidth -ne $CanvasW -or $v.baseHeight -ne $CanvasH -or $v.outputWidth -ne $CanvasW -or
            $v.outputHeight -ne $CanvasH -or $v.fpsNumerator -ne $Fps -or $v.fpsDenominator -ne 1) {
            [void](Invoke-Request $ws 'SetVideoSettings' @{
                    baseWidth = $CanvasW; baseHeight = $CanvasH; outputWidth = $CanvasW; outputHeight = $CanvasH
                    fpsNumerator = $Fps; fpsDenominator = 1
                })
            $v = Invoke-Request $ws 'GetVideoSettings'
        }
        Check ($v.baseWidth -eq $CanvasW -and $v.baseHeight -eq $CanvasH -and $v.outputWidth -eq $CanvasW -and
            $v.outputHeight -eq $CanvasH -and $v.fpsNumerator -eq $Fps -and $v.fpsDenominator -eq 1) `
            "canvas and output ${CanvasW}x${CanvasH} at $Fps fps"

        Check ((Profile-Param $ws 'Output' 'Mode') -eq 'Advanced') 'output mode Advanced'
        Check ((Profile-Param $ws 'AdvOut' 'RecType') -eq 'Standard') 'recording type Standard'
        Check ((Profile-Param $ws 'AdvOut' 'RecFormat2') -eq 'mkv') 'recording format MKV'
        Set-ProfileParam $ws 'AdvOut' 'RecTracks' '1'
        Set-ProfileParam $ws 'AdvOut' 'RecFilePath' $RecDir
        Say "ok: recording track 1 into $RecDir"

        $scenes = @((Invoke-Request $ws 'GetSceneList').scenes | ForEach-Object { $_.sceneName })
        if ($scenes -contains $Scene) { Fail "scene '$Scene' exists already (the config was not reset)" }
        [void](Invoke-Request $ws 'CreateScene' @{ sceneName = $Scene })
        [void](Invoke-Request $ws 'SetCurrentProgramScene' @{ sceneName = $Scene })

        # Display capture first: it does not depend on the feed.
        if (-not $NoDisplay) {
            $settings = @{ capture_cursor = $false }
            if ($CaptureMethod -ge 0) { $settings.method = $CaptureMethod }
            [void](Invoke-Request $ws 'CreateInput' @{
                    sceneName = $Scene; inputName = $DisplayName; inputKind = $DisplayKind
                    inputSettings = $settings; sceneItemEnabled = $true
                })
            $items = Monitor-Items $ws $DisplayName
            Print-Monitors $items
            $pick = Pick-Monitor $items $Monitor
            $sel = @{}
            $sel[$pick.prop] = $pick.value
            [void](Invoke-Request $ws 'SetInputSettings' @{ inputName = $DisplayName; inputSettings = $sel; overlay = $true })
            $got = (Invoke-Request $ws 'GetInputSettings' @{ inputName = $DisplayName }).inputSettings
            Check ([string]$got.($pick.prop) -eq [string]$pick.value) "display capture of '$($pick.name)'"
            $m = if ($null -ne $got.method) { $got.method } else { 'default' }
            Say "display capture method: $m (0 auto, 1 DXGI, 2 WGC), cursor off"
            Place $ws $DisplayName ($CanvasW / 2)
            $deadline = (Get-Date).AddSeconds(20)
            while ($true) {
                Assert-ObsAlive
                $ds = Source-Size $ws $Scene $DisplayName
                if ($ds[0] -gt 0) { break }
                if ((Get-Date) -gt $deadline) { Fail "the display capture shows nothing after 20 s" }
                Start-Sleep -Milliseconds 500
            }
            Say ("ok: display capture {0}x{1} on the right half" -f $ds[0], $ds[1])
        }

        [void](Invoke-Request $ws 'CreateInput' @{
                sceneName = $Scene; inputName = $PluginName; inputKind = $PluginKind
                inputSettings = @{ output_key = $key }; sceneItemEnabled = $true
            })
        $key = $null
        Place $ws $PluginName 0
        [void](Invoke-Request $ws 'SetInputAudioMonitorType' @{ inputName = $PluginName; monitorType = $MonitorNone })
        $tracks = @{}
        foreach ($k in 1..6) { $tracks["$k"] = ($k -eq 1) }
        [void](Invoke-Request $ws 'SetInputAudioTracks' @{ inputName = $PluginName; inputAudioTracks = $tracks })
        [void](Invoke-Request $ws 'SetInputMute' @{ inputName = $PluginName; inputMuted = $true })
        Assert-PluginAudio $ws
        Assert-MonitoringOff $ws

        Say "waiting up to $LiveTimeoutS s for the plugin source to show video"
        $deadline = (Get-Date).AddSeconds($LiveTimeoutS)
        $t0 = Get-Date
        while ($true) {
            Assert-ObsAlive
            $size = Source-Size $ws $Scene $PluginName
            if ($size[0] -gt 0) { break }
            if ((Get-Date) -gt $deadline) { Fail "the plugin source showed no video within $LiveTimeoutS s (is the feed live?)" }
            Start-Sleep -Milliseconds 500
        }
        Say ("ok: plugin source shows video {0}x{1} after {2:n1} s" -f $size[0], $size[1], ((Get-Date) - $t0).TotalSeconds)
        Assert-MonitoringOff $ws
    } finally {
        $key = $null
        Close-Obs $ws
    }
}

function Do-RecordStart {
    $ws = Open-Obs
    try {
        Assert-MonitoringOff $ws
        Assert-PluginAudio $ws
        Check ((Profile-Param $ws 'AdvOut' 'RecTracks') -eq '1') 'recording track 1'
        Check (-not (Invoke-Request $ws 'GetRecordStatus').outputActive) 'not recording yet'
        $s = Invoke-Request $ws 'GetStats'
        Say ("stats before: render skipped {0}/{1}, output skipped {2}/{3}, {4:n1} fps" -f `
                $s.renderSkippedFrames, $s.renderTotalFrames, $s.outputSkippedFrames, $s.outputTotalFrames, $s.activeFps)
        [void](Invoke-Request $ws 'StartRecord')
        $deadline = (Get-Date).AddSeconds(10)
        while (-not (Invoke-Request $ws 'GetRecordStatus').outputActive) {
            if ((Get-Date) -gt $deadline) { Fail 'the recording did not start' }
            Start-Sleep -Milliseconds 200
        }
        Say 'ok: recording'
    } finally {
        Close-Obs $ws
    }
}

function Do-RecordStop {
    $ws = Open-Obs
    try {
        Assert-MonitoringOff $ws
        $r = Invoke-Request $ws 'StopRecord'
        # StopRecord returns before the file output has stopped; closing OBS
        # in that window opens its "Active Outputs" prompt (SWIRL-105).
        $deadline = (Get-Date).AddSeconds(30)
        while ((Invoke-Request $ws 'GetRecordStatus').outputActive) {
            if ((Get-Date) -gt $deadline) { Fail 'the recording did not stop' }
            Start-Sleep -Milliseconds 200
        }
        $s = Invoke-Request $ws 'GetStats'
        Say ("stats after: render skipped {0}/{1}, output skipped {2}/{3}, {4:n1} fps" -f `
                $s.renderSkippedFrames, $s.renderTotalFrames, $s.outputSkippedFrames, $s.outputTotalFrames, $s.activeFps)
        if (-not $r.outputPath) { Fail 'StopRecord returned no path' }
        Write-Output "path=$($r.outputPath)"
    } finally {
        Close-Obs $ws
    }
}

$exitCode = 1
try {
    switch ($Action) {
        'list-monitors' { Do-ListMonitors }
        'prepare' { Do-Prepare }
        'record-start' { Do-RecordStart }
        'record-stop' { Do-RecordStop }
    }
    $exitCode = 0
} catch [TestFailure] {
    [Console]::Error.WriteLine("[latency] FAIL: $($_.Exception.Message)")
} catch {
    [Console]::Error.WriteLine("[latency] FAIL: unexpected $($_.Exception.GetBaseException().Message)")
} finally {
    if ($KeysFile -and (Test-Path -LiteralPath $KeysFile)) { Remove-Item -LiteralPath $KeysFile -Force -ErrorAction SilentlyContinue }
}
exit $exitCode

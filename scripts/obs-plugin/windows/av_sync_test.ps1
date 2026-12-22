<#
  SWIRL-27 A/V sync comparison in the portable test OBS, over obs-websocket
  (127.0.0.1, auth off). Run by scripts/obs-plugin/windows-av-sync-test.sh,
  one action per call:

    -Action prepare -KeysFile <file> -RecDir <dir> [-SrtHost 127.0.0.1] [-SrtPort 9100]
            [-SrtLatencyMs 300] [-BufferingMb 1] [-LiveTimeoutS 90]
        1920x1080 30 fps canvas; MKV recording with tracks 1+2 into -RecDir;
        scene 'swl-avsync' with
          swl-avsync-plugin  StreamWizard source, the output key, LEFT half,
                             audio on track 1 only
          swl-avsync-srt     Media Source srt://<SrtHost>:<SrtPort>?streamid=
                             <output key>&latency=<us>, low buffering, RIGHT
                             half, audio on track 2 only
        The SRT source is created only once the plugin source shows video
        (the ingest accepts the key only while the feed is live, and OBS
        logs the URL of every failed open). Waits until both show video,
        the media source plays and both meters have seen a beep.
        -SecondPlugin (SWIRL-190): also 'swl-avsync-plugin2', a second
        StreamWizard source with the same output key (a second slot on the
        same plugin connection), 32x18 pixels in the bottom left corner, audio
        on track 3 only (not recorded), monitoring off; waits for its video.
    -Action set-fault -FaultSetting fault_decode_stall_ms|fault_decode_delay_ms -FaultValue <ms>
        sets that setting on 'swl-avsync-plugin2' (a plugin built with fault
        injection only: tests)
    -Action record-start     checks again, then StartRecord
    -Action record-stop      StopRecord; prints "path=<recording>"

  Audio monitoring: every input is set to and checked for
  OBS_MONITORING_TYPE_NONE; any other value fails the run. Monitoring is
  never turned on.

  -KeysFile holds output keys, one per line (the first one is used); it is
  deleted as soon as it is read. Keys and the SRT URL are never printed.
  Exit 0 on success, 1 on failure.
#>
param(
    [Parameter(Mandatory = $true)][ValidateSet('prepare', 'record-start', 'record-stop', 'set-fault')][string]$Action,
    [int]$Port = 4466,
    [int]$ObsPid = 0,
    [string]$KeysFile = '',
    [string]$RecDir = '',
    [string]$SrtHost = '127.0.0.1',
    [int]$SrtPort = 9100,
    [int]$SrtLatencyMs = 300,
    [int]$BufferingMb = 1,
    [int]$LiveTimeoutS = 90,
    [switch]$SecondPlugin,
    [string]$FaultSetting = '',
    [int]$FaultValue = 0,
    [int]$TimeoutS = 60
)

$ErrorActionPreference = 'Stop'
$PluginKind = 'streamwizard_source'
$MediaKind = 'ffmpeg_source'
$Scene = 'swl-avsync'
$PluginName = 'swl-avsync-plugin'
$SrtName = 'swl-avsync-srt'
$Plugin2Name = 'swl-avsync-plugin2'
$MonitorNone = 'OBS_MONITORING_TYPE_NONE'
$CanvasW = 1920
$CanvasH = 1080
$RequestTimeoutMs = 15000
$EventInputVolumeMeters = 1 -shl 16
$None = [System.Threading.CancellationToken]::None
$script:Peaks = @{}

class TestFailure : System.Exception {
    TestFailure([string]$msg) : base($msg) {}
}

function Fail([string]$msg) { throw [TestFailure]::new($msg) }

function Say([string]$msg) { Write-Output "[av-sync] $msg" }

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

# InputVolumeMeters events (only subscribed by `prepare`): the highest peak
# per input since the last reset, linear 0..1.
function Note-Event($msg) {
    if ($msg.d.eventType -ne 'InputVolumeMeters') { return }
    foreach ($inp in $msg.d.eventData.inputs) {
        $peak = 0.0
        foreach ($ch in $inp.inputLevelsMul) { if ($ch.Count -ge 2 -and $ch[1] -gt $peak) { $peak = [double]$ch[1] } }
        $old = $script:Peaks[$inp.inputName]
        if ($null -eq $old -or $peak -gt $old) { $script:Peaks[$inp.inputName] = $peak }
    }
}

# Never puts request data (it may hold a key) into an error message.
function Invoke-Raw($ws, [string]$type, [hashtable]$data) {
    $id = [guid]::NewGuid().ToString('N')
    Send-Json $ws @{ op = 6; d = @{ requestType = $type; requestId = $id; requestData = $data } }
    while ($true) {
        $msg = Receive-Json $ws
        if ($msg.op -eq 5) { Note-Event $msg; continue }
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

function Open-Obs([int]$events) {
    $ws = Connect-Obs "ws://127.0.0.1:$Port" (Get-Date).AddSeconds($TimeoutS)
    $hello = Receive-Json $ws
    if ($hello.op -ne 0) { Fail "expected Hello (op 0), got op $($hello.op)" }
    if ($hello.d.authentication) { Fail 'obs-websocket wants authentication; the test config was not used' }
    Send-Json $ws @{ op = 1; d = @{ rpcVersion = 1; eventSubscriptions = $events } }
    $identified = Receive-Json $ws
    if ($identified.op -ne 2) { Fail "expected Identified (op 2), got op $($identified.op)" }
    return $ws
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
            if ($i.inputName -eq $PluginName -or $i.inputName -eq $SrtName) {
                [void](Invoke-Request $ws 'SetInputAudioMonitorType' @{ inputName = $i.inputName; monitorType = $MonitorNone })
                $r = Invoke-Request $ws 'GetInputAudioMonitorType' @{ inputName = $i.inputName }
            }
            if ($r.monitorType -ne $MonitorNone) { Fail "input '$($i.inputName)' monitors audio ($($r.monitorType))" }
        }
        $n++
    }
    Check ($n -ge 1) "audio monitoring OFF ($MonitorNone) on all $n audio input(s)"
}

function Tracks([int]$only) {
    $t = @{}
    foreach ($k in 1..6) { $t["$k"] = ($k -eq $only) }
    return $t
}

function Assert-Tracks($ws, [string]$name, [int]$only) {
    $got = (Invoke-Request $ws 'GetInputAudioTracks' @{ inputName = $name }).inputAudioTracks
    foreach ($k in 1..6) {
        $want = ($k -eq $only)
        if ([bool]$got."$k" -ne $want) { Fail "'$name' audio track $k is $($got."$k"), want $want" }
    }
    Say "ok: '$name' audio on track $only only"
}

function Item-Id($ws, [string]$name) {
    return (Invoke-Request $ws 'GetSceneItemId' @{ sceneName = $Scene; sourceName = $name }).sceneItemId
}

function Place($ws, [string]$name, [int]$x) {
    $id = Item-Id $ws $name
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

function Source-Size($ws, [string]$name) {
    $id = Item-Id $ws $name
    $t = (Invoke-Request $ws 'GetSceneItemTransform' @{ sceneName = $Scene; sceneItemId = $id }).sceneItemTransform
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

function Do-Prepare {
    if (-not $KeysFile) { Fail '-KeysFile is required for prepare' }
    if (-not $RecDir) { Fail '-RecDir is required for prepare' }
    $keys = @(Get-Content -LiteralPath $KeysFile | Where-Object { $_.Trim() -ne '' })
    Remove-Item -LiteralPath $KeysFile -Force
    if ($keys.Count -lt 1) { Fail 'no output key in the keys file (does the account have an active output key?)' }
    $key = $keys[0].Trim()
    $keys = $null
    Say "ok: read the output key; the keys file is deleted"

    $ws = Open-Obs $EventInputVolumeMeters
    try {
        $version = Invoke-Request $ws 'GetVersion'
        Say ("OBS {0} / obs-websocket {1}" -f $version.obsVersion, $version.obsWebSocketVersion)
        $kinds = @((Invoke-Request $ws 'GetInputKindList' @{ unversioned = $true }).inputKinds)
        Check ($kinds -contains $PluginKind) "input kind $PluginKind is registered"
        Check ($kinds -contains $MediaKind) "input kind $MediaKind is registered"
        Check (-not (Invoke-Request $ws 'GetRecordStatus').outputActive) 'not recording yet'

        # Canvas and output: 1920x1080 at 30 fps (no output is active yet).
        $v = Invoke-Request $ws 'GetVideoSettings'
        if ($v.baseWidth -ne $CanvasW -or $v.baseHeight -ne $CanvasH -or $v.outputWidth -ne $CanvasW -or
            $v.outputHeight -ne $CanvasH -or $v.fpsNumerator -ne 30 -or $v.fpsDenominator -ne 1) {
            [void](Invoke-Request $ws 'SetVideoSettings' @{
                    baseWidth = $CanvasW; baseHeight = $CanvasH; outputWidth = $CanvasW; outputHeight = $CanvasH
                    fpsNumerator = 30; fpsDenominator = 1
                })
            $v = Invoke-Request $ws 'GetVideoSettings'
        }
        Check ($v.baseWidth -eq $CanvasW -and $v.baseHeight -eq $CanvasH -and $v.outputWidth -eq $CanvasW -and
            $v.outputHeight -eq $CanvasH -and $v.fpsNumerator -eq 30 -and $v.fpsDenominator -eq 1) `
            "canvas and output ${CanvasW}x${CanvasH} at 30 fps"

        # Recording: Advanced output, Standard, MKV, tracks 1+2 (the mode and
        # container are read when OBS starts, so the profile was written first).
        Check ((Profile-Param $ws 'Output' 'Mode') -eq 'Advanced') 'output mode Advanced'
        Check ((Profile-Param $ws 'AdvOut' 'RecType') -eq 'Standard') 'recording type Standard'
        Check ((Profile-Param $ws 'AdvOut' 'RecFormat2') -eq 'mkv') 'recording format MKV'
        Set-ProfileParam $ws 'AdvOut' 'RecTracks' '3'
        Set-ProfileParam $ws 'AdvOut' 'RecFilePath' $RecDir
        Say "ok: recording tracks 1+2 into $RecDir"

        $scenes = @((Invoke-Request $ws 'GetSceneList').scenes | ForEach-Object { $_.sceneName })
        if ($scenes -contains $Scene) { Fail "scene '$Scene' exists already (the config was not reset)" }
        [void](Invoke-Request $ws 'CreateScene' @{ sceneName = $Scene })
        [void](Invoke-Request $ws 'SetCurrentProgramScene' @{ sceneName = $Scene })

        [void](Invoke-Request $ws 'CreateInput' @{
                sceneName = $Scene; inputName = $PluginName; inputKind = $PluginKind
                inputSettings = @{ output_key = $key }; sceneItemEnabled = $true
            })
        Place $ws $PluginName 0
        [void](Invoke-Request $ws 'SetInputAudioMonitorType' @{ inputName = $PluginName; monitorType = $MonitorNone })
        [void](Invoke-Request $ws 'SetInputAudioTracks' @{ inputName = $PluginName; inputAudioTracks = (Tracks 1) })
        [void](Invoke-Request $ws 'SetInputMute' @{ inputName = $PluginName; inputMuted = $false })
        Assert-Tracks $ws $PluginName 1
        Assert-MonitoringOff $ws

        Say "waiting up to $LiveTimeoutS s for the plugin source to show video"
        $deadline = (Get-Date).AddSeconds($LiveTimeoutS)
        $t0 = Get-Date
        while ($true) {
            Assert-ObsAlive
            $size = Source-Size $ws $PluginName
            if ($size[0] -gt 0) { break }
            if ((Get-Date) -gt $deadline) { Fail "the plugin source showed no video within $LiveTimeoutS s (is the feed live?)" }
            Start-Sleep -Milliseconds 500
        }
        Say ("ok: plugin source shows video {0}x{1} after {2:n1} s" -f $size[0], $size[1], ((Get-Date) - $t0).TotalSeconds)

        if ($SecondPlugin) {
            # SWIRL-190: a second source on the same plugin connection.
            [void](Invoke-Request $ws 'CreateInput' @{
                    sceneName = $Scene; inputName = $Plugin2Name; inputKind = $PluginKind
                    inputSettings = @{ output_key = $key }; sceneItemEnabled = $true
                })
            [void](Invoke-Request $ws 'SetSceneItemTransform' @{
                    sceneName = $Scene; sceneItemId = (Item-Id $ws $Plugin2Name)
                    sceneItemTransform = @{
                        positionX = 0; positionY = $CanvasH - 18; alignment = 5
                        boundsType = 'OBS_BOUNDS_STRETCH'; boundsAlignment = 0; boundsWidth = 32; boundsHeight = 18
                    }
                })
            [void](Invoke-Request $ws 'SetInputAudioMonitorType' @{ inputName = $Plugin2Name; monitorType = $MonitorNone })
            [void](Invoke-Request $ws 'SetInputAudioTracks' @{ inputName = $Plugin2Name; inputAudioTracks = (Tracks 3) })
            Assert-Tracks $ws $Plugin2Name 3
            Assert-MonitoringOff $ws
            while ($true) {
                Assert-ObsAlive
                $size2 = Source-Size $ws $Plugin2Name
                if ($size2[0] -gt 0) { break }
                if ((Get-Date) -gt $deadline) { Fail "the second plugin source showed no video within $LiveTimeoutS s (same key on two slots?)" }
                Start-Sleep -Milliseconds 500
            }
            Say ("ok: second plugin source '$Plugin2Name' shows video {0}x{1} (same key, track 3, not recorded)" -f $size2[0], $size2[1])
        }

        $url = "srt://${SrtHost}:${SrtPort}?streamid=$key&latency=$($SrtLatencyMs * 1000)"
        [void](Invoke-Request $ws 'CreateInput' @{
                sceneName = $Scene; inputName = $SrtName; inputKind = $MediaKind; sceneItemEnabled = $true
                inputSettings = @{
                    is_local_file = $false; input = $url; input_format = ''
                    buffering_mb = $BufferingMb; reconnect_delay_sec = 1
                    restart_on_activate = $false; close_when_inactive = $false
                    clear_on_media_end = $false; hw_decode = $false; log_changes = $false
                }
            })
        $url = $null
        $key = $null
        Place $ws $SrtName ($CanvasW / 2)
        [void](Invoke-Request $ws 'SetInputAudioMonitorType' @{ inputName = $SrtName; monitorType = $MonitorNone })
        [void](Invoke-Request $ws 'SetInputAudioTracks' @{ inputName = $SrtName; inputAudioTracks = (Tracks 2) })
        [void](Invoke-Request $ws 'SetInputMute' @{ inputName = $SrtName; inputMuted = $false })
        Assert-Tracks $ws $SrtName 2
        Assert-MonitoringOff $ws
        Say ("ok: SRT media source on {3}:{0} (latency {1} ms, buffering {2} MB)" -f $SrtPort, $SrtLatencyMs, $BufferingMb, $SrtHost)

        # Both show video, the media source plays, both meters saw a beep.
        $script:Peaks = @{}
        $t1 = Get-Date
        while ($true) {
            Assert-ObsAlive
            $ps = Source-Size $ws $PluginName
            $ss = Source-Size $ws $SrtName
            $state = (Invoke-Request $ws 'GetMediaInputStatus' @{ inputName = $SrtName }).mediaState
            $pp = [double]$script:Peaks[$PluginName]
            $sp = [double]$script:Peaks[$SrtName]
            if ($ps[0] -gt 0 -and $ss[0] -gt 0 -and $state -eq 'OBS_MEDIA_STATE_PLAYING' -and $pp -gt 0.01 -and $sp -gt 0.01) { break }
            if ((Get-Date) -gt $deadline) {
                Fail ("not live on both sources within $LiveTimeoutS s: plugin {0}x{1} peak {2:n3}, SRT {3}x{4} {5} peak {6:n3}" -f `
                        $ps[0], $ps[1], $pp, $ss[0], $ss[1], $state, $sp)
            }
            Start-Sleep -Milliseconds 500
        }
        Say ("ok: live on both after {0:n1} s: plugin {1}x{2}, SRT {3}x{4} playing; audio peaks plugin {5:n1} dBFS, SRT {6:n1} dBFS" -f `
                ((Get-Date) - $t1).TotalSeconds, $ps[0], $ps[1], $ss[0], $ss[1], (20 * [Math]::Log10($pp)), (20 * [Math]::Log10($sp)))
    } finally {
        $key = $null
        $url = $null
        Close-Obs $ws
    }
}

function Do-RecordStart {
    $ws = Open-Obs 0
    try {
        Assert-MonitoringOff $ws
        Assert-Tracks $ws $PluginName 1
        Assert-Tracks $ws $SrtName 2
        Check ((Profile-Param $ws 'AdvOut' 'RecTracks') -eq '3') 'recording tracks 1+2'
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
    $ws = Open-Obs 0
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

function Do-SetFault {
    if ($FaultSetting -cnotmatch '^fault_decode_(stall|delay)_ms$') { Fail 'set-fault: -FaultSetting must be fault_decode_stall_ms or fault_decode_delay_ms' }
    if ($FaultValue -lt 0 -or $FaultValue -gt 10000) { Fail 'set-fault: -FaultValue must be 0..10000' }
    $ws = Open-Obs 0
    try {
        [void](Invoke-Request $ws 'SetInputSettings' @{ inputName = $Plugin2Name; inputSettings = @{ $FaultSetting = $FaultValue }; overlay = $true })
        Say "ok: $Plugin2Name $FaultSetting = $FaultValue"
    } finally {
        Close-Obs $ws
    }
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

$exitCode = 1
try {
    switch ($Action) {
        'prepare' { Do-Prepare }
        'record-start' { Do-RecordStart }
        'record-stop' { Do-RecordStop }
        'set-fault' { Do-SetFault }
    }
    $exitCode = 0
} catch [TestFailure] {
    [Console]::Error.WriteLine("[av-sync] FAIL: $($_.Exception.Message)")
} catch {
    [Console]::Error.WriteLine("[av-sync] FAIL: unexpected $($_.Exception.GetBaseException().Message)")
} finally {
    if ($KeysFile -and (Test-Path -LiteralPath $KeysFile)) { Remove-Item -LiteralPath $KeysFile -Force -ErrorAction SilentlyContinue }
}
exit $exitCode

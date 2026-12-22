<#
  obs-websocket v5 checks for the StreamWizard OBS plugin load test on
  Windows (SWIRL-100), the same checks as docker/test/load_test.py. Run by
  scripts/obs-plugin/windows-load-test.sh against the portable test OBS
  (obs-websocket on 127.0.0.1, auth off):

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File load_test.ps1 -Port 4466 -ObsPid <PID> [-TimeoutS 120]

  1. GetVersion (prints the OBS and obs-websocket versions).
  2. GetInputKindList contains "streamwizard_source".
  3. GetSpecialInputs: no Desktop Audio / Mic/Aux inputs (the test OBS
     must not open audio devices).
  4. CreateInput of that kind in the current program scene,
     GetInputSettings, the scene lists it, RemoveInput, and it is gone.

  Exit 0 on success, 1 on any failure. Windows PowerShell 5.1, nothing to
  install (System.Net.WebSockets.ClientWebSocket).
#>
param(
    [int]$Port = 4466,
    [int]$ObsPid = 0,
    [int]$TimeoutS = 120
)

$ErrorActionPreference = 'Stop'
$Kind = 'streamwizard_source'
$InputName = 'swirl-load-test'
$RequestTimeoutMs = 15000
$None = [System.Threading.CancellationToken]::None

class TestFailure : System.Exception {
    TestFailure([string]$msg) : base($msg) {}
}

function Fail([string]$msg) { throw [TestFailure]::new($msg) }

function Check([bool]$condition, [string]$msg) {
    if (-not $condition) { Fail $msg }
    Write-Output "[load-test] ok: $msg"
}

function Connect-Obs([string]$url, [datetime]$deadline) {
    $last = $null
    while ((Get-Date) -lt $deadline) {
        if ($ObsPid -gt 0 -and -not (Get-Process -Id $ObsPid -ErrorAction SilentlyContinue)) {
            Fail 'OBS exited before obs-websocket came up'
        }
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

function Invoke-Request($ws, [string]$type, [hashtable]$data = @{}) {
    $id = [guid]::NewGuid().ToString('N')
    Send-Json $ws @{ op = 6; d = @{ requestType = $type; requestId = $id; requestData = $data } }
    while ($true) {
        $msg = Receive-Json $ws
        if ($msg.op -eq 7 -and $msg.d.requestId -eq $id) { break }
    }
    $status = $msg.d.requestStatus
    if (-not $status.result) { Fail "$type failed: code $($status.code): $($status.comment)" }
    return $msg.d.responseData
}

$ws = $null
try {
    $deadline = (Get-Date).AddSeconds($TimeoutS)
    $ws = Connect-Obs "ws://127.0.0.1:$Port" $deadline

    $hello = Receive-Json $ws
    if ($hello.op -ne 0) { Fail "expected Hello (op 0), got op $($hello.op)" }
    if ($hello.d.authentication) { Fail 'obs-websocket wants authentication; the test config was not used' }
    Send-Json $ws @{ op = 1; d = @{ rpcVersion = 1; eventSubscriptions = 0 } }
    $identified = Receive-Json $ws
    if ($identified.op -ne 2) { Fail "expected Identified (op 2), got op $($identified.op)" }

    $version = Invoke-Request $ws 'GetVersion'
    Write-Output ("[load-test] OBS {0} / obs-websocket {1} / {2}" -f $version.obsVersion, $version.obsWebSocketVersion, $version.platformDescription)

    $kinds = @((Invoke-Request $ws 'GetInputKindList' @{ unversioned = $true }).inputKinds)
    Check ($kinds -contains $Kind) "input kind $Kind is registered"

    $special = Invoke-Request $ws 'GetSpecialInputs'
    $audio = @('desktop1', 'desktop2', 'mic1', 'mic2', 'mic3', 'mic4' | Where-Object { $special.$_ })
    Check ($audio.Count -eq 0) 'no Desktop Audio or Mic/Aux inputs'

    $sceneInfo = Invoke-Request $ws 'GetCurrentProgramScene'
    $scene = $sceneInfo.sceneName
    if (-not $scene) { $scene = $sceneInfo.currentProgramSceneName }
    Check ([bool]$scene) "current program scene is '$scene'"

    $created = Invoke-Request $ws 'CreateInput' @{
        sceneName        = $scene
        inputName        = $InputName
        inputKind        = $Kind
        inputSettings    = @{}
        sceneItemEnabled = $true
    }
    Check ($null -ne $created.sceneItemId) "CreateInput $InputName ($Kind), scene item $($created.sceneItemId)"

    $settings = Invoke-Request $ws 'GetInputSettings' @{ inputName = $InputName }
    Check ($settings.inputKind -eq $Kind) ("GetInputSettings: kind {0}, settings {1}" -f $settings.inputKind, (ConvertTo-Json -InputObject $settings.inputSettings -Compress))

    $items = @((Invoke-Request $ws 'GetSceneItemList' @{ sceneName = $scene }).sceneItems)
    Check (@($items | Where-Object { $_.sourceName -eq $InputName }).Count -eq 1) "scene '$scene' lists $InputName"

    [void](Invoke-Request $ws 'RemoveInput' @{ inputName = $InputName })
    # Removal is asynchronous in OBS; give it a moment.
    $inputs = @()
    for ($i = 0; $i -lt 20; $i++) {
        $inputs = @((Invoke-Request $ws 'GetInputList' @{ inputKind = $Kind }).inputs)
        if ($inputs.Count -eq 0) { break }
        Start-Sleep -Milliseconds 250
    }
    Check ($inputs.Count -eq 0) "RemoveInput $InputName"
    $exitCode = 0
} catch [TestFailure] {
    [Console]::Error.WriteLine("[load-test] FAIL: $($_.Exception.Message)")
    $exitCode = 1
} catch {
    [Console]::Error.WriteLine("[load-test] FAIL: unexpected $($_.Exception.GetBaseException().Message)")
    $exitCode = 1
} finally {
    if ($ws) {
        try {
            if ($ws.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
                [void]$ws.CloseAsync([System.Net.WebSockets.WebSocketCloseStatus]::NormalClosure, 'done', $None).Wait(3000)
            }
        } catch {}
        $ws.Dispose()
    }
}
exit $exitCode

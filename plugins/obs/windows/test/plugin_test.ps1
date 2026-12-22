<#
  SWIRL-26 plugin test on Windows: creates StreamWizard sources in the
  portable test OBS over obs-websocket (127.0.0.1, auth off) and keeps them
  for a while, so the plugin connection runs. Run by
  scripts/obs-plugin/windows-plugin-test.sh:

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File plugin_test.ps1 `
        -Port 4466 -ObsPid <PID> -KeysFile <file> [-WaitS 35] [-TimeoutS 120]

  -KeysFile holds output keys, one per line (the first one is used); the
  script deletes it as soon as it has read it. Keys are never printed.

  Sources (in the current program scene):
    swl-real-a, swl-real-b   the real output key (two slots, same key)
    swl-bogus                a key no account has

  Exit 0 on success, 1 on any failure. The sources stay: OBS destroys them
  at shutdown, and the shim logs the client stats at unload.
#>
param(
    [int]$Port = 4466,
    [int]$ObsPid = 0,
    [Parameter(Mandatory = $true)][string]$KeysFile,
    [int]$WaitS = 35,
    [int]$TimeoutS = 120
)

$ErrorActionPreference = 'Stop'
$Kind = 'streamwizard_source'
$RequestTimeoutMs = 15000
$None = [System.Threading.CancellationToken]::None

class TestFailure : System.Exception {
    TestFailure([string]$msg) : base($msg) {}
}

function Fail([string]$msg) { throw [TestFailure]::new($msg) }

function Check([bool]$condition, [string]$msg) {
    if (-not $condition) { Fail $msg }
    Write-Output "[plugin-test] ok: $msg"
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

# Never puts request data (it may hold a key) into an error message.
function Invoke-Request($ws, [string]$type, [hashtable]$data = @{}) {
    $id = [guid]::NewGuid().ToString('N')
    Send-Json $ws @{ op = 6; d = @{ requestType = $type; requestId = $id; requestData = $data } }
    while ($true) {
        $msg = Receive-Json $ws
        if ($msg.op -eq 7 -and $msg.d.requestId -eq $id) { break }
    }
    $status = $msg.d.requestStatus
    if (-not $status.result) { Fail "$type failed: code $($status.code)" }
    return $msg.d.responseData
}

$ws = $null
$exitCode = 1
try {
    $keys = @(Get-Content -LiteralPath $KeysFile | Where-Object { $_.Trim() -ne '' })
    Remove-Item -LiteralPath $KeysFile -Force
    if ($keys.Count -lt 1) { Fail "no output key in the keys file (does the account have an active output key?)" }
    $realKey = $keys[0].Trim()
    Write-Output "[plugin-test] ok: read $($keys.Count) output key(s); the keys file is deleted"

    $deadline = (Get-Date).AddSeconds($TimeoutS)
    $ws = Connect-Obs "ws://127.0.0.1:$Port" $deadline
    $hello = Receive-Json $ws
    if ($hello.op -ne 0) { Fail "expected Hello (op 0), got op $($hello.op)" }
    if ($hello.d.authentication) { Fail 'obs-websocket wants authentication; the test config was not used' }
    Send-Json $ws @{ op = 1; d = @{ rpcVersion = 1; eventSubscriptions = 0 } }
    $identified = Receive-Json $ws
    if ($identified.op -ne 2) { Fail "expected Identified (op 2), got op $($identified.op)" }

    $version = Invoke-Request $ws 'GetVersion'
    Write-Output ("[plugin-test] OBS {0} / obs-websocket {1}" -f $version.obsVersion, $version.obsWebSocketVersion)
    $kinds = @((Invoke-Request $ws 'GetInputKindList' @{ unversioned = $true }).inputKinds)
    Check ($kinds -contains $Kind) "input kind $Kind is registered"

    $sceneInfo = Invoke-Request $ws 'GetCurrentProgramScene'
    $scene = $sceneInfo.sceneName
    if (-not $scene) { $scene = $sceneInfo.currentProgramSceneName }

    $sources = [ordered]@{
        'swl-real-a' = $realKey
        'swl-real-b' = $realKey
        'swl-bogus'  = 'swirl26-bogus-output-key-0000'
    }
    foreach ($name in $sources.Keys) {
        $created = Invoke-Request $ws 'CreateInput' @{
            sceneName        = $scene
            inputName        = $name
            inputKind        = $Kind
            inputSettings    = @{ output_key = $sources[$name] }
            sceneItemEnabled = $true
        }
        Check ($null -ne $created.sceneItemId) "CreateInput $name"
    }
    $realKey = $null
    $sources = $null

    $inputs = @((Invoke-Request $ws 'GetInputList' @{ inputKind = $Kind }).inputs)
    Check ($inputs.Count -eq 3) "3 StreamWizard sources"
    Write-Output "[plugin-test] waiting $WaitS s (heartbeats only)"
    $end = (Get-Date).AddSeconds($WaitS)
    while ((Get-Date) -lt $end) {
        if ($ObsPid -gt 0 -and -not (Get-Process -Id $ObsPid -ErrorAction SilentlyContinue)) {
            Fail 'OBS exited during the wait'
        }
        Start-Sleep -Seconds 1
    }
    $exitCode = 0
} catch [TestFailure] {
    [Console]::Error.WriteLine("[plugin-test] FAIL: $($_.Exception.Message)")
} catch {
    [Console]::Error.WriteLine("[plugin-test] FAIL: unexpected $($_.Exception.GetBaseException().Message)")
} finally {
    if (Test-Path -LiteralPath $KeysFile) { Remove-Item -LiteralPath $KeysFile -Force -ErrorAction SilentlyContinue }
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

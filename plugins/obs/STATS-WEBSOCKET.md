# Stats over obs-websocket

The StreamWizard OBS plugin (`streamwizard-live`) sends OBS performance and
streaming stats over **OBS's own obs-websocket server** (*Tools → WebSocket
Server Settings*, default port `4455`). It sends obs-websocket **vendor
events**. It does not run a server of its own.

This is the wire format of the old `streamwizard-obs-stats-plugin`, which is
now part of this plugin (SWIRL-236). Event names, field names, JSON types and
the rules for left-out fields are the old plugin's. The code is the
contract: `src/swirl-stats.c`. Settings and the two vendor requests are in
[`STATS-SETTINGS.md`](STATS-SETTINGS.md).

A client connects to obs-websocket like any other client, subscribes to
vendor events, and gets two events about once per second.

## Requirements

- **obs-websocket** (part of OBS since 28). Without it the plugin logs one
  warning (`obs-websocket not found; no stats are sent`) and sends nothing.
- **`SourceStats` needs OBS 31.0 or newer.** It uses libobs's source
  profiler (`source_profiler_*`). The plugin looks it up at run time. On an
  older OBS it logs one warning and sends only `OutputStats`.
- **The old plugin installed as well:** when the module
  `streamwizard-obs-stats` is loaded, this plugin steps aside. It logs one
  warning, reads no settings and registers nothing. The old plugin sends.
  This holds whatever the load order.
- Stats can be switched off (see [`STATS-SETTINGS.md`](STATS-SETTINGS.md)).
  Then no events are sent. The two vendor requests still answer.

## Who reads it today

- obs-instance-manager reads `OutputStats` (`src/services/obs/output-stats.ts`)
  and writes it to InfluxDB. It drops a field that is not the number or
  bool it expects.
- The StreamWizard web panel reads `SourceStats`.
- Nobody calls `GetStatus` or `SetEnabled` yet.

---

## Connecting (obs-websocket protocol v5)

1. Open a WebSocket to `ws://<host>:4455`.
2. Do the obs-websocket **Identify** handshake (with auth if a password is
   set).
3. Subscribe to **vendor events**: in `Identify`, set `eventSubscriptions`
   to include the `Vendors` flag (`1 << 9` = `512`), for example
   `eventSubscriptions = (1 << 0) | (1 << 9)`.

You then get `VendorEvent` messages (op `5`). Ours have:

- `vendorName` = `"streamwizard-stats"`
- `eventType` = `"SourceStats"` or `"OutputStats"`
- `eventData` = the payload below

```js
import OBSWebSocket, { EventSubscription } from 'obs-websocket-js';

const obs = new OBSWebSocket();
await obs.connect('ws://localhost:4455', 'PASSWORD_OR_UNDEFINED', {
  eventSubscriptions: EventSubscription.General | EventSubscription.Vendors,
});

obs.on('VendorEvent', ({ vendorName, eventType, eventData }) => {
  if (vendorName !== 'streamwizard-stats') return;
  if (eventType === 'SourceStats') renderLoadTree(eventData);
  if (eventType === 'OutputStats') renderHealth(eventData);
});
```

## Timing

- Once per 1000 ms the plugin sends `SourceStats` and right after it
  `OutputStats` (one job on OBS's UI thread).
- When the UI thread is busy and the last job has not run yet, that tick is
  skipped. So a gap can be 2 s; there is never a burst.

## JSON types

- `int` fields are JSON integers. `float` fields are JSON numbers with a
  decimal point: a whole value is written as `60.0`, never `60`.
- Keep the types: obs-instance-manager drops a field that is not a number
  (or bool) where it expects one. A typed client in another language may
  also care about int versus float.

---

## Event 1: `SourceStats` (load per scene, source and filter)

```jsonc
{
  "frameTime": 33.333333, // frame interval in ms (1000 / output FPS)
  "sources": [ /* node objects, see below */ ]
}
```

`sources` is the list of **all scenes and all groups** as top-level nodes
(libobs's `obs_enum_scenes` lists groups too). Each node has a `children`
array of more nodes of the same shape:

- a scene has its scene items,
- a group has its items,
- every node has its filters (after its items).

A scene used inside another scene shows up twice: as its own top-level node
and under its parent. A group shows up twice too: top-level and under the
scene it is in. **Dedupe by `uuid`** to count each source once.

### Node object

| Field         | Type   | Notes |
|---------------|--------|-------|
| `name`        | string | The source's name. |
| `category`    | string | Locale-independent: `scene`, `group`, `source`, `filter`, `transition`, or `unknown` (any other libobs source type). **Use this for logic.** |
| `displayName` | string | The kind's localized name (for example "Color Source"). Display only. |
| `kindId`      | string | Unversioned source id (for example `color_source`). Only for `source` nodes (inputs). |
| `uuid`        | string | The source's UUID. Sent when libobs has one (always on OBS 30+). |
| `width`       | int    | Source width in px. |
| `height`      | int    | Source height in px. |
| `active`      | bool   | The source is active (on program). |
| `rendered`    | bool   | The source is showing (program or preview). |
| `enabled`     | bool   | Scene items: the item is visible. Filters: the filter is on. A top-level scene: always `true`. |
| `async`       | bool   | Async video source (media, capture). Brings the async fields. Never `true` for a filter. |
| `filter`      | bool   | This node is a filter. |
| `private`     | bool   | Private (internal) source. |
| `childCount`  | int    | Number of direct children. |
| `children`    | array  | Child nodes (can be empty). |

Filters: in the SWIRL-238 runs (OBS 32.2) every filter had `active` and
`rendered` `false` and `private` `true`, in both plugins. Use `enabled` for
a filter, not `active`.

#### Timing and load fields

Durations are in **milliseconds**, as floats. Percentages are of the frame
interval (`0` to `100` and more). Until the profiler has data for a node
the numbers are `0`.

| Field | Notes |
|-------|-------|
| `tickAvg` / `tickMax` | Tick (logic) time per frame. |
| `renderAvg` / `renderMax` / `renderTotal` | CPU render time (average, maximum, sum of the passes per frame). |
| `renderGpuAvg` / `renderGpuMax` / `renderGpuTotal` | GPU render time. **`0` by default everywhere**: GPU timing is off unless `gpuProfiling` is on, and it gives data only on Direct3D (Windows). |
| `total` | `tickAvg + renderTotal + renderGpuTotal`. |
| `cpuPercentage` | `(renderTotal + tickAvg) / frame interval * 100`. |
| `gpuPercentage` | `renderGpuTotal / frame interval * 100`. |
| `totalPercentage` | `total / frame interval * 100`. |

- The three `*Percentage` fields are left out when the frame interval is 0
  (OBS has no video). While OBS renders they are always there.
- For filters, the render times have the filter's target subtracted (the
  next enabled filter or the source), so they show the filter's own cost.
  An async filter keeps its own numbers.

#### Async fields (only when `async` is `true`)

`asyncInputFps`, `asyncRenderedFps` (frames per second); `asyncInputBest`,
`asyncInputWorst`, `asyncRenderedBest`, `asyncRenderedWorst` (frame
intervals, ms). All floats.

---

## Event 2: `OutputStats` (instance health)

One object per tick. **All five blocks are always sent**: `streaming`,
`recording`, `render`, `system`, `session`. Some fields inside them are left
out; the rules are below the example.

```jsonc
{
  "streaming": {
    "active": true,
    "reconnecting": false,
    "kbps": 5980.4,            // outgoing bit rate (bytes delta over time)
    "totalBytes": 734003200,
    "droppedFrames": 12,       // dropped for network congestion (cumulative)
    "totalFrames": 54000,
    "dropPercent": 0.022,
    "congestion": 0.04,        // 0.0 (none) .. 1.0 (fully congested)
    "connectTimeMs": 38,
    "encodeSkippedFrames": 3,  // skipped for encoder lag (cumulative)
    "encodeTotalFrames": 54010,
    "encodeLagPercent": 0.0056,
    "videoEncoder": { "id": "obs_x264", "codec": "h264", "width": 1920, "height": 1080, "bitrate": 6000 },
    "audioEncoder": { "id": "ffmpeg_aac", "codec": "aac", "bitrate": 160 }
  },
  "recording": {
    "active": false,
    "totalBytes": 0,
    "diskFreeBytes": 482103762944
  },
  "render": {
    "activeFps": 60.0,
    "targetFps": 60.0,
    "avgFrameRenderMs": 2.1,
    "totalFrames": 120345,     // compositor frames rendered (cumulative)
    "laggedFrames": 4,         // render-side lagged frames (cumulative)
    "renderLagPercent": 0.0033
  },
  "system": {
    "cpuPercent": 18.7,        // this OBS process
    "memoryRssBytes": 612368384,
    "sysTotalBytes": 16777216000,
    "sysFreeBytes": 9214783488
  },
  "session": {
    "streaming": true,
    "recording": false,
    "studioMode": false,
    "programScene": "Main Scene",
    "previewScene": "Intro",   // studio mode only
    "transition": "Fade"
  }
}
```

### Field reference

| Block | Field | Type | Sent when |
|-------|-------|------|-----------|
| `streaming` | `active` | bool | always |
| `streaming` | `reconnecting` (bool), `kbps` (float), `totalBytes`, `droppedFrames`, `totalFrames`, `dropPercent` (float), `congestion` (float), `connectTimeMs` | int unless noted | OBS has a streaming output handle |
| `streaming` | `encodeSkippedFrames`, `encodeTotalFrames`, `encodeLagPercent` (float) | int unless noted | the handle has video |
| `streaming` | `videoEncoder`, `audioEncoder` | object | the handle has that encoder |
| encoder | `id`, `codec` | string | always in the block |
| encoder | `width`, `height` | int | video encoder only |
| encoder | `bitrate` | int | the encoder has settings (the *configured* kbps) |
| `recording` | `active` | bool | always |
| `recording` | `totalBytes` | int | OBS has a recording output handle |
| `recording` | `diskFreeBytes` | int | OBS has a record path (with or without a recording output) |
| `render` | `activeFps`, `targetFps`, `avgFrameRenderMs`, `renderLagPercent` | float | always |
| `render` | `totalFrames`, `laggedFrames` | int | always |
| `system` | `cpuPercent` | float | the CPU meter started at plugin start (`os_cpu_usage_info_start`; it did in every test run) |
| `system` | `memoryRssBytes`, `sysTotalBytes`, `sysFreeBytes` | int | always |
| `session` | `streaming`, `recording`, `studioMode` | bool | always |
| `session` | `programScene`, `transition` | string | there is one |
| `session` | `previewScene` | string | studio mode only |

**When does OBS have a streaming output handle?** From the first stream
start on, and it stays after the stream stopped. So the `streaming` detail
fields and the encoder blocks are sent from the first `StartStream` on,
**also after the stream stopped** (then `active` is `false` and `kbps` is
`0`). Before the first stream start only `active` is sent.

This is what the SWIRL-238 comparison recorded, the same for the old and
the new plugin (OBS 32.2, simple output mode):

- Idle before the first stream: `streaming` has only `active`.
- From `StartStream` on: every `streaming` field and both encoder blocks.
- After `StopStream`: still every field. `active` is `false`, the
  counters (`totalBytes`, `totalFrames`, ...) keep their last values, and
  `kbps` falls to `0` after one tick.
- `recording.totalBytes` and `recording.diskFreeBytes` were there in every
  event, before the first recording too (`totalBytes` `0` until then). In
  simple output mode OBS creates the recording output at start. A
  recording that shares the stream's encoder writes nothing until the
  encoder's next keyframe, so `totalBytes` can stay `0` for a few seconds
  after the recording started.

**`streaming`**: `kbps` is the bytes delta between two ticks (the first tick
with a new handle reports `0`). `droppedFrames` / `dropPercent` are
**network** drops; `encodeSkippedFrames` / `encodeLagPercent` are **encoder**
lag. `congestion` is OBS's network gauge. `bitrate` in the encoder blocks is
the configured target (kbps), not the measured `kbps`.

**`recording`**: `active`, the bytes the recording output wrote
(`totalBytes`), and the free space on the record path's volume
(`diskFreeBytes`).

**`render`**: actual and target FPS, average render time per frame, and the
render-side lagged-frame counters.

**`system`**: this OBS process's CPU % and resident memory, and the host's
total and free RAM (bytes).

**`session`**: the streaming, recording and studio mode flags, and the
names of the program scene, preview scene and transition.

## Notes

- Counters (`totalBytes`, `*Frames`, `droppedFrames`) are **cumulative**.
  Rates (`kbps`, `*Percent`) are per tick.
- A left-out field means "does not apply". Treat a missing number as
  `0` / unknown.
- Stateless: the load tree is built new on every tick from a live walk of
  OBS's scenes. The plugin keeps no per-source state between ticks.

## Checked against the old plugin

`scripts/obs-plugin/stats-compare.sh` records both plugins' events in one
headless OBS on the same scene collection and compares them field by field
(SWIRL-238). See `plugins/obs/README.md`, section Stats.

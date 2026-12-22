# Stats settings

The stats of the StreamWizard OBS plugin (`streamwizard-live`) are **on by
default** and need no setup. The events are in
[`STATS-WEBSOCKET.md`](STATS-WEBSOCKET.md).

There are two settings and two ways to change them:

- a JSON settings file, read once at start;
- two obs-websocket vendor requests, `GetStatus` and `SetEnabled` (no
  restart). `SetEnabled` saves the settings file, so a change stays after a
  restart.

Stats **off** means more than "no events": the per-frame source profiler in
OBS is off too. The plugin then costs nothing per frame.

The keys, defaults and requests are the ones of the old
`streamwizard-obs-stats-plugin` (SWIRL-237). Only the file's place and name
are new. The code is the truth: `src/swirl-stats.c`.

## Memory

CPU profiling is cheap and does not leak. The slow memory creep seen on
Linux comes from OBS's **GPU** timers on the OpenGL / EGL backend (see
`gpuProfiling`). That is why `gpuProfiling` is off by default. With the
defaults (`enabled: true`, `gpuProfiling: false`) the plugin sends the CPU
load and all output stats with a flat memory profile.

---

## Settings file

`stats.json` in this plugin's config dir (created by the first
`SetEnabled` that changes something; you can also put it there before OBS
starts):

| OS      | Path |
|---------|------|
| Linux   | `~/.config/obs-studio/plugin_config/streamwizard-live/stats.json` |
| Windows | `%APPDATA%\obs-studio\plugin_config\streamwizard-live\stats.json` |
| macOS   | `~/Library/Application Support/obs-studio/plugin_config/streamwizard-live/stats.json` |

```jsonc
{
  "enabled": true,        // master switch: send stats and run the profiler
  "gpuProfiling": false   // also measure GPU render times (Direct3D only)
}
```

- **`enabled`** (default `true`). `false`: no events, and the source
  profiler stays off. The vendor and both requests stay registered, so you
  can switch stats on again remotely.
- **`gpuProfiling`** (default `false`). GPU render timing. **Leave it off on
  Linux and in the cloud.** OBS's per-source GPU timers give data only on
  the Direct3D backend (Windows). On OpenGL the `*Gpu*` fields stay `0`
  anyway, but the timer queries leak memory in the driver under headless
  EGL (about 0.5 MB/s). Only `enabled` and `gpuProfiling` together switch
  GPU timing on.

How the file is read:

- Once, at start (in `obs_module_post_load`). Change the file before OBS
  starts, or use `SetEnabled`.
- A missing key keeps its default. A file that is not valid JSON: one
  warning, the defaults.
- **The old plugin's file:** when `stats.json` does not exist, the plugin
  reads the old `plugin_config/streamwizard-obs-stats/config.json` instead
  (same keys). It never writes that file. When both exist, `stats.json`
  wins.
- The OBS log says which file was read:
  `[streamwizard-live] stats: settings read from <path>`, or
  `no settings file (<path>); using the defaults`.

### Cloud instances

- Plugins come from the S3 prefix `plugins/`. obs-instance-manager mirrors
  it to the node and mounts it read-only into each container at
  `~/.config/obs-studio/plugins` (`src/services/storage/plugins.ts`,
  `src/clients/instance-spec.ts`, the `Binds` list). So a settings file next
  to the plugin binary is **not** read.
- A per-instance settings file goes into the instance's own config tree:
  `plugin_config/streamwizard-live/stats.json`. obs-instance-manager syncs
  `plugin_config/<plugin>/` dirs with the instance config
  (`src/services/storage/obs-sync-policy.ts`), so the file and every
  `SetEnabled` change survive a restart.
- To start an instance with stats off: put a `stats.json` with
  `"enabled": false` there before it boots.

---

## Live control over obs-websocket

Two vendor requests under the vendor name `streamwizard-stats`. Call them
with obs-websocket's `CallVendorRequest`. Both answer while stats are off.

### `GetStatus`

```js
const { responseData } = await obs.call('CallVendorRequest', {
  vendorName: 'streamwizard-stats',
  requestType: 'GetStatus',
});
// responseData: { enabled, gpuProfiling, intervalMs, version }
```

| Field          | Type   | Notes |
|----------------|--------|-------|
| `enabled`      | bool   | The current setting. |
| `gpuProfiling` | bool   | The current setting. |
| `intervalMs`   | int    | `1000` (fixed). |
| `version`      | string | This plugin's version (the repository's workspace version, for example `0.1.0`). With the old plugin installed it answers instead, with its own version. |

### `SetEnabled`

Send one field, both, or none. A field you leave out is not changed.

- Any change: applied at once (the profiler is switched on the next
  frame), `stats.json` is saved, one log line.
- Nothing sent (`{}`): no change, nothing saved.
- Answers the resulting `enabled` and `gpuProfiling`.

```js
// switch stats (and the profiler) off
await obs.call('CallVendorRequest', {
  vendorName: 'streamwizard-stats',
  requestType: 'SetEnabled',
  requestData: { enabled: false },
});

// keep stats on, GPU timing off
await obs.call('CallVendorRequest', {
  vendorName: 'streamwizard-stats',
  requestType: 'SetEnabled',
  requestData: { gpuProfiling: false },
});
```

| Field          | Type | Notes |
|----------------|------|-------|
| `enabled`      | bool | Master switch (events and profiler). |
| `gpuProfiling` | bool | GPU timing on or off. Has an effect only while `enabled` is `true`. |

Nobody calls these requests today (obs-instance-manager and the web panel
only read the events).

---

## The old plugin installed as well

When the old `streamwizard-obs-stats` module is loaded too, this plugin
steps aside: one warning (`the old streamwizard-obs-stats plugin is
installed; this plugin sends no stats (the old one does)`), no settings
read, no vendor, no requests. The old plugin then sends the events and
answers `GetStatus` (with its own version) and `SetEnabled` (it writes its
own `config.json`). Remove the old plugin to switch over; this plugin then
reads the old `config.json` as long as there is no `stats.json`.

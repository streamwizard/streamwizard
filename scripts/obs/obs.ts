#!/usr/bin/env bun
/**
 * obs-websocket v5 helper for the SWIRL-21 end-to-end test.
 *
 *   bun scripts/obs/obs.ts call <RequestType> [json]   any request, prints responseData
 *   bun scripts/obs/obs.ts inputs                      inputs, kinds, audio monitor type
 *   bun scripts/obs/obs.ts monitoring-off [input...]   monitor type NONE (listed or all audio inputs)
 *   bun scripts/obs/obs.ts set-srt <input>             media source URL from env OBS_SRT_URL
 *   bun scripts/obs/obs.ts record start|stop|status
 *   bun scripts/obs/obs.ts stats-log <out.csv> [interval_s=10]
 *   bun scripts/obs/obs.ts meters <input> [seconds=10]
 *
 * Env: OBS_HOST (default: WSL default gateway from `ip route show default`),
 * OBS_PORT (4455). No password (the server must have auth off).
 *
 * Safety: monitoring-off can only ever send OBS_MONITORING_TYPE_NONE. set-srt
 * reads the secret URL from the environment only and prints just the first 4
 * characters of the streamid. `call` is unrestricted: use it with care.
 * Limits: no authentication, one request at a time, no reconnect.
 */
import { appendFileSync, writeFileSync } from "node:fs";

const MONITOR_NONE = "OBS_MONITORING_TYPE_NONE";

function fail(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

function defaultHost(): string {
  if (process.env.OBS_HOST) return process.env.OBS_HOST;
  const r = Bun.spawnSync(["ip", "route", "show", "default"]);
  const m = new TextDecoder().decode(r.stdout).match(/default via (\S+)/);
  if (!m) fail("OBS_HOST not set and no default gateway found");
  return m[1];
}

class Obs {
  private ws!: WebSocket;
  private pending = new Map<string, { res: (d: any) => void; rej: (e: Error) => void }>();
  private n = 0;
  onEvent: (type: string, data: any) => void = () => {};

  async connect(eventSubscriptions?: number): Promise<void> {
    const host = defaultHost();
    const port = process.env.OBS_PORT ?? "4455";
    const url = `ws://${host}:${port}`;
    await new Promise<void>((resolve, reject) => {
      let identified = false;
      const ws = new WebSocket(url);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error(`timeout connecting to ${url}`)), 5000);
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`OBS unreachable at ${url} (is OBS running with obs-websocket enabled?)`));
      };
      ws.onclose = () => {
        for (const p of this.pending.values()) p.rej(new Error("connection closed"));
        this.pending.clear();
        if (!identified) {
          clearTimeout(timer);
          reject(new Error(`connection to ${url} closed during handshake`));
        }
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data));
        switch (msg.op) {
          case 0: {
            if (msg.d.authentication) {
              reject(new Error("OBS requires a password; this tool supports no auth"));
              return;
            }
            const d: any = { rpcVersion: 1 };
            if (eventSubscriptions !== undefined) d.eventSubscriptions = eventSubscriptions;
            ws.send(JSON.stringify({ op: 1, d }));
            break;
          }
          case 2:
            identified = true;
            clearTimeout(timer);
            resolve();
            break;
          case 5:
            this.onEvent(msg.d.eventType, msg.d.eventData);
            break;
          case 7: {
            const p = this.pending.get(msg.d.requestId);
            if (!p) break;
            this.pending.delete(msg.d.requestId);
            if (msg.d.requestStatus.result) p.res(msg.d.responseData ?? {});
            else
              p.rej(
                new Error(
                  `${msg.d.requestType} failed: code ${msg.d.requestStatus.code} ${msg.d.requestStatus.comment ?? ""}`.trim(),
                ),
              );
            break;
          }
        }
      };
    });
  }

  request(requestType: string, requestData?: unknown): Promise<any> {
    const requestId = `r${++this.n}`;
    return new Promise((res, rej) => {
      this.pending.set(requestId, { res, rej });
      const d: any = { requestType, requestId };
      if (requestData !== undefined) d.requestData = requestData;
      this.ws.send(JSON.stringify({ op: 6, d }));
    });
  }

  close() {
    this.ws.onclose = null;
    this.ws.close();
  }
}

async function monitorType(obs: Obs, name: string): Promise<string | null> {
  try {
    const r = await obs.request("GetInputAudioMonitorType", { inputName: name });
    return r.monitorType as string;
  } catch {
    return null; // input has no audio
  }
}

async function listInputs(obs: Obs): Promise<{ inputName: string; inputKind: string }[]> {
  return (await obs.request("GetInputList")).inputs;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function onSignal(fn: () => void) {
  process.on("SIGINT", fn);
  process.on("SIGTERM", fn);
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log("usage: bun scripts/obs/obs.ts call|inputs|monitoring-off|set-srt|record|stats-log|meters ... (see file header)");
    return;
  }
  const obs = new Obs();
  if (cmd === "meters") await obs.connect(1 << 16);
  else await obs.connect();

  try {
    switch (cmd) {
      case "call": {
        if (!args[0]) fail("usage: call <RequestType> [json]");
        let data: unknown;
        if (args[1]) {
          try {
            data = JSON.parse(args[1]);
          } catch {
            fail("request data is not valid JSON");
          }
        }
        console.log(JSON.stringify(await obs.request(args[0], data), null, 2));
        break;
      }
      case "inputs": {
        for (const i of await listInputs(obs)) {
          const mt = await monitorType(obs, i.inputName);
          console.log(`${i.inputName}\t${i.inputKind}\t${mt ?? "(no audio)"}`);
        }
        break;
      }
      case "monitoring-off": {
        const names = args.length ? args : [];
        if (!names.length) {
          for (const i of await listInputs(obs)) if ((await monitorType(obs, i.inputName)) !== null) names.push(i.inputName);
        }
        for (const name of names) {
          const before = await monitorType(obs, name);
          if (before === null) {
            console.log(`${name}: no audio, skipped`);
            continue;
          }
          if (before !== MONITOR_NONE) await obs.request("SetInputAudioMonitorType", { inputName: name, monitorType: MONITOR_NONE });
          console.log(`${name}: ${before} -> ${await monitorType(obs, name)}`);
        }
        break;
      }
      case "set-srt": {
        const name = args[0];
        if (!name) fail("usage: set-srt <inputName> (URL in env OBS_SRT_URL)");
        const url = process.env.OBS_SRT_URL;
        if (!url) fail("OBS_SRT_URL is not set");
        const cur = await obs.request("GetInputSettings", { inputName: name });
        if (!/ffmpeg_source/.test(cur.inputKind)) fail(`input '${name}' is ${cur.inputKind}, not a media source (ffmpeg_source)`);
        const keys = Object.keys(cur.inputSettings);
        console.log(`current settings keys: ${keys.join(", ") || "(none)"}`);
        await obs.request("SetInputSettings", {
          inputName: name,
          inputSettings: { input: url, is_local_file: false },
          overlay: true,
        });
        const sid = url.match(/streamid=([^&]*)/);
        console.log(`${name}: input URL set (streamid=${sid ? sid[1].slice(0, 4) + "…" : "none"})`);
        break;
      }
      case "record": {
        const sub = args[0];
        if (sub === "start") {
          await obs.request("StartRecord");
          console.log("recording started");
        } else if (sub === "stop") {
          const r = await obs.request("StopRecord");
          console.log(`recording stopped: ${r.outputPath}`);
        } else if (sub === "status") {
          console.log(JSON.stringify(await obs.request("GetRecordStatus"), null, 2));
        } else fail("usage: record start|stop|status");
        break;
      }
      case "stats-log": {
        const out = args[0];
        if (!out) fail("usage: stats-log <out.csv> [interval_s=10]");
        const interval = Number(args[1] ?? 10);
        if (!(interval > 0)) fail("interval must be > 0");
        writeFileSync(
          out,
          "time,cpuUsage,activeFps,averageFrameRenderTime,renderSkippedFrames,renderTotalFrames,outputSkippedFrames,outputTotalFrames,memoryUsage,recordOutputBytes,recordOutputDuration\n",
        );
        let stop = false;
        onSignal(() => (stop = true));
        while (!stop) {
          const s = await obs.request("GetStats");
          let bytes = "";
          let dur = "";
          try {
            const rs = await obs.request("GetRecordStatus");
            if (rs.outputActive) {
              bytes = String(rs.outputBytes);
              dur = String(rs.outputDuration);
            }
          } catch {}
          appendFileSync(
            out,
            [
              new Date().toISOString(),
              s.cpuUsage,
              s.activeFps,
              s.averageFrameRenderTime,
              s.renderSkippedFrames,
              s.renderTotalFrames,
              s.outputSkippedFrames,
              s.outputTotalFrames,
              s.memoryUsage,
              bytes,
              dur,
            ].join(",") + "\n",
          );
          for (let t = 0; t < interval * 10 && !stop; t++) await sleep(100);
        }
        break;
      }
      case "meters": {
        const name = args[0];
        if (!name) fail("usage: meters <inputName> [seconds=10]");
        const secs = Number(args[1] ?? 10);
        let peak = 0;
        obs.onEvent = (type, d) => {
          if (type !== "InputVolumeMeters") return;
          const inp = d.inputs.find((i: any) => i.inputName === name);
          if (!inp) return;
          for (const ch of inp.inputLevelsMul) peak = Math.max(peak, ch[1]);
        };
        let stop = false;
        onSignal(() => (stop = true));
        for (let s = 0; s < secs && !stop; s++) {
          peak = 0;
          await sleep(1000);
          console.log(`t=${s + 1}s peak ${peak > 0 ? (20 * Math.log10(peak)).toFixed(1) : "-inf"} dBFS`);
        }
        break;
      }
      default:
        fail(`unknown command '${cmd}'`);
    }
  } finally {
    obs.close();
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));

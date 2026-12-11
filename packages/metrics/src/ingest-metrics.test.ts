import { describe, expect, test } from "bun:test";
import { hostSystemPoint, ingestStreamPoint } from "./ingest-metrics";

// Line protocol at a fixed time, so the assertions read like what Influx gets.
const line = (p: ReturnType<typeof hostSystemPoint>) => p.timestamp(1).toLineProtocol();

describe("ingest_stream point", () => {
  test("tags, float stats and the string fields", () => {
    const p = ingestStreamPoint({
      sessionId: "s1",
      userId: "u1",
      protocol: "swl",
      streamKeyId: "k1",
      label: "Cam 1",
      feedState: "degraded",
      stats: { kbps: 4200, rtt_ms: 31.5, pkt_recv_loss: 0, bad: NaN },
    });
    expect(line(p)).toBe(
      'ingest_stream,protocol=swl,session_id=s1,stream_key_id=k1,user_id=u1 ' +
        'feed_state="degraded",kbps=4200,label="Cam 1",pkt_recv_loss=0,rtt_ms=31.5 1',
    );
  });

  test("no stream key, label or feed state: those are left out", () => {
    const p = ingestStreamPoint({ sessionId: "s1", userId: "u1", protocol: "srt", streamKeyId: "", label: null, stats: { kbps: 1 } });
    expect(line(p)).toBe("ingest_stream,protocol=srt,session_id=s1,user_id=u1 kbps=1 1");
  });
});

describe("host_system point", () => {
  test("node_id tag, every finite value a float", () => {
    const p = hostSystemPoint("n1", { ws_broadcast_connected: 1, ingest_lookup_failures: 2, x: Infinity });
    expect(line(p)).toBe("host_system,node_id=n1 ingest_lookup_failures=2,ws_broadcast_connected=1 1");
  });
});

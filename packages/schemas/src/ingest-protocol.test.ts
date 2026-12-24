import { expect, test } from "bun:test";
import { ingestProtocolName } from "./ingest-protocol";
import { IngestStatsPayloadSchema } from "./streamwizard-events";

test("the Live app's protocol goes by the app's name", () => {
  expect(ingestProtocolName("swl")).toBe("StreamWizard Live");
  expect(ingestProtocolName("srtla")).toBe("SRTLA");
});

test("every protocol an ingest reports has a name, and a new one keeps its own", () => {
  for (const protocol of IngestStatsPayloadSchema.shape.protocol.options) {
    expect(ingestProtocolName(protocol)).toMatch(/^[A-Z]/);
  }
  expect(ingestProtocolName("whip")).toBe("WHIP");
});

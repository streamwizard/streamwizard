import { expect, test } from "bun:test";
import { ingestKeyDmEmbed } from "./ingest-key-dm";

const MANAGE = "https://example.test/dashboard/irl/ingest";

test("leads with the Live app, then SRT, SRTLA and the key", () => {
  const embed = ingestKeyDmEmbed("Belabox", "abc123", "ingest.example.test", MANAGE).embeds![0]!;

  expect(embed.description!.split("\n\n")[0]).toContain("StreamWizard Live app");
  expect(embed.description).toContain("Don't share this key");
  const names = embed.fields!.map((f) => f.name);
  expect(names[0]).toStartWith("SRT URL");
  expect(names[1]).toStartWith("SRTLA URL");
  expect(names[2]).toStartWith("Stream key");
  expect(embed.fields![0]!.value).toContain("srt://ingest.example.test:8888");
  expect(embed.fields![1]!.value).toContain("srtla://ingest.example.test:5000");
  expect(embed.fields![2]!.value).toBe("||```abc123```||");
  // One name for the key: "Stream ID" is gone.
  expect(JSON.stringify(embed)).not.toContain("Stream ID");
});

test("no host: no URLs and no placeholder, the key is still sent", () => {
  const embed = ingestKeyDmEmbed("Phone", "abc123", null, MANAGE).embeds![0]!;
  const json = JSON.stringify(embed);

  expect(json).not.toContain("srt://");
  expect(json).not.toContain("your-stream-server");
  expect(embed.fields!.map((f) => f.name)).toContain("Stream server");
  expect(json).toContain("abc123");
});

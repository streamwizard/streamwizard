import { describe, expect, test } from "bun:test";
import { obsNodeCapacitySchema } from "./obs-node";

const node = { name: "gpu-box-1", max_instances: 10, api_url: "" };
const apiUrl = (value: unknown) => obsNodeCapacitySchema.safeParse({ ...node, api_url: value });

describe("obsNodeCapacitySchema api_url", () => {
  test("a blank field becomes null, so the node fills it in itself", () => {
    expect(apiUrl("").data?.api_url).toBeNull();
    expect(apiUrl("   ").data?.api_url).toBeNull();
    expect(apiUrl(null).data?.api_url).toBeNull();
  });

  test("an http or https address with an optional port and path passes", () => {
    for (const url of [
      "http://100.64.0.10:3000",
      "http://100.64.0.10:3000/",
      "https://obs-node-1.example.org",
      "https://obs-node-1.example.org/node",
    ]) {
      expect(apiUrl(url).data?.api_url).toBe(url);
    }
  });

  test("surrounding spaces are trimmed", () => {
    expect(apiUrl("  http://100.64.0.10:3000 ").data?.api_url).toBe("http://100.64.0.10:3000");
  });

  test("only http and https are accepted", () => {
    for (const url of ["ftp://100.64.0.10/", "file:///etc/hostname", "javascript:alert(1)", "ws://100.64.0.10:3000", "100.64.0.10:3000", "not a url"]) {
      const parsed = apiUrl(url);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.message).toBe("Must be a valid http:// or https:// URL");
    }
  });

  test("the address carries no username, password, query or fragment", () => {
    for (const url of [
      "https://user@obs-node-1.example.org",
      "https://user:pw@obs-node-1.example.org",
      "https://obs-node-1.example.org/?next=1",
      "https://obs-node-1.example.org?",
      "https://obs-node-1.example.org/#top",
    ]) {
      const parsed = apiUrl(url);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.message).toBe("Use the node's address only: no username, password, query or fragment");
    }
  });

  test("a value that is not a string, or is too long, is refused", () => {
    expect(apiUrl(42).success).toBe(false);
    expect(apiUrl(`https://obs-node-1.example.org/${"a".repeat(2048)}`).success).toBe(false);
  });
});

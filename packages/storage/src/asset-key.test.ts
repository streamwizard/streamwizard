import { expect, test } from "bun:test";
import { accountAssetsPrefix, assetKey, assetKeyEnvironment, isAssetKeyOf } from "./asset-key";

const userId = "0e0e0000-0000-4000-8000-000000000041";
const assetId = "a55e0000-0000-4000-8000-000000000041";
const older = `assets/${userId}/${assetId}/clip.png`;

test("a new file says which environment it belongs to, an older one doesn't", () => {
  const key = assetKey({ userId, environment: "staging", assetId, fileName: "clip.png" });
  expect(key).toBe(`assets/${userId}/staging/${assetId}/clip.png`);
  expect(key).toStartWith(accountAssetsPrefix(userId));
  expect(assetKeyEnvironment(key)).toBe("staging");
  expect(assetKeyEnvironment(older)).toBeNull();
  // A file may be called anything.
  expect(assetKeyEnvironment(`assets/${userId}/${assetId}/staging`)).toBeNull();
});

test("a file belongs to one user and one asset, in both forms", () => {
  for (const key of [older, `assets/${userId}/production/${assetId}/clip.png`]) {
    expect(isAssetKeyOf(key, userId, assetId)).toBe(true);
    expect(isAssetKeyOf(key, assetId, assetId)).toBe(false);
    expect(isAssetKeyOf(key, userId, userId)).toBe(false);
  }
});

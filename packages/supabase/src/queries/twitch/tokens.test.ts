import { describe, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { createTestClient, type TestRow } from "../../lib/test-client";

// Dummy key, set before the crypto module first reads it.
process.env.TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("hex");

const { decryptToken, encryptToken } = await import("../../crypto");
const { getNewerChannelAccessToken, getStoredChannelTokens, replaceChannelTokens, storeRefreshedChannelTokens } =
  await import("./tokens");

/**
 * Several processes refresh the same channel's Twitch tokens. The row takes
 * the first grant that arrives; a refresh that comes second goes on with the
 * stored tokens instead of writing its own over them.
 */

const CHANNEL = "channel-1";

function tokenColumns(accessToken: string, refreshToken: string): TestRow {
  const access = encryptToken(accessToken);
  const refresh = encryptToken(refreshToken);
  return {
    access_token_ciphertext: access.ciphertext,
    access_token_iv: access.iv,
    access_token_tag: access.authTag,
    refresh_token_ciphertext: refresh.ciphertext,
    refresh_token_iv: refresh.iv,
    refresh_token_tag: refresh.authTag,
  };
}

function setup(rows?: TestRow[]) {
  const tables = {
    integrations_twitch: rows ?? [
      { id: "row-1", twitch_user_id: CHANNEL, ...tokenColumns("access-0", "refresh-0") },
      { id: "row-2", twitch_user_id: "channel-2", ...tokenColumns("other-access", "other-refresh") },
    ],
  };
  const row = (channel = CHANNEL) => tables.integrations_twitch.find((r) => r.twitch_user_id === channel)!;
  const tokens = (channel = CHANNEL) => {
    const r = row(channel) as Record<string, string>;
    return {
      access: decryptToken(r.access_token_ciphertext!, r.access_token_iv!, r.access_token_tag!),
      refresh: decryptToken(r.refresh_token_ciphertext!, r.refresh_token_iv!, r.refresh_token_tag!),
    };
  };
  return { client: createTestClient(tables), row, tokens };
}

const grant = (name: string) => ({ access_token: `access-${name}`, refresh_token: `refresh-${name}`, expires_in: 3600 });

describe("getStoredChannelTokens", () => {
  test("returns the channel's own tokens and the stored refresh ciphertext", async () => {
    const { client, row } = setup();
    expect(await getStoredChannelTokens(client, CHANNEL)).toEqual({
      accessToken: "access-0",
      refreshToken: "refresh-0",
      refreshTokenCiphertext: row().refresh_token_ciphertext as string,
    });
  });

  test("throws for a channel without a row or without a refresh token", async () => {
    const { client } = setup([
      { id: "row-1", twitch_user_id: CHANNEL, ...tokenColumns("access-0", "refresh-0"), refresh_token_ciphertext: null },
    ]);
    await expect(getStoredChannelTokens(client, CHANNEL)).rejects.toThrow("No refresh token found for channel");
    await expect(getStoredChannelTokens(client, "unknown")).rejects.toThrow("No Twitch integration found for channel");
  });

  test("a row without an access token still gives its refresh token", async () => {
    const { client } = setup([
      { id: "row-1", twitch_user_id: CHANNEL, ...tokenColumns("access-0", "refresh-0"), access_token_ciphertext: null },
    ]);
    expect(await getStoredChannelTokens(client, CHANNEL)).toMatchObject({ accessToken: null, refreshToken: "refresh-0" });
  });
});

describe("replaceChannelTokens", () => {
  test("writes while the row still holds the refresh token value it was read with", async () => {
    const { client, tokens } = setup();
    const read = await getStoredChannelTokens(client, CHANNEL);

    expect(await replaceChannelTokens(client, CHANNEL, read.refreshTokenCiphertext, grant("a"))).toBe(true);
    expect(tokens()).toEqual({ access: "access-a", refresh: "refresh-a" });
    expect(tokens("channel-2")).toEqual({ access: "other-access", refresh: "other-refresh" });
  });

  test("writes nothing once the row holds another value", async () => {
    const { client, tokens } = setup();
    const read = await getStoredChannelTokens(client, CHANNEL);
    await replaceChannelTokens(client, CHANNEL, read.refreshTokenCiphertext, grant("a"));

    expect(await replaceChannelTokens(client, CHANNEL, read.refreshTokenCiphertext, grant("b"))).toBe(false);
    expect(tokens()).toEqual({ access: "access-a", refresh: "refresh-a" });
  });

  test("another channel's ciphertext does not open this channel's row", async () => {
    const { client, row, tokens } = setup();
    const other = row("channel-2").refresh_token_ciphertext as string;

    expect(await replaceChannelTokens(client, CHANNEL, other, grant("a"))).toBe(false);
    expect(tokens()).toEqual({ access: "access-0", refresh: "refresh-0" });
  });
});

describe("storeRefreshedChannelTokens", () => {
  test("stores the grant of the only refresh and returns its access token", async () => {
    const { client, tokens } = setup();
    const read = await getStoredChannelTokens(client, CHANNEL);

    expect(await storeRefreshedChannelTokens(client, CHANNEL, read, grant("a"))).toBe("access-a");
    expect(tokens()).toEqual({ access: "access-a", refresh: "refresh-a" });
  });

  test("of two refreshes that read the same tokens, the second goes on with the first one's", async () => {
    const { client, tokens } = setup();
    // Both processes read before either stores.
    const first = await getStoredChannelTokens(client, CHANNEL);
    const second = await getStoredChannelTokens(client, CHANNEL);

    expect(await storeRefreshedChannelTokens(client, CHANNEL, first, grant("a"))).toBe("access-a");
    expect(await storeRefreshedChannelTokens(client, CHANNEL, second, grant("b"))).toBe("access-a");
    expect(tokens()).toEqual({ access: "access-a", refresh: "refresh-a" });
  });

  test("the second also yields when Twitch gave both refreshes the same refresh token", async () => {
    const { client, tokens } = setup();
    const first = await getStoredChannelTokens(client, CHANNEL);
    const second = await getStoredChannelTokens(client, CHANNEL);
    const sameRefresh = (name: string) => ({ ...grant(name), refresh_token: "refresh-0" });

    await storeRefreshedChannelTokens(client, CHANNEL, first, sameRefresh("a"));
    expect(await storeRefreshedChannelTokens(client, CHANNEL, second, sameRefresh("b"))).toBe("access-a");
    expect(tokens()).toEqual({ access: "access-a", refresh: "refresh-0" });
  });

  test("a row that was only re-encrypted since the read still takes the grant", async () => {
    const { client, row, tokens } = setup();
    const read = await getStoredChannelTokens(client, CHANNEL);
    // A key rotation: the same tokens under new ciphertexts.
    Object.assign(row(), tokenColumns("access-0", "refresh-0"));

    expect(await storeRefreshedChannelTokens(client, CHANNEL, read, grant("a"))).toBe("access-a");
    expect(tokens()).toEqual({ access: "access-a", refresh: "refresh-a" });
  });

  test("fails when the newer grant has no access token to go on with", async () => {
    const { client, row } = setup();
    const read = await getStoredChannelTokens(client, CHANNEL);
    Object.assign(row(), tokenColumns("access-x", "refresh-x"), { access_token_ciphertext: null });

    await expect(storeRefreshedChannelTokens(client, CHANNEL, read, grant("a"))).rejects.toThrow(
      "No access token found for channel",
    );
  });
});

describe("getNewerChannelAccessToken", () => {
  test("is null while the row holds the tokens that were read, re-encrypted or not", async () => {
    const { client, row } = setup();
    const read = await getStoredChannelTokens(client, CHANNEL);

    expect(await getNewerChannelAccessToken(client, CHANNEL, read)).toBeNull();
    Object.assign(row(), tokenColumns("access-0", "refresh-0"));
    expect(await getNewerChannelAccessToken(client, CHANNEL, read)).toBeNull();
  });

  test("is the stored access token once another refresh has stored its grant", async () => {
    const { client } = setup();
    const first = await getStoredChannelTokens(client, CHANNEL);
    const second = await getStoredChannelTokens(client, CHANNEL);
    await storeRefreshedChannelTokens(client, CHANNEL, first, grant("a"));

    expect(await getNewerChannelAccessToken(client, CHANNEL, second)).toBe("access-a");
  });
});

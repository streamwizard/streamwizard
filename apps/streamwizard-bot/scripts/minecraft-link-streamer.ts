/**
 * Dev only: links a remote streamer to a Minecraft server without the web app.
 *
 * The dev web app and Supabase auth only run on localhost, so someone on
 * another PC can't sign in there. This uses Twitch's device code flow instead:
 * the streamer opens twitch.tv/activate, types the code this prints and
 * approves. Then it does what the Twitch sign-in callback would: a StreamWizard
 * account (made if their Twitch id has none), their tokens (encrypted) and
 * scopes, the EventSub subscriptions on the dev conduit (so their redeems reach
 * the bot), and finally the minecraft_players link to their Minecraft player.
 *
 *   cd apps/streamwizard-bot
 *   doppler run --config dev_streamwizard_bot -- bun scripts/minecraft-link-streamer.ts --player <minecraft name> [--server smp]
 *
 * It waits up to the code's lifetime (about 30 minutes) for the approval.
 */
import { parseArgs } from "node:util";
import { TwitchApi, validateTwitchToken } from "@repo/twitch-api";
import { twitchScopesFor } from "@repo/schemas/twitch-scopes";
import { supabase } from "@repo/supabase";
import { encryptToken } from "@repo/supabase/crypto";
import { buildNeededEventSubscriptions } from "@repo/twitch-eventsub/subscriptions";

const { values } = parseArgs({ options: { player: { type: "string" }, server: { type: "string", default: "smp" } } });
const playerName = values.player?.trim();
const serverId = values.server!;
if (!playerName || !/^[A-Za-z0-9_]{3,16}$/.test(playerName)) throw new Error("--player <minecraft name> is required (3-16 letters, digits, _)");

const clientId = need("TWITCH_CLIENT_ID");
const clientSecret = need("TWITCH_CLIENT_SECRET");
const conduitId = need("TWITCH_CONDUIT_ID");
need("TOKEN_ENCRYPTION_KEY");

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (run with doppler --config dev_streamwizard_bot)`);
  return value;
}

const log = (line: string) => console.log(`[link-streamer] ${line}`);

// ── 1. Minecraft player (Mojang), first: a typo fails before anyone approves anything ──
const mojang = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(playerName)}`);
if (mojang.status === 404 || mojang.status === 204) throw new Error(`No Minecraft account is called ${playerName}`);
if (!mojang.ok) throw new Error(`Mojang lookup failed: HTTP ${mojang.status}`);
const profile = (await mojang.json()) as { id: string; name: string };
const playerUuid = profile.id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5").toLowerCase();
log(`Minecraft player ${profile.name} = ${playerUuid}`);

// ── 2. Device code ──
const scopes = twitchScopesFor(["minecraft"]).join(" ");
const deviceRes = await fetch("https://id.twitch.tv/oauth2/device", {
  method: "POST",
  body: new URLSearchParams({ client_id: clientId, scopes }),
});
if (!deviceRes.ok) throw new Error(`Twitch device code: HTTP ${deviceRes.status} ${await deviceRes.text()}`);
const device = (await deviceRes.json()) as { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number };
log(`SEND THIS TO THE STREAMER: ${device.verification_uri}  (code ${device.user_code}, valid ${Math.round(device.expires_in / 60)} min)`);
log("Waiting for them to approve…");

// ── 3. Wait for the approval ──
let token: { access_token: string; refresh_token: string; expires_in: number } | null = null;
const deadline = Date.now() + device.expires_in * 1000;
let interval = Math.max(device.interval, 5) * 1000;
while (!token && Date.now() < deadline) {
  await Bun.sleep(interval);
  const res = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      scopes,
      device_code: device.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }),
  });
  if (res.ok) {
    token = (await res.json()) as typeof token;
    break;
  }
  const body = (await res.json().catch(() => ({}))) as { message?: string };
  if (body.message === "authorization_pending") continue;
  if (body.message === "slow_down") {
    interval += 5000;
    continue;
  }
  throw new Error(`Twitch token: HTTP ${res.status} ${body.message ?? ""}`);
}
if (!token) throw new Error("The code expired before the streamer approved it. Run again.");

const validation = await validateTwitchToken(token.access_token);
if (!validation.user_id || !validation.login) throw new Error("The Twitch token has no user");
const twitchUserId = validation.user_id;
const login = validation.login;
log(`Approved by Twitch user ${login} (${twitchUserId}); scopes: ${validation.scopes.join(" ")}`);

// ── 4. StreamWizard account ──
const usersRes = await fetch(`https://api.twitch.tv/helix/users?id=${twitchUserId}`, {
  headers: { Authorization: `Bearer ${token.access_token}`, "Client-Id": clientId },
});
const twitchUser = ((await usersRes.json()) as { data?: { display_name: string; profile_image_url: string; broadcaster_type: string; description: string }[] }).data?.[0];

const { data: existing, error: existingError } = await supabase.from("integrations_twitch").select("user_id").eq("twitch_user_id", twitchUserId).maybeSingle();
if (existingError) throw existingError;
let userId = existing?.user_id ?? null;
if (userId) {
  log(`Existing StreamWizard account ${userId}`);
} else {
  const { data, error } = await supabase.auth.admin.createUser({
    email: `twitch-${twitchUserId}@dev-streamers.local`,
    email_confirm: true,
    user_metadata: { name: twitchUser?.display_name ?? login, avatar_url: twitchUser?.profile_image_url ?? null },
  });
  if (error || !data.user) throw error ?? new Error("createUser returned no user");
  userId = data.user.id;
  // What the auth trigger does for a Twitch sign-up (this account was made with email, so it didn't).
  const { error: intError } = await supabase.from("integrations").upsert({ user_id: userId }, { onConflict: "user_id" });
  if (intError) throw intError;
  const { error: twError } = await supabase.from("integrations_twitch").insert({
    user_id: userId,
    twitch_user_id: twitchUserId,
    twitch_username: twitchUser?.display_name ?? login,
    profile_image_url: twitchUser?.profile_image_url ?? null,
    broadcaster_type: twitchUser?.broadcaster_type ?? null,
    description: twitchUser?.description ?? null,
  });
  if (twError) throw twError;
  log(`Made StreamWizard account ${userId}`);
}

// ── 5. Tokens and scopes, like the Twitch callback ──
const access = encryptToken(token.access_token);
const refresh = encryptToken(token.refresh_token);
const { error: tokenError } = await supabase
  .from("integrations_twitch")
  .update({
    access_token_ciphertext: access.ciphertext,
    access_token_iv: access.iv,
    access_token_tag: access.authTag,
    refresh_token_ciphertext: refresh.ciphertext,
    refresh_token_iv: refresh.iv,
    refresh_token_tag: refresh.authTag,
    token_expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString(),
    twitch_scopes: validation.scopes,
    scopes_synced_at: new Date().toISOString(),
  })
  .eq("user_id", userId);
if (tokenError) throw tokenError;
log("Tokens saved");

// ── 6. EventSub on the dev conduit ──
const api = new TwitchApi(null);
const needed = buildNeededEventSubscriptions({ twitchUserId, grantedScopes: validation.scopes, conduitId, webhook: null });
let made = 0;
let failed = 0;
for (const sub of needed) {
  try {
    await api.eventsub.createSubscription(sub, "");
    made++;
  } catch (err) {
    const status = (err as { response?: { status?: number } }).response?.status;
    if (status === 409) continue; // already there
    failed++;
    log(`EventSub ${sub.type} failed: HTTP ${status ?? "?"}`);
  }
}
log(`EventSub: ${made} made, ${needed.length - made - failed} already there, ${failed} failed`);

// ── 7. The Minecraft link ──
const { error: linkError } = await supabase
  .from("minecraft_players")
  .upsert({ user_id: userId, server_id: serverId, player_uuid: playerUuid, player_name: profile.name }, { onConflict: "user_id,server_id" });
if (linkError) throw linkError;
log(`DONE: ${login} is linked to ${profile.name} on server ${serverId}`);
process.exit(0);

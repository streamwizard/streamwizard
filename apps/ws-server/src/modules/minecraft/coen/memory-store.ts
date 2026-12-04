import { supabase } from "@repo/supabase";
import { MAX_ENTRY, MAX_READ_ENTRIES, type CoenMemoryStore } from "./memory";

// AI Coen's memory in the database, read and written with the service role: one row per server and player with the
// facts (minecraft_coen_players) and his notes, only ever added to (minecraft_coen_journal). Migration
// 20261115120000_minecraft_coen_memory.sql.

async function player(serverId: string, uuid: string) {
  const { data, error } = await supabase.from("minecraft_coen_players").select("meetings, kills, claims_coen, last_seen_at").eq("server_id", serverId).eq("player_uuid", uuid).maybeSingle();
  if (error) throw new Error(`read minecraft_coen_players: ${error.message}`);
  return data;
}

export const coenMemoryStore: CoenMemoryStore = {
  async read(serverId, playerUuid) {
    const row = await player(serverId, playerUuid);
    if (!row) return null;
    const journal = await supabase
      .from("minecraft_coen_journal")
      .select("entry, village, created_at")
      .eq("server_id", serverId)
      .eq("player_uuid", playerUuid)
      .order("created_at", { ascending: false })
      .limit(MAX_READ_ENTRIES);
    if (journal.error) throw new Error(`read minecraft_coen_journal: ${journal.error.message}`);
    return {
      meetings: row.meetings,
      kills: row.kills,
      claimsCoen: row.claims_coen,
      lastSeenAt: row.last_seen_at ? Date.parse(row.last_seen_at) : null,
      entries: journal.data.map((e) => ({ text: e.entry, village: e.village, at: Date.parse(e.created_at) })).reverse(),
    };
  },

  async gossip(serverId, exceptUuids, limit) {
    let query = supabase.from("minecraft_coen_journal").select("player_uuid, player_name, entry, village, created_at").eq("server_id", serverId).order("created_at", { ascending: false }).limit(limit + exceptUuids.length * MAX_READ_ENTRIES);
    if (exceptUuids.length) query = query.not("player_uuid", "in", `(${exceptUuids.join(",")})`);
    const { data, error } = await query;
    if (error) throw new Error(`read minecraft_coen_journal: ${error.message}`);
    return data.slice(0, limit).map((e) => ({ name: e.player_name, text: e.entry, village: e.village, at: Date.parse(e.created_at) }));
  },

  async write(serverId, who, note) {
    const seenAt = new Date(note.seenAt).toISOString();
    const before = await player(serverId, who.uuid);
    const { error } = await supabase.from("minecraft_coen_players").upsert(
      {
        server_id: serverId,
        player_uuid: who.uuid,
        player_name: who.name,
        meetings: (before?.meetings ?? 0) + 1,
        kills: before?.kills ?? 0,
        claims_coen: (before?.claims_coen ?? false) || note.claimsCoen,
        last_seen_at: seenAt,
      },
      { onConflict: "server_id,player_uuid" },
    );
    if (error) throw new Error(`write minecraft_coen_players: ${error.message}`);
    const entry = note.entry.trim().slice(0, MAX_ENTRY);
    if (!entry) return;
    const added = await supabase.from("minecraft_coen_journal").insert({ server_id: serverId, player_uuid: who.uuid, player_name: who.name, entry, village: note.village, created_at: seenAt });
    if (added.error) throw new Error(`write minecraft_coen_journal: ${added.error.message}`);
  },

  async killed(serverId, who) {
    const before = await player(serverId, who.uuid);
    const { error } = await supabase.from("minecraft_coen_players").upsert(
      {
        server_id: serverId,
        player_uuid: who.uuid,
        player_name: who.name,
        meetings: before?.meetings ?? 0,
        kills: (before?.kills ?? 0) + 1,
        claims_coen: before?.claims_coen ?? false,
        last_seen_at: before?.last_seen_at ?? null,
      },
      { onConflict: "server_id,player_uuid" },
    );
    if (error) throw new Error(`write minecraft_coen_players: ${error.message}`);
  },
};

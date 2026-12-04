import { supabase } from "@repo/supabase";
import { MAX_ENTRY, MAX_READ_ENTRIES, type WizardNotesStore } from "./notes";

// The Wizard's memory in the database, read and written with the service role:
// one row per server and player with the exact facts (minecraft_wizard_notes,
// 20261113190000 + 20261114120000), and his journal on them, one entry per
// visit, only ever added to (minecraft_wizard_journal, 20261114130000).

export const wizardNotesStore: WizardNotesStore = {
  async read(serverId, playerUuid) {
    const { data, error } = await supabase
      .from("minecraft_wizard_notes")
      .select("meetings, last_seen_at, call_name, hits, attacks, food, slew, spared")
      .eq("server_id", serverId)
      .eq("player_uuid", playerUuid)
      .maybeSingle();
    if (error) throw new Error(`read minecraft_wizard_notes: ${error.message}`);
    if (!data) return null;
    const journal = await supabase
      .from("minecraft_wizard_journal")
      .select("entry, created_at")
      .eq("server_id", serverId)
      .eq("player_uuid", playerUuid)
      .order("created_at", { ascending: false })
      .limit(MAX_READ_ENTRIES);
    if (journal.error) throw new Error(`read minecraft_wizard_journal: ${journal.error.message}`);
    return {
      entries: journal.data.map((e) => ({ text: e.entry, at: Date.parse(e.created_at) })).reverse(),
      meetings: data.meetings,
      lastSeenAt: data.last_seen_at ? Date.parse(data.last_seen_at) : null,
      callName: data.call_name,
      hits: data.hits,
      attacks: data.attacks,
      food: data.food,
      slew: data.slew,
      spared: data.spared,
    };
  },

  async write(serverId, player, note) {
    const seenAt = new Date(note.seenAt).toISOString();
    const { error } = await supabase.from("minecraft_wizard_notes").upsert(
      {
        server_id: serverId,
        player_uuid: player.uuid,
        player_name: player.name,
        meetings: note.meetings,
        last_seen_at: seenAt,
        call_name: note.callName,
        hits: note.hits,
        attacks: note.attacks,
        food: note.food,
        slew: note.slew,
        spared: note.spared,
      },
      { onConflict: "server_id,player_uuid" },
    );
    if (error) throw new Error(`write minecraft_wizard_notes: ${error.message}`);
    const entry = note.entry.trim().slice(0, MAX_ENTRY);
    if (!entry) return;
    const added = await supabase.from("minecraft_wizard_journal").insert({ server_id: serverId, player_uuid: player.uuid, entry, created_at: seenAt });
    if (added.error) throw new Error(`write minecraft_wizard_journal: ${added.error.message}`);
  },
};

import { supabase } from "@repo/supabase";
import { RewardError } from "./rewards";

// A server's reward packs, their items, and its rotation (see
// 20261113150000_minecraft_channel_points.sql). Scoped by server id like
// rewards-store.ts.

export interface Pack {
  id: string;
  name: string;
  durationMinutes: number;
  position: number;
  rewardIds: string[];
}

export interface RotationState {
  serverId: string;
  running: boolean;
  /** Unused since the rotation is per streamer (see Assignment); kept null. */
  packId: string | null;
  startedAt: string | null;
}

/** The pack live on one streamer's channel. */
export interface Assignment {
  userId: string;
  packId: string | null;
  /** ISO time the pack went live on this channel. */
  startedAt: string | null;
}

function fail(what: string, error: { message: string }): never {
  throw new Error(`${what}: ${error.message}`);
}

function toState(row: { server_id: string; running: boolean; pack_id: string | null; started_at: string | null }): RotationState {
  return { serverId: row.server_id, running: row.running, packId: row.pack_id, startedAt: row.started_at };
}

export const packsStore = {
  async listPacks(serverId: string): Promise<Pack[]> {
    const { data, error } = await supabase
      .from("minecraft_reward_packs")
      .select("id, name, duration_minutes, position, created_at")
      .eq("server_id", serverId)
      .order("position", { ascending: true })
      .order("created_at", { ascending: true });
    if (error) fail("read minecraft_reward_packs", error);
    const packs = data ?? [];
    if (!packs.length) return [];
    const { data: items, error: itemsError } = await supabase
      .from("minecraft_reward_pack_items")
      .select("pack_id, reward_id")
      .in("pack_id", packs.map((p) => p.id));
    if (itemsError) fail("read minecraft_reward_pack_items", itemsError);
    return packs.map((p) => ({
      id: p.id,
      name: p.name,
      durationMinutes: p.duration_minutes,
      position: p.position,
      rewardIds: (items ?? []).filter((i) => i.pack_id === p.id).map((i) => i.reward_id),
    }));
  },

  /** Creates (id null) or updates a pack and replaces its rewards. Returns its id. */
  async savePack(serverId: string, id: string | null, pack: { name: string; durationMinutes: number; rewardIds: string[] }): Promise<string> {
    let packId = id;
    if (packId) {
      // Only this server's pack: the items below are only touched once that's
      // certain, since they have no owner of their own.
      const { data: updated, error } = await supabase
        .from("minecraft_reward_packs")
        .update({ name: pack.name, duration_minutes: pack.durationMinutes })
        .eq("server_id", serverId)
        .eq("id", packId)
        .select("id")
        .maybeSingle();
      if (error) fail("update minecraft_reward_packs", error);
      if (!updated) throw new RewardError("That pack doesn't exist any more.");
    } else {
      const { data: last } = await supabase
        .from("minecraft_reward_packs")
        .select("position")
        .eq("server_id", serverId)
        .order("position", { ascending: false })
        .limit(1)
        .maybeSingle();
      const { data, error } = await supabase
        .from("minecraft_reward_packs")
        .insert({ server_id: serverId, name: pack.name, duration_minutes: pack.durationMinutes, position: (last?.position ?? -1) + 1 })
        .select("id")
        .single();
      if (error) fail("insert minecraft_reward_packs", error);
      packId = data.id;
    }
    const { error: delError } = await supabase.from("minecraft_reward_pack_items").delete().eq("pack_id", packId);
    if (delError) fail("delete minecraft_reward_pack_items", delError);
    if (pack.rewardIds.length) {
      const { error } = await supabase.from("minecraft_reward_pack_items").insert(pack.rewardIds.map((rewardId) => ({ pack_id: packId!, reward_id: rewardId })));
      if (error) fail("insert minecraft_reward_pack_items", error);
    }
    return packId;
  },

  async deletePack(serverId: string, id: string): Promise<void> {
    const { error } = await supabase.from("minecraft_reward_packs").delete().eq("server_id", serverId).eq("id", id);
    if (error) fail("delete minecraft_reward_packs", error);
  },

  async setPositions(serverId: string, ids: string[]): Promise<void> {
    for (const [position, id] of ids.entries()) {
      const { error } = await supabase.from("minecraft_reward_packs").update({ position }).eq("server_id", serverId).eq("id", id);
      if (error) fail("update minecraft_reward_packs", error);
    }
  },

  async rotation(serverId: string): Promise<RotationState | null> {
    const { data, error } = await supabase.from("minecraft_rotations").select("server_id, running, pack_id, started_at").eq("server_id", serverId).maybeSingle();
    if (error) fail("read minecraft_rotations", error);
    return data ? toState(data) : null;
  },

  async runningRotations(): Promise<RotationState[]> {
    const { data, error } = await supabase.from("minecraft_rotations").select("server_id, running, pack_id, started_at").eq("running", true);
    if (error) fail("read minecraft_rotations", error);
    return (data ?? []).map(toState);
  },

  async setRotation(serverId: string, state: { running: boolean; packId: string | null; startedAt: string | null }): Promise<void> {
    const { error } = await supabase
      .from("minecraft_rotations")
      .upsert({ server_id: serverId, running: state.running, pack_id: state.packId, started_at: state.startedAt }, { onConflict: "server_id" });
    if (error) fail("upsert minecraft_rotations", error);
  },

  async assignments(serverId: string): Promise<Assignment[]> {
    const { data, error } = await supabase.from("minecraft_rotation_assignments").select("user_id, pack_id, started_at").eq("server_id", serverId);
    if (error) fail("read minecraft_rotation_assignments", error);
    return (data ?? []).map((r) => ({ userId: r.user_id, packId: r.pack_id, startedAt: r.started_at }));
  },

  async setAssignments(serverId: string, list: Assignment[]): Promise<void> {
    if (!list.length) return;
    const { error } = await supabase.from("minecraft_rotation_assignments").upsert(
      list.map((a) => ({ server_id: serverId, user_id: a.userId, pack_id: a.packId, started_at: a.startedAt, updated_at: new Date().toISOString() })),
      { onConflict: "server_id,user_id" },
    );
    if (error) fail("upsert minecraft_rotation_assignments", error);
  },
};

export type PacksStore = typeof packsStore;

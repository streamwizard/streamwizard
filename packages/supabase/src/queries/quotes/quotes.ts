import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

const COLUMNS = "id, number, text, game, quoted_on";

/** Something said on stream. `number` is what people type after !quote; `quoted_on` is a day ("2026-12-29"). */
export type Quote = Pick<Database["public"]["Tables"]["quotes"]["Row"], "id" | "number" | "text" | "game" | "quoted_on">;
export type QuoteValues = Pick<Quote, "text" | "game" | "quoted_on">;

/** All of them, newest first. An account has at most 1000, which is what one request returns. */
export async function listQuotes(client: DBClient, userId: string): Promise<Quote[]> {
  const { data, error } = await client.from("quotes").select(COLUMNS).eq("user_id", userId).order("number", { ascending: false });
  if (error) throw error;
  return data;
}

export async function getQuote(client: DBClient, userId: string, number: number): Promise<Quote | null> {
  const { data, error } = await client.from("quotes").select(COLUMNS).eq("user_id", userId).eq("number", number).maybeSingle();
  if (error) throw error;
  return data;
}

/** A random one, with this in its text when `search` isn't empty. Null when there is none. */
export async function getRandomQuote(client: DBClient, userId: string, search = "", random: () => number = Math.random): Promise<Quote | null> {
  const pattern = `%${search.replace(/[%_\\]/g, "\\$&")}%`;
  const { count, error: countError } = await client.from("quotes").select("id", { count: "exact", head: true }).eq("user_id", userId).ilike("text", pattern);
  if (countError) throw countError;
  if (!count) return null;
  const at = Math.floor(random() * count);
  const { data, error } = await client.from("quotes").select(COLUMNS).eq("user_id", userId).ilike("text", pattern).order("number").range(at, at);
  if (error) throw error;
  return data[0] ?? null;
}

/**
 * Adds a quote; the database gives its number. "full" when the account has its
 * maximum. With an `id`, adding it again gives the one that is there: for a
 * caller that may try twice. Only a service may pick the id.
 */
export async function addQuote(client: DBClient, userId: string, values: QuoteValues, id?: string): Promise<Quote | "full"> {
  const { data, error } = await client.from("quotes").insert({ ...values, user_id: userId, ...(id && { id }) }).select(COLUMNS).single();
  if (!error) return data;
  const isFull = error.code === "23514" && error.message.includes("limit");
  if (id && (isFull || error.code === "23505")) {
    const { data: saved, error: readError } = await client.from("quotes").select(COLUMNS).eq("user_id", userId).eq("id", id).maybeSingle();
    if (readError) throw readError;
    if (saved) return saved;
  }
  if (isFull) return "full";
  throw error;
}

/** False when it isn't there. */
export async function updateQuote(client: DBClient, userId: string, id: string, values: QuoteValues): Promise<boolean> {
  const { data, error } = await client.from("quotes").update(values).eq("user_id", userId).eq("id", id).select("id");
  if (error) throw error;
  return data.length > 0;
}

/** Removes one by its id or its number. False when it wasn't there. */
export async function deleteQuote(client: DBClient, userId: string, which: { id: string } | { number: number }): Promise<boolean> {
  const mine = client.from("quotes").delete().eq("user_id", userId);
  const { data, error } = await ("id" in which ? mine.eq("id", which.id) : mine.eq("number", which.number)).select("id");
  if (error) throw error;
  return data.length > 0;
}

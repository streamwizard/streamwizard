import type { supabase } from "@repo/supabase";

/** The service-role client the engine passes to query modules (tests pass a fake). */
export type DBClient = typeof supabase;

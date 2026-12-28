/** The database refused a new row because the account has the most it can have (enforce_owner_row_cap, enforce_*_state_key_cap). */
export function isFull(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === "23514" && message?.includes("limit") === true;
}

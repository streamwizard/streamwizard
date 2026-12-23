/** What an action answers when its main step can work while a side step fails: ban, unban, delete and plan changes. */
export interface ResultWithWarnings {
  error: string | null;
  /** Side steps that failed without stopping the main one. */
  warnings: string[];
}

/** One user hit in the command palette. */
export interface PaletteUser {
  id: string;
  name: string;
  email: string | null;
}

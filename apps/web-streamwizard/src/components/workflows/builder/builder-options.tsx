"use client";

import type { OverlayElement } from "@repo/supabase/queries/overlays/workflow-players";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { createContext, useContext } from "react";
import { type CommandUsage, type DiscordOptions, NO_DISCORD } from "@/lib/workflows/discord-choices";
import type { CommandsPageData, StartingCommand } from "@/server/commands/load";

/** Channel data the settings fields pick from, loaded once by the editor page. */
export type BuilderOptions = {
  /** Every element in the streamer's overlays, for "Which element?" and "Where should it play?". */
  elements: OverlayElement[];
  /** The overlays a new Workflow player can go in. */
  overlays: { id: string; name: string }[];
  /** Null when Twitch wouldn't list them (missing permission or a Twitch error). */
  rewards: { id: string; title: string; ours: boolean }[] | null;
  /** What the plan includes: the step types (null for all of them) and the paid products some steps need. */
  plan: { allowedStepTypes: string[] | null; products: string[] };
  /** The streamer's Discord servers, for the server, channel, forum and role pickers. */
  discord: DiscordOptions;
  /** The slash commands that are on. Null without the Discord bot, and when we couldn't look. */
  commands: CommandUsage | null;
  /** For the commands that start this workflow. */
  startedBy: Pick<CommandsPageData, "bot" | "granted"> & {
    workflowId: string;
    /** It is saved with the trigger for commands. */
    isSaved: boolean;
    commands: StartingCommand[];
  };
  /** For a ready-made workflow: the step types it came with, and how many workflows of their own the streamer has. Null for one of their own. */
  readyMade: { steps: string[]; count: number; max: number } | null;
  /** The streamer's saved values (channel and per viewer), for the value pickers and `state.` / `viewer.` chips. */
  values: KnownValues;
};

const EMPTY: BuilderOptions = {
  elements: [],
  overlays: [],
  rewards: null,
  plan: { allowedStepTypes: null, products: [] },
  discord: NO_DISCORD,
  commands: null,
  startedBy: { workflowId: "", isSaved: false, commands: [], bot: "none", granted: null },
  readyMade: null,
  values: { channel: [], viewer: [] },
};

export const BuilderOptionsContext = createContext<BuilderOptions>(EMPTY);

export function useBuilderOptions(): BuilderOptions {
  return useContext(BuilderOptionsContext);
}

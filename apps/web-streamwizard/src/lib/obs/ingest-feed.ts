import { STREAMWIZARD_SOURCE_KIND } from "@repo/obs-web";
import type { IngestSourceProblem } from "@/types/obs";
import { ingestPullStreamId } from "./obs-irl";

/** The setting in which each kind of OBS source keeps its feed. */
const FEED_SETTING = {
  /** An SRT Media Source: the URL it pulls. */
  ffmpeg_source: "input",
  /** Our OBS plugin: the id of an output key. */
  [STREAMWIZARD_SOURCE_KIND]: "feed_id",
} as const;

/** What an OBS source is set to show. */
export interface IngestFeed {
  inputKind: keyof typeof FEED_SETTING;
  value: string;
}

/** The calls of `useObsWebSocket` that bring a feed back. */
interface FeedObs {
  setInputSettings: (sourceName: string, settings: Record<string, unknown>) => Promise<void>;
  addMediaSourceToScene: (sceneName: string, sourceName: string, url: string) => Promise<void>;
  addStreamwizardSourceToScene: (sceneName: string, sourceName: string, feedId: string) => Promise<void>;
  addExistingSourceToScene: (sceneName: string, sourceName: string) => Promise<void>;
}

/** Whether a source of this kind can show one of the user's feeds. */
export function isFeedSourceKind(inputKind: string | null | undefined): inputKind is IngestFeed["inputKind"] {
  return !!inputKind && Object.hasOwn(FEED_SETTING, inputKind);
}

export function ingestFeedOf(inputKind: IngestFeed["inputKind"], settings: Record<string, unknown>): IngestFeed {
  const value = settings[FEED_SETTING[inputKind]];
  return { inputKind, value: typeof value === "string" ? value : "" };
}

/**
 * Whether `feed` is one of the user's. "unknown" names an output key that isn't
 * among `outputKeys`, "none" names no output key at all.
 */
export function feedStatus(
  { inputKind, value }: IngestFeed,
  obsPullHost: string,
  outputKeys: { id: string; output_key: string }[],
): "mine" | "unknown" | "none" {
  const byId = inputKind === STREAMWIZARD_SOURCE_KIND;
  const named = byId ? value : ingestPullStreamId(value, obsPullHost);
  if (!named) return "none";
  return outputKeys.some((key) => (byId ? key.id : key.output_key) === named) ? "mine" : "unknown";
}

/** Shows `feed` in OBS again: in the source that lost it, or as the source that was taken out of a scene. */
export async function putFeedBack(obs: FeedObs, problem: IngestSourceProblem, feed: IngestFeed): Promise<void> {
  if (problem.kind === "broken") {
    await obs.setInputSettings(problem.sourceName, { [FEED_SETTING[feed.inputKind]]: feed.value });
    return;
  }
  const { sceneName, sourceName } = problem;
  const add = feed.inputKind === STREAMWIZARD_SOURCE_KIND ? obs.addStreamwizardSourceToScene : obs.addMediaSourceToScene;
  try {
    await add(sceneName, sourceName, feed.value);
  } catch {
    // The source still exists in another scene (OBS names are unique), so put
    // that one back in this scene instead.
    await obs.addExistingSourceToScene(sceneName, sourceName);
  }
}

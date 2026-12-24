import { IRL_SCENE_NAME, IRL_SOURCE_NAME, OBS_PLUGIN_SOURCES, obsPullUrl } from "./obs-irl";

/** The three calls of `useObsWebSocket` this needs. */
interface IrlSourceObs {
  hasStreamwizardSource: () => Promise<boolean>;
  addStreamwizardSourceToScene: (sceneName: string, inputName: string, feedId: string) => Promise<void>;
  addMediaSourceToScene: (sceneName: string, inputName: string, url: string) => Promise<void>;
}

interface IrlSource {
  obsPullHost: string;
  outputKey: { id: string; output_key: string };
  /** Asked again once OBS has answered: a newer run may have taken over by then. */
  stillWanted: () => boolean;
  pluginSources?: boolean;
}

/**
 * Puts the feed of `outputKey` into the IRL scene, and says whether it did.
 * OBS with the StreamWizard plugin gets the plugin's source; without it, or
 * when OBS doesn't say, it gets the SRT Media Source.
 */
export async function addIrlSource(
  obs: IrlSourceObs,
  { obsPullHost, outputKey, stillWanted, pluginSources = OBS_PLUGIN_SOURCES }: IrlSource,
): Promise<boolean> {
  const plugin = pluginSources && (await obs.hasStreamwizardSource().catch(() => false));
  if (!stillWanted()) return false;
  if (plugin) await obs.addStreamwizardSourceToScene(IRL_SCENE_NAME, IRL_SOURCE_NAME, outputKey.id);
  else await obs.addMediaSourceToScene(IRL_SCENE_NAME, IRL_SOURCE_NAME, obsPullUrl(obsPullHost, outputKey.output_key));
  return true;
}

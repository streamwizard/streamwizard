import type { HearingDialect } from "../wizard/hearing";

// AI Coen's ears: the Wizard's hearing (wizard/hearing.ts) with Coen's message names and Dutch. Players' microphones
// near a talking Coen arrive as coen.hear; the text goes back as coen.heard and the mod treats it as a line said to him.

/** Things speech-to-text "hears" in silence and noise; a line that is only this is dropped. */
const HALLUCINATIONS = new Set(["bedankt voor het kijken", "ondertiteld door", "ondertitels ingediend door de amara org gemeenschap", "tv gelderland 2021", "eh", "uh", "uhm", "hm", "hmm", "mm", "ah", "oh"]);
/** Sound tags some models write ("(lacht)", "[muziek]"). */
const SOUND_TAGS = /[([][^)\]]{0,40}[)\]]/g;
/** One word is a cough or a filler, unless it is one of these. */
const ONE_WORD = /^(coen|hallo|hoi|hey|hé|ja|nee|doei|dag|houdoe|stop|wat|waarom|waar|hoe|wie|sorry|nep|nepperd|help|fiets|goedendag|goenavund|herres|oke|oké|ok)$/;
const MAX_TEXT = 256;

/** A Dutch transcript as a line for him: cleaned and capped. Null when nothing worth hearing is left. */
export function cleanHeardDutch(raw: string): string | null {
  const text = raw.replace(SOUND_TAGS, " ").replace(/\s+/g, " ").trim();
  const bare = text.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, "").replace(/\s+/g, " ").trim();
  if (!bare || HALLUCINATIONS.has(bare)) return null;
  if (bare.split(" ").length < 2 && !ONE_WORD.test(bare)) return null;
  return text.slice(0, MAX_TEXT);
}

export const coenDialect: HearingDialect = {
  hear: "coen.hear",
  done: "coen.done",
  id: "session",
  keyterm: "Coen",
  clean: cleanHeardDutch,
  heard: (u) => ({ type: "coen.heard", session: u.requestId, player_uuid: u.uuid, utterance: u.utterance, text: u.text }),
};

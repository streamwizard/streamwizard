import type { ReactNode } from "react";
import {
  CHALLENGE_BLOCKS,
  challengeSourceUrl,
  cleanChallengeCommandsAttrs,
  cleanChallengeQuickStartAttrs,
  cleanChallengeSettingsAttrs,
  type ChallengeBlockType,
} from "@repo/cms";
import type { ChallengeSummary } from "@/lib/cms/challenge";
import { groupSettings } from "@/lib/minecraft/commands";
import { ChallengeCommands } from "./challenge-commands";
import { ChallengeQuickStart } from "./challenge-quick-start";
import { ChallengeSettings } from "./challenge-settings";

// The Minecraft challenge blocks of a CMS body, drawn where the author put
// them. The block's attrs carry the steps, commands or settings; the page's
// own challenge data (loader, version, release) fills {version} and links the
// README. The download block draws nothing here: it is the download box
// next to the title. No headings of their own: the author writes those.

const TYPES = new Set<string>(Object.values(CHALLENGE_BLOCKS));

export function isChallengeBlock(type: string): type is ChallengeBlockType {
  return TYPES.has(type);
}

/** What a challenge block draws, or null when there is nothing to show (no rows, or the download block). */
export function renderChallengeBlock(
  type: ChallengeBlockType,
  attrs: Record<string, unknown>,
  challenge: ChallengeSummary,
): ReactNode {
  switch (type) {
    case CHALLENGE_BLOCKS.quickStart:
      return (
        <ChallengeQuickStart
          steps={cleanChallengeQuickStartAttrs(attrs).steps}
          loader={challenge.loader}
          minecraftVersion={challenge.minecraftVersion}
        />
      );
    case CHALLENGE_BLOCKS.commands: {
      const { commands } = cleanChallengeCommandsAttrs(attrs);
      return commands.length > 0 ? <ChallengeCommands commands={commands} loader={challenge.loader} /> : null;
    }
    case CHALLENGE_BLOCKS.settings: {
      const groups = groupSettings(cleanChallengeSettingsAttrs(attrs).settings);
      if (groups.length === 0) return null;
      const sourceUrl = challenge.releaseSlug ? challengeSourceUrl(challenge.loader, challenge.releaseSlug) : null;
      return <ChallengeSettings groups={groups} sourceUrl={sourceUrl} />;
    }
    default:
      return null;
  }
}

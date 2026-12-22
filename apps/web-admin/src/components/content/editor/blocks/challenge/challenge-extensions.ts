"use client";

import { ReactNodeViewRenderer } from "@tiptap/react";
import {
  ChallengeCommandsNode,
  ChallengeDownloadNode,
  ChallengeQuickStartNode,
  ChallengeSettingsNode,
} from "@/lib/cms/editor/challenge-nodes";
import { DownloadBlockView } from "./download-block";
import { QuickStartBlockView } from "./quick-start-block";
import { CommandsBlockView, SettingsBlockView } from "./reference-block";

// The challenge blocks with their editor views. Only a challenge's body
// editor has them (cmsExtensions), so they can't be typed or pasted anywhere else.

export const challengeExtensions = [
  ChallengeDownloadNode.extend({ addNodeView: () => ReactNodeViewRenderer(DownloadBlockView) }),
  ChallengeQuickStartNode.extend({ addNodeView: () => ReactNodeViewRenderer(QuickStartBlockView) }),
  ChallengeCommandsNode.extend({ addNodeView: () => ReactNodeViewRenderer(CommandsBlockView) }),
  ChallengeSettingsNode.extend({ addNodeView: () => ReactNodeViewRenderer(SettingsBlockView) }),
];

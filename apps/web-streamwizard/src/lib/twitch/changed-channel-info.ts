interface ChannelInfoDraft {
  title: string;
  gameId?: string;
}

/**
 * The fields that differ from what the form opened with. Only these are sent
 * to Twitch: a moderator or the Twitch app may have changed the others since.
 */
export function changedChannelInfo(opened: ChannelInfoDraft, edited: ChannelInfoDraft): Partial<ChannelInfoDraft> {
  const title = edited.title.trim();
  return {
    ...(title !== opened.title.trim() && { title }),
    ...(edited.gameId !== opened.gameId && { gameId: edited.gameId }),
  };
}

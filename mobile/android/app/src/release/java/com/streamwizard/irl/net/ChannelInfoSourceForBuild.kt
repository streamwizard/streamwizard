package com.streamwizard.irl.net

/** Release builds: no Twitch source yet (SWIRL-120), so the live view shows no viewers. Debug: `src/debug`. */
internal fun channelInfoSourceForBuild(): ChannelInfoSource = ChannelInfoSource.NONE

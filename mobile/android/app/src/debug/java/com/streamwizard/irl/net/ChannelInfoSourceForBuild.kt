package com.streamwizard.irl.net

/** Debug builds: the fake below until the Twitch source exists (SWIRL-120). Release: `src/release`. */
internal fun channelInfoSourceForBuild(): ChannelInfoSource = FakeChannelInfoSource()

/** SWIRL-120: fake viewers and title. The count grows by one per ask, so a device test sees each refresh. */
internal class FakeChannelInfoSource : ChannelInfoSource {
    private var asks = 0L

    override suspend fun current() = FAKE_CHANNEL.copy(viewers = FAKE_CHANNEL.viewers + asks++)
}

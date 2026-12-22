package com.streamwizard.irl.net

import kotlinx.coroutines.flow.MutableStateFlow

/** [AvailableNetworks] for tests: [kinds] is set by hand; [watching] follows start/stop. */
class FakeAvailableNetworks : AvailableNetworks {
    override val kinds = MutableStateFlow<Set<LinkKind>?>(null)
    override val cellularStandby = MutableStateFlow(false)
    var watching = false
        private set

    override fun start() {
        watching = true
    }

    override fun stop() {
        watching = false
    }
}

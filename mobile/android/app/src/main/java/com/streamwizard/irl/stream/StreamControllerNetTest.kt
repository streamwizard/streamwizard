package com.streamwizard.irl.stream

import com.streamwizard.irl.net.NetTest
import com.streamwizard.irl.net.ProtocolUplink

// The debug bad-connection test of [StreamController] (SWIRL-493): the live view's choice goes to
// the running sender at once. A stream always starts at Normal and is back at Normal when it stops;
// a recovery session inside the same stream gets the choice again (else "No signal", which makes
// the recovery start a new session, would end itself). Main thread.

/** The live view's choice for the running stream. */
fun StreamController.setNetTest(test: NetTest) {
    netTest.value = test
    stream?.uplink?.setNetTest(test)
}

/** A new stream starts, or the stream stops: Normal (a stopping sender is turned back by its session end). */
internal fun StreamController.resetNetTest() {
    netTest.value = NetTest.NORMAL
}

/** A recovery session's uplink has just started: the choice again. */
internal fun StreamController.netTestUplinkStarted(uplink: ProtocolUplink) {
    netTest.value.takeIf { it != NetTest.NORMAL }?.let(uplink::setNetTest)
}

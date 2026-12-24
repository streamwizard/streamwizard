package com.streamwizard.irl.stream

import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.net.ProtocolUplink

/**
 * One streaming attempt on one session: everything [teardown] must undo. The session's key id
 * ([LiveSession.keyId]) and [endpointOverride] carry over to the next session on a switch.
 * [answer] is when the session's create answer came, for its renewal (SWIRL-140).
 */
internal class Stream(
    val session: LiveSession,
    val uplink: ProtocolUplink,
    val sink: ProtocolSink,
    val endpointOverride: IngestEndpoint?,
    val answer: SessionAnswer,
    /** Debug: the ingest of the cellular link (SWIRL-35); carries over like [endpointOverride]. */
    val cellularOverride: IngestEndpoint? = null,
)

/** A create answer at [atMs] (monotonic, [StreamController.clockUs]) whose session expires [expiresInS] after it. */
internal class SessionAnswer(val atMs: Long, val expiresInS: Long)

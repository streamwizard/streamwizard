package com.streamwizard.irl.stream

import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.ProtocolSink
import com.streamwizard.irl.net.ProtocolUplink
import java.time.Duration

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

/** A create answer at [atMs] ([StreamContext.nowMs]) whose session expires [expiresInS] after it. */
internal class SessionAnswer(val atMs: Long, val expiresInS: Long) {
    companion object {
        /**
         * [session]'s create answer came now: its `expires_in`, or (from a rest-api older than
         * SWIRL-140) `expires_at` against the wall clock, at least 0.
         */
        fun now(session: LiveSession, context: StreamContext) = SessionAnswer(
            context.nowMs,
            session.expiresInSeconds ?: maxOf(0L, Duration.between(context.wallClock(), session.expiresAt).seconds),
        )
    }
}

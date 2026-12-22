package com.streamwizard.irl.net.relay

import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.NetworkEvents
import com.streamwizard.irl.net.NetworkSource

/**
 * [base] plus the relay link (SWIRL-72): [LinkTransport.RELAY]'s "network" is the [relay] client
 * (connected relay phone with cellular up), and its link sends to the relay phone, unbound.
 */
class RelayNetworkSource(private val base: NetworkSource, private val relay: RelayClient) : NetworkSource by base {
    override fun request(transport: LinkTransport, events: NetworkEvents): Any? =
        if (transport == LinkTransport.RELAY) relay.watch(events) else base.request(transport, events)

    /** The relay request ends with the stream: the relay stops forwarding to its ingest. */
    override fun release(token: Any) {
        if (relay.unwatch(token)) relay.route(null) else base.release(token)
    }

    override fun via(transport: LinkTransport, ingest: IngestEndpoint): IngestEndpoint? =
        if (transport == LinkTransport.RELAY) relay.route(ingest) else base.via(transport, ingest)
}

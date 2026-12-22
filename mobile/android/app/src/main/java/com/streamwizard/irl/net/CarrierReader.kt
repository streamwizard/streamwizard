package com.streamwizard.irl.net

import android.content.Context
import android.os.Build
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager

/** This phone's mobile carrier and signal level for the hotspot helper (SWIRL-43); null when it has none. */
fun interface CarrierReader {
    fun read(): PeerRadio?
}

/**
 * [CarrierReader] over TelephonyManager for the default data SIM: `networkOperatorName` and
 * `signalStrength.level` (0..4). Needs no dangerous permission. Before Android 9 the level is
 * not readable without a listener, so it reads 0 there.
 */
class AndroidCarrierReader(context: Context) : CarrierReader {
    private val telephony = context.applicationContext.getSystemService(TelephonyManager::class.java)

    override fun read(): PeerRadio? = runCatching {
        val base = telephony ?: return null
        val sub = SubscriptionManager.getDefaultDataSubscriptionId()
        val tm = if (sub != SubscriptionManager.INVALID_SUBSCRIPTION_ID) base.createForSubscriptionId(sub) else base
        // Without a ready SIM Android may still name the network it camps on for emergency calls.
        if (tm.simState != TelephonyManager.SIM_STATE_READY) return null
        val name = HotspotPeer.sanitizeCarrier(tm.networkOperatorName.orEmpty())
        if (name.isEmpty()) return null
        val bars = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) tm.signalStrength?.level ?: 0 else 0
        PeerRadio(name, bars.coerceIn(0, HotspotPeer.MAX_BARS))
    }.getOrNull()
}

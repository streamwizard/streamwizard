package com.streamwizard.irl.net

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.CellIdentityNr
import android.telephony.CellInfoGsm
import android.telephony.CellInfoLte
import android.telephony.CellInfoNr
import android.telephony.CellInfoWcdma
import android.telephony.CellSignalStrengthLte
import android.telephony.CellSignalStrengthNr
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat

/** The default data SIM's signal and serving cell (SWIRL-497); null without a ready SIM. */
fun interface CellSignalReader {
    fun read(withCellId: Boolean): CellSnapshot?
}

/**
 * [CellSignalReader] over TelephonyManager, like [AndroidCarrierReader]: level from
 * `signalStrength` (Android 9+), RSRP and SINR from `getCellSignalStrengths()` (Android 10+, NR
 * before LTE), the serving cell from `allCellInfo` (cached, no modem request) and only with fine
 * location granted.
 */
class AndroidCellSignalReader(context: Context) : CellSignalReader {
    private val appContext = context.applicationContext
    private val telephony = appContext.getSystemService(TelephonyManager::class.java)

    override fun read(withCellId: Boolean): CellSnapshot? = runCatching {
        val base = telephony ?: return null
        val sub = SubscriptionManager.getDefaultDataSubscriptionId()
        val tm = if (sub != SubscriptionManager.INVALID_SUBSCRIPTION_ID) base.createForSubscriptionId(sub) else base
        if (tm.simState != TelephonyManager.SIM_STATE_READY) return null
        val ss = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) tm.signalStrength else null
        var rsrp: Int? = null
        var sinr: Int? = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val parts = ss?.cellSignalStrengths.orEmpty()
            parts.filterIsInstance<CellSignalStrengthNr>().firstOrNull()?.let {
                rsrp = valid(it.ssRsrp)
                sinr = valid(it.ssSinr)
            }
            if (rsrp == null) parts.filterIsInstance<CellSignalStrengthLte>().firstOrNull()?.let {
                rsrp = valid(it.rsrp)
                sinr = valid(it.rssnr)
            }
        }
        val cell = if (withCellId && locationGranted()) servingCell(tm) else null
        CellSnapshot(ss?.level, rsrp, sinr, cell)
    }.getOrNull()

    private fun locationGranted() =
        ContextCompat.checkSelfPermission(appContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission") // checked in locationGranted(); a revoke in between throws, caught in read()
    private fun servingCell(tm: TelephonyManager): String? {
        val info = tm.allCellInfo?.firstOrNull { it.isRegistered } ?: return null
        val nr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && info is CellInfoNr) {
            (info.cellIdentity as? CellIdentityNr)?.nci?.takeIf { it != Long.MAX_VALUE }?.let { "NR $it" }
        } else {
            null
        }
        return nr ?: when (info) {
            is CellInfoLte -> valid(info.cellIdentity.ci)?.let { "LTE $it" }
            is CellInfoWcdma -> valid(info.cellIdentity.cid)?.let { "WCDMA $it" }
            is CellInfoGsm -> valid(info.cellIdentity.cid)?.let { "GSM $it" }
            else -> null
        }
    }

    // Int.MAX_VALUE is CellInfo.UNAVAILABLE (a constant only from API 29).
    private fun valid(v: Int): Int? = v.takeIf { it != Int.MAX_VALUE && it != Int.MIN_VALUE }
}

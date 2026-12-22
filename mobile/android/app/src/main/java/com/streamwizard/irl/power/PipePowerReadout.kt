package com.streamwizard.irl.power

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.system.Os
import android.system.OsConstants
import android.util.Log
import androidx.core.content.ContextCompat
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.net.SenderLinkStats
import java.io.File
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/**
 * The SWIRL-476 power read-out, debug builds only: while a stream runs, a low-priority thread
 * (`swirl-pipepower`) logs under tag [TAG] every [INTERVAL_MS] one group of single-line
 * `key=value` records: `cfg` (at start and after each encoder start), `cpu` (per thread name),
 * `cnt` ([PipePowerCounters] rates), `sys` (thermal, battery) and `snd` (sender, once wired).
 * Never an address, key, token or session id. Its own cost: one pass over `/proc/self/task` and
 * a few system calls per interval.
 */
object PipePowerReadout {
    const val TAG = "PipePower"
    private const val INTERVAL_MS = 10_000L

    private var thread: Thread? = null

    /** The last encoder's `cfg` part; kept across streams (the encoder starts before live). */
    @Volatile private var encoderCfg: String = "codec=none"

    @Volatile private var cfgPending = false
    private val wake = Semaphore(0)

    /** Switch 7's state, set by [SustainedPerformanceWhileLive]: off, on or unsupported. A change prints a new `cfg`. */
    @Volatile var sustained: String = "off"
        set(value) {
            field = value
            requestCfg()
        }

    /** The Wi-Fi lock the streaming service holds ([wifiLockName]). A change prints a new `cfg`. */
    @Volatile var wifiLock: String = "none"
        set(value) {
            field = value
            requestCfg()
        }

    /** The last `cpu` and `sys` records, for the Developer section's panel. */
    @Volatile internal var lastCpu: CpuInterval? = null
        private set

    @Volatile var lastSys: String = ""
        private set

    /** Starts the read-out for a stream (no-op in release builds or when running); [links]: the sender's links (only kinds are logged). */
    @Synchronized
    fun start(context: Context, links: () -> List<SenderLinkStats>) {
        if (!BuildConfig.DEBUG || thread != null) return
        val app = context.applicationContext
        cfgPending = true
        thread = Thread({ loop(app, links) }, "swirl-pipepower").apply {
            isDaemon = true
            start()
        }
    }

    @Synchronized
    fun stop() {
        thread?.interrupt()
        thread = null
    }

    /** An encoder started; [line] builds its `cfg` part (debug builds only). Logged at the next wake. */
    fun encoderConfigured(line: () -> String) {
        if (!BuildConfig.DEBUG) return
        encoderCfg = line()
        requestCfg()
    }

    /** A `cfg` line at the read-out's next wake (at once while it runs). */
    private fun requestCfg() {
        cfgPending = true
        wake.release()
    }

    private fun loop(app: Context, links: () -> List<SenderLinkStats>) {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
        val switches = PipePowerSwitches.read(app)
        val cpu = ThreadCpuSampler(File("/proc/self"), Os.sysconf(OsConstants._SC_CLK_TCK))
        val keys = PipeCount.entries.map { it.key }
        val prev = LongArray(keys.size)
        val now = LongArray(keys.size)
        val latency = IntArray(1024)
        // A new sender (another provider) starts over: its first sample is the baseline.
        var senderProvider = PipePowerCounters.senderSnapshot
        var prevSender: Map<String, Long>? = senderProvider?.invoke()
        PipePowerCounters.snapshot(prev)
        PipePowerCounters.drainLatency(latency)
        cpu.sample()
        var lastMs = SystemClock.elapsedRealtime()
        try {
            while (!Thread.currentThread().isInterrupted) {
                if (cfgPending) {
                    cfgPending = false
                    Log.i(TAG, "cfg ${encoderCfg} wifi_lock=$wifiLock sustained=$sustained nets=${netKinds(links)} ${switches.line()}")
                }
                val waitMs = lastMs + INTERVAL_MS - SystemClock.elapsedRealtime()
                if (waitMs > 0 && wake.tryAcquire(waitMs, TimeUnit.MILLISECONDS)) continue
                val t = SystemClock.elapsedRealtime()
                val dtMs = t - lastMs
                lastMs = t
                cpu.sample()?.let {
                    lastCpu = it
                    Log.i(TAG, "cpu dt_ms=$dtMs ${it.line()}")
                }
                PipePowerCounters.snapshot(now)
                val n = PipePowerCounters.drainLatency(latency)
                Log.i(TAG, "cnt dt_ms=$dtMs ${ratesLine(keys, prev, now, dtMs)} ${latencyText(latency, n)}")
                now.copyInto(prev)
                lastSys = sysLine(app)
                Log.i(TAG, "sys $lastSys")
                val provider = PipePowerCounters.senderSnapshot
                val s = provider?.invoke()
                val p = prevSender
                if (provider === senderProvider && s != null && p != null) Log.i(TAG, "snd dt_ms=$dtMs ${senderLine(p, s, dtMs)}")
                senderProvider = provider
                prevSender = s
            }
        } catch (_: InterruptedException) {
            // stop()
        }
    }

    private fun latencyText(sorted: IntArray, n: Int): String {
        val clock = PipePowerCounters.latencyClock?.name?.lowercase() ?: "unavailable"
        if (n == 0) return "lat_clock=$clock lat_n=0"
        fun ms(p: Int) = "%.1f".format(java.util.Locale.ROOT, (percentile(sorted, n, p) ?: 0) / 1000.0)
        return "lat_clock=$clock lat_n=$n lat_p50_ms=${ms(50)} lat_p95_ms=${ms(95)}"
    }

    /** Kinds of the sender's links, `*` after the one carrying the video, `!` after a dead one. */
    private fun netKinds(links: () -> List<SenderLinkStats>): String =
        runCatching { links() }.getOrDefault(emptyList()).joinToString(",") {
            it.kind.label + (if (it.primary) "*" else "") + (if (!it.alive) "!" else "")
        }.ifEmpty { "none" }

    private fun sysLine(app: Context): String {
        val pm = app.getSystemService(PowerManager::class.java)
        val thermal = if (Build.VERSION.SDK_INT >= 29 && pm != null) runCatching { pm.currentThermalStatus }.getOrNull() else null
        // Once per interval: the platform returns NaN when it is called more often than about once a second.
        val headroom = if (Build.VERSION.SDK_INT >= 30 && pm != null) runCatching { pm.getThermalHeadroom(10) }.getOrNull() else null
        val current = runCatching {
            app.getSystemService(BatteryManager::class.java)?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW)
        }.getOrNull()
        val battery = runCatching {
            ContextCompat.registerReceiver(app, null, IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
        }.getOrNull()
        val voltMv = battery?.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1) ?: -1
        val tempDeci = battery?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE) ?: Int.MIN_VALUE
        val plugged = battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1) ?: -1
        return "thermal=${thermal ?: -1} headroom10s=${headroom?.let { "%.3f".format(java.util.Locale.ROOT, it) } ?: "na"} " +
            "batt_ua=${current ?: "na"} batt_mv=$voltMv " +
            "batt_c=${if (tempDeci == Int.MIN_VALUE) "na" else (tempDeci / 10.0).toString()} plugged=$plugged"
    }
}

/** The `snd` record: each sender counter in [now] as a rate per second since [prev], keys sorted; a key new since [prev] is left out (no spike). */
internal fun senderLine(prev: Map<String, Long>, now: Map<String, Long>, dtMs: Long): String =
    now.keys.filter { it in prev }.sorted().joinToString(" ") { k ->
        // standby_dormant is a 0/1 gauge, not a counter: print its value now (SWIRL-477).
        if (k == "standby_dormant") "$k=${now.getValue(k)}" else "${keySafe(k)}=${rateText(now.getValue(k) - prev.getValue(k), dtMs)}"
    }

package com.streamwizard.irl.net

/**
 * The live view's debug bad-connection test (SWIRL-493): the phone's packets limited on their way
 * out, below the sender's pacing and bitrate control (`Sender::set_net_test`). [wire] is the
 * `nativeSetNetTest` value: 0 normal, -1 no signal (both ways), else kbit/s for all links together.
 */
enum class NetTest(val wire: Int, val label: String) {
    NORMAL(0, "Normal"),
    KBPS_2000(2000, "2000 kbit/s"),
    KBPS_1000(1000, "1000 kbit/s"),
    KBPS_700(700, "700 kbit/s"),
    KBPS_500(500, "500 kbit/s"),
    KBPS_300(300, "300 kbit/s"),
    NO_SIGNAL(-1, "No signal"),
    ;

    /** What the live view shows while the test is on ("Test: 300 kbit/s"); null at [NORMAL]. */
    val banner: String? get() = if (this == NORMAL) null else "Test: ${label.replaceFirstChar { it.lowercase() }}"
}

/* SPDX-License-Identifier: GPL-2.0-or-later */
/* Unit test for the stats arithmetic (src/swirl-stats.h, SWIRL-236): the
 * numbers must be the old streamwizard-obs-stats-plugin's, bit for bit
 * (SWIRL-238 compares the two plugins' values), so each helper is checked
 * against the plain formula and its edge cases. No OBS needed: run by
 * ctest, or by hand:
 *
 *   cc -std=c11 -Wall -Wextra -I plugins/obs/src \
 *     plugins/obs/tests/swirl_stats_test.c -o /tmp/swirl-stats-test
 *   /tmp/swirl-stats-test
 */

#include "swirl-stats.h"

#include <stdio.h>
#include <string.h>

static int failures;

#define CHECK(cond)                                                                      \
	do {                                                                             \
		if (!(cond)) {                                                           \
			fprintf(stderr, "%s:%d: FAIL: %s\n", __FILE__, __LINE__, #cond); \
			failures++;                                                      \
		}                                                                        \
	} while (0)

#define S (1000000000ULL)

static void test_ms_and_fps(void)
{
	CHECK(swirl_stats_ns_to_ms(0) == 0.0);
	CHECK(swirl_stats_ns_to_ms(1500000) == 1.5);
	CHECK(swirl_stats_ns_to_ms(16666667) == (double)16666667ULL / 1000000.0);

	/* targetFps: 0 without a frame interval. */
	CHECK(swirl_stats_fps(0) == 0.0);
	CHECK(swirl_stats_fps(16666667) == 1000000000.0 / (double)16666667ULL);
	CHECK(swirl_stats_fps(33333333) == 1000000000.0 / 33333333.0);
}

static void test_ratio_percent(void)
{
	/* dropPercent, encodeLagPercent, renderLagPercent: 0 for no frames. */
	CHECK(swirl_stats_ratio_percent(0, 0) == 0.0);
	CHECK(swirl_stats_ratio_percent(5, 0) == 0.0);
	CHECK(swirl_stats_ratio_percent(5, -3) == 0.0);
	CHECK(swirl_stats_ratio_percent(0, 100) == 0.0);
	CHECK(swirl_stats_ratio_percent(1, 4) == 25.0);
	int dropped = 7, total = 3001;
	CHECK(swirl_stats_ratio_percent(dropped, total) == (double)dropped / total * 100.0);
	unsigned skipped = 12, frames = 98765;
	CHECK(swirl_stats_ratio_percent(skipped, frames) == (double)skipped / frames * 100.0);
}

static void test_frame_percent(void)
{
	const double frame_ns = (double)16666667ULL;
	CHECK(swirl_stats_frame_percent(0, frame_ns) == 0.0);
	uint64_t render_sum = 1234567, tick_avg = 89012, gpu_sum = 345678;
	CHECK(swirl_stats_frame_percent(render_sum + tick_avg, frame_ns) ==
	      (double)(render_sum + tick_avg) / frame_ns * 100.0);
	CHECK(swirl_stats_frame_percent(gpu_sum, frame_ns) == (double)gpu_sum / frame_ns * 100.0);
	/* More than a whole frame is more than 100 %. */
	CHECK(swirl_stats_frame_percent(2 * 16666667ULL, frame_ns) == 200.0);
}

static void test_kbps(void)
{
	/* No previous sample: 0, whatever the counter says. */
	CHECK(swirl_stats_kbps(0, 0, 123456, 5 * S) == 0.0);
	/* 125000 bytes in 1 s = 1000 kbit/s. */
	CHECK(swirl_stats_kbps(1000, 10 * S, 126000, 11 * S) == 1000.0);
	/* 2 s: half the rate. */
	CHECK(swirl_stats_kbps(0, 10 * S, 250000, 12 * S) == 1000.0);
	/* Same formula as the old plugin, also for odd numbers. */
	uint64_t b0 = 987654321, t0 = 123456789012ULL, b1 = 987999999, t1 = 123456789012ULL + 1003456789ULL;
	CHECK(swirl_stats_kbps(b0, t0, b1, t1) ==
	      (double)(b1 - b0) * 8.0 / ((double)(t1 - t0) / 1000000000.0) / 1000.0);
	/* Clock did not move, or went back: 0. */
	CHECK(swirl_stats_kbps(1000, 10 * S, 2000, 10 * S) == 0.0);
	CHECK(swirl_stats_kbps(1000, 10 * S, 2000, 9 * S) == 0.0);
	/* Counter went back (a new output): 0. */
	CHECK(swirl_stats_kbps(5000, 10 * S, 4000, 11 * S) == 0.0);
	/* No bytes: 0 kbit/s. */
	CHECK(swirl_stats_kbps(5000, 10 * S, 5000, 11 * S) == 0.0);
}

static void test_filter_cost(void)
{
	CHECK(swirl_stats_less_target(10, 3) == 7);
	CHECK(swirl_stats_less_target(10, 10) == 0);
	CHECK(swirl_stats_less_target(3, 10) == 3); /* smaller: stays */
	CHECK(swirl_stats_less_target(0, 0) == 0);
	CHECK(swirl_stats_less_target(UINT64_MAX, 1) == UINT64_MAX - 1);

	/* Each field on its own: some larger, one equal, some smaller. */
	uint64_t own[SWIRL_STATS_RENDER_TIMES] = {
		[SWIRL_STATS_RENDER_AVG] = 5000,     [SWIRL_STATS_RENDER_MAX] = 9000,
		[SWIRL_STATS_RENDER_GPU_AVG] = 100,  [SWIRL_STATS_RENDER_GPU_MAX] = 700,
		[SWIRL_STATS_RENDER_SUM] = 6000,     [SWIRL_STATS_RENDER_GPU_SUM] = 0,
	};
	const uint64_t target[SWIRL_STATS_RENDER_TIMES] = {
		[SWIRL_STATS_RENDER_AVG] = 2000,     [SWIRL_STATS_RENDER_MAX] = 9500,
		[SWIRL_STATS_RENDER_GPU_AVG] = 100,  [SWIRL_STATS_RENDER_GPU_MAX] = 200,
		[SWIRL_STATS_RENDER_SUM] = 6001,     [SWIRL_STATS_RENDER_GPU_SUM] = 50,
	};
	swirl_stats_own_render_cost(own, target);
	CHECK(own[SWIRL_STATS_RENDER_AVG] == 3000);
	CHECK(own[SWIRL_STATS_RENDER_MAX] == 9000);
	CHECK(own[SWIRL_STATS_RENDER_GPU_AVG] == 0);
	CHECK(own[SWIRL_STATS_RENDER_GPU_MAX] == 500);
	CHECK(own[SWIRL_STATS_RENDER_SUM] == 6000);
	CHECK(own[SWIRL_STATS_RENDER_GPU_SUM] == 0);

	/* A target that cost nothing leaves the filter as measured. */
	uint64_t again[SWIRL_STATS_RENDER_TIMES] = {1, 2, 3, 4, 5, 6};
	const uint64_t zero[SWIRL_STATS_RENDER_TIMES] = {0};
	swirl_stats_own_render_cost(again, zero);
	for (int i = 0; i < SWIRL_STATS_RENDER_TIMES; i++)
		CHECK(again[i] == (uint64_t)(i + 1));
}

static void test_names(void)
{
	/* The consumers match on these. */
	CHECK(strcmp(SWIRL_STATS_VENDOR, "streamwizard-stats") == 0);
	CHECK(SWIRL_STATS_INTERVAL_MS == 1000);
	/* The old plugin's module and file (SWIRL-237). */
	CHECK(strcmp(SWIRL_STATS_OLD_MODULE, "streamwizard-obs-stats") == 0);
	CHECK(strcmp(SWIRL_STATS_OLD_CONFIG_FILE, "config.json") == 0);
	CHECK(strcmp(SWIRL_STATS_CONFIG_FILE, "stats.json") == 0);
}

static void test_sibling_config_path(void)
{
	char out[256];
	/* Linux, Windows (libobs uses '/'), a portable OBS (relative). */
	CHECK(swirl_stats_sibling_config_path("/home/u/.config/obs-studio/plugin_config/streamwizard-live/",
					      SWIRL_STATS_OLD_MODULE, SWIRL_STATS_OLD_CONFIG_FILE, out, sizeof(out)));
	CHECK(strcmp(out, "/home/u/.config/obs-studio/plugin_config/streamwizard-obs-stats/config.json") == 0);
	CHECK(swirl_stats_sibling_config_path("C:/Users/u/AppData/Roaming/obs-studio/plugin_config/streamwizard-live/",
					      "streamwizard-obs-stats", "config.json", out, sizeof(out)));
	CHECK(strcmp(out, "C:/Users/u/AppData/Roaming/obs-studio/plugin_config/streamwizard-obs-stats/config.json") ==
	      0);
	CHECK(swirl_stats_sibling_config_path("../../config/obs-studio/plugin_config/streamwizard-live/", "m", "f.json",
					      out, sizeof(out)));
	CHECK(strcmp(out, "../../config/obs-studio/plugin_config/m/f.json") == 0);
	/* No trailing separator, several, backslashes. */
	CHECK(swirl_stats_sibling_config_path("/a/plugin_config/live", "m", "f", out, sizeof(out)));
	CHECK(strcmp(out, "/a/plugin_config/m/f") == 0);
	CHECK(swirl_stats_sibling_config_path("/a/plugin_config/live//", "m", "f", out, sizeof(out)));
	CHECK(strcmp(out, "/a/plugin_config/m/f") == 0);
	CHECK(swirl_stats_sibling_config_path("C:\\obs\\plugin_config\\live\\", "m", "f", out, sizeof(out)));
	CHECK(strcmp(out, "C:\\obs\\plugin_config\\m/f") == 0);
	CHECK(swirl_stats_sibling_config_path("plugin_config/live/", "m", "f", out, sizeof(out)));
	CHECK(strcmp(out, "plugin_config/m/f") == 0);
	/* No parent dir. */
	CHECK(!swirl_stats_sibling_config_path("live/", "m", "f", out, sizeof(out)));
	CHECK(!swirl_stats_sibling_config_path("live", "m", "f", out, sizeof(out)));
	CHECK(!swirl_stats_sibling_config_path("", "m", "f", out, sizeof(out)));
	CHECK(!swirl_stats_sibling_config_path("///", "m", "f", out, sizeof(out)));
	/* Too small: exactly the length plus the NUL fits, one less does not. */
	CHECK(swirl_stats_sibling_config_path("/p/live/", "m", "f", out, sizeof("/p/m/f")));
	CHECK(strcmp(out, "/p/m/f") == 0);
	CHECK(!swirl_stats_sibling_config_path("/p/live/", "m", "f", out, sizeof("/p/m/f") - 1));
}

int main(void)
{
	test_ms_and_fps();
	test_ratio_percent();
	test_frame_percent();
	test_kbps();
	test_filter_cost();
	test_names();
	test_sibling_config_path();
	if (failures) {
		fprintf(stderr, "%d checks failed\n", failures);
		return 1;
	}
	printf("swirl-stats-test: all checks passed\n");
	return 0;
}

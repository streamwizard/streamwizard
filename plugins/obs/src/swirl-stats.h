/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * OBS stats over obs-websocket (SWIRL-236, ported from the old
 * streamwizard-obs-stats-plugin, architecture §11.4): once per
 * SWIRL_STATS_INTERVAL_MS the vendor "streamwizard-stats" emits the
 * events "SourceStats" (per scene/source/filter load from libobs's source
 * profiler) and then "OutputStats" (streaming, recording, render, system
 * and session state). Field names, JSON types and presence rules are the
 * old plugin's.
 *
 * Settings (SWIRL-237, the old plugin's): "enabled" (default true) and
 * "gpuProfiling" (default false), read once at start from
 * plugin_config/streamwizard-live/stats.json, or when that file does not
 * exist from the old plugin's plugin_config/streamwizard-obs-stats/
 * config.json (read only, never written). The vendor requests "GetStatus"
 * and "SetEnabled" read and change them; SetEnabled writes stats.json.
 * When the old plugin is loaded too, this one steps aside (no vendor, no
 * requests, no events).
 *
 * swirl_stats_start() / swirl_stats_stop() are the only calls into
 * swirl-stats.c (from obs_module_post_load and obs_module_unload). The
 * helpers below are pure (no libobs), so tests/swirl_stats_test.c can
 * check them without OBS.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define SWIRL_STATS_VENDOR "streamwizard-stats"
#define SWIRL_STATS_INTERVAL_MS 1000

/* This plugin's settings file, in its module config dir. */
#define SWIRL_STATS_CONFIG_FILE "stats.json"
/* The old streamwizard-obs-stats-plugin: libobs's name for its module (the
 * file name without extension, libobs/obs-module.c get_module_name) and
 * its settings file in its own module config dir. */
#define SWIRL_STATS_OLD_MODULE "streamwizard-obs-stats"
#define SWIRL_STATS_OLD_CONFIG_FILE "config.json"

/* Steps aside when the old plugin is loaded; else reads the settings,
 * registers the vendor and its requests, turns the source profiler on
 * (when enabled) and starts the ticker. Without obs-websocket (or when the
 * vendor cannot be registered) it logs one warning and does nothing.
 * Call from obs_module_post_load (UI thread). */
void swirl_stats_start(void);
/* Unregisters the requests, stops the ticker (joins it; never blocks on
 * OBS) and turns the source profiler off again. Safe without a start.
 * Call first in obs_module_unload (UI thread). */
void swirl_stats_stop(void);

/* --- Config paths ------------------------------------------------------- */

/* Another module's config file next to this module's config dir:
 * own_dir is obs_module_config_path("") (".../plugin_config/streamwizard-live/",
 * absolute, or relative in a portable OBS); the result is
 * ".../plugin_config/<module>/<file>". Plain text editing, no "..": on
 * POSIX "a/../b" fails when "a" does not exist. Takes '/' and '\\'.
 * False when own_dir has no parent directory or out is too small. */
static inline bool swirl_stats_sibling_config_path(const char *own_dir, const char *module, const char *file,
						   char *out, size_t out_len)
{
	size_t n = strlen(own_dir);
	while (n > 0 && (own_dir[n - 1] == '/' || own_dir[n - 1] == '\\'))
		n--; /* trailing separators */
	while (n > 0 && own_dir[n - 1] != '/' && own_dir[n - 1] != '\\')
		n--; /* this module's own dir name */
	if (n == 0 || n > (size_t)0x7fffffff)
		return false;
	const int w = snprintf(out, out_len, "%.*s%s/%s", (int)n, own_dir, module, file);
	return w > 0 && (size_t)w < out_len;
}

/* --- Pure arithmetic ------------------------------------------------------ */

static inline double swirl_stats_ns_to_ms(uint64_t ns)
{
	return (double)ns / 1000000.0;
}

/* part / whole in percent; 0 when whole is not positive (dropPercent,
 * encodeLagPercent, renderLagPercent). */
static inline double swirl_stats_ratio_percent(double part, double whole)
{
	if (!(whole > 0.0))
		return 0.0;
	return part / whole * 100.0;
}

/* A time in ns as a share of one frame interval, in percent
 * (cpuPercentage, gpuPercentage, totalPercentage). Callers leave the field
 * out when frame_ns is not positive. */
static inline double swirl_stats_frame_percent(uint64_t ns, double frame_ns)
{
	return (double)ns / frame_ns * 100.0;
}

/* Frames per second for a frame interval in ns; 0 for no interval. */
static inline double swirl_stats_fps(uint64_t frame_ns)
{
	if (frame_ns == 0)
		return 0.0;
	return 1000000000.0 / (double)frame_ns;
}

/* Bit rate in kbit/s between two samples of an output's byte counter.
 * 0 without a previous sample (prev_ns == 0), when time did not move
 * forward or when the counter went back (a new output). */
static inline double swirl_stats_kbps(uint64_t prev_bytes, uint64_t prev_ns, uint64_t bytes, uint64_t now_ns)
{
	if (prev_ns == 0 || now_ns <= prev_ns || bytes < prev_bytes)
		return 0.0;
	const double bits = (double)(bytes - prev_bytes) * 8.0;
	const double seconds = (double)(now_ns - prev_ns) / 1000000000.0;
	if (!(seconds > 0.0))
		return 0.0;
	return bits / seconds / 1000.0;
}

/* A filter's own render cost: the profiler measures a filter's render
 * times including everything it renders through (its next enabled
 * target). Each of the render times below loses the target's value, but
 * only where the filter's value is at least as large; otherwise it stays
 * as measured. */
enum swirl_stats_render_time {
	SWIRL_STATS_RENDER_AVG,
	SWIRL_STATS_RENDER_MAX,
	SWIRL_STATS_RENDER_GPU_AVG,
	SWIRL_STATS_RENDER_GPU_MAX,
	SWIRL_STATS_RENDER_SUM,
	SWIRL_STATS_RENDER_GPU_SUM,
	SWIRL_STATS_RENDER_TIMES
};

static inline uint64_t swirl_stats_less_target(uint64_t own, uint64_t target)
{
	return own < target ? own : own - target;
}

static inline void swirl_stats_own_render_cost(uint64_t own[SWIRL_STATS_RENDER_TIMES],
					       const uint64_t target[SWIRL_STATS_RENDER_TIMES])
{
	for (int i = 0; i < SWIRL_STATS_RENDER_TIMES; i++)
		own[i] = swirl_stats_less_target(own[i], target[i]);
}

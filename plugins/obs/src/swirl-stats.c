/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * OBS stats over obs-websocket (SWIRL-236), a C port of the old
 * streamwizard-obs-stats-plugin (plugin.cpp). See swirl-stats.h for what
 * is sent; the wire format (event names, field names, JSON types, which
 * fields are left out when) is the old plugin's and must stay so: the
 * obs-instance-manager reads OutputStats and drops fields of the wrong
 * type, the web panel reads SourceStats.
 *
 * Threads: a ticker thread wakes once per SWIRL_STATS_INTERVAL_MS and
 * queues one job on OBS's UI thread (obs_queue_task(OBS_TASK_UI)); all
 * OBS calls happen in that job. The ticker itself calls nothing of OBS
 * (only the clock), so joining it at unload is immediate. A tick is
 * skipped while the previous job has not run yet, so a busy UI thread
 * never gets a pile of jobs.
 *
 * libobs's source profiler (source_profiler_*) exists from OBS 31.0 on,
 * and the plugin must still load on an OBS without it. So its three
 * functions are not linked but looked up in the running libobs at start
 * (os_dlopen/os_dlsym), and only profiler_result_t comes from the bundled
 * deps/util/source-profiler.h.
 * Without them: one warning, no SourceStats, OutputStats still.
 *
 * Settings (SWIRL-237, the old plugin's load_settings / save_settings /
 * req_get_status / req_set_enabled): g_enabled (default on) gates all work
 * and the profiler, g_gpu_profiling (default off) gates the profiler's GPU
 * timing, which gives data only on Direct3D and costs memory under
 * headless EGL. Read once at start (stats.json in this module's config
 * dir, else the old plugin's config.json, else the defaults); the vendor
 * requests GetStatus and SetEnabled read and change them, SetEnabled saves
 * stats.json. Both requests stay registered while stats are off, so stats
 * can be switched on again remotely.
 *
 * Who calls what on which thread:
 * - UI thread: swirl_stats_start (obs_module_post_load), swirl_stats_stop
 *   (obs_module_unload) and stats_job.
 * - The ticker thread: ticker_main (atomics and the clock only).
 * - obs-websocket's own threads: req_get_status and req_set_enabled, at any
 *   time between registration and unregistration, concurrently with each
 *   other, with stats_job and with swirl_stats_stop; one may still be
 *   running (or start) after the requests are unregistered.
 * g_settings_lock serialises what they share beyond the atomics: the
 *   profiler's enable functions and g_profiler_on (profiler_apply), the
 *   change of both settings together with their save, and g_requests_on.
 *   swirl_stats_stop clears g_requests_on under it before it tears anything
 *   down, so a late request answers from the atomics and touches nothing
 *   else. The lock is static and never destroyed, and libobs never
 *   dlcloses a module (see stats_job), so a late callback finds it.
 *   stats_job only reads g_profiler_fill, which only the UI thread writes.
 */

#include <obs-module.h>
#include <obs-frontend-api.h>
#include <util/bmem.h>
#include <util/platform.h>

/* The bundled obs-websocket-api.h uses assert() and strlen() without
 * including their headers. */
#include <assert.h>
#include <stdatomic.h>
#include <string.h>

#include "obs-websocket-api.h"
#include "util/source-profiler.h"

#include "swirl-stats.h"
#include "swirl-thread.h"

#ifndef SWIRL_PLUGIN_VERSION
#define SWIRL_PLUGIN_VERSION "0.0.0-dev"
#endif

#define LOG_PREFIX "[streamwizard-live] stats: "

/* The running libobs, for the source profiler lookup. */
#ifdef _WIN32
#define SWIRL_LIBOBS_NAME "obs"
#else
#define SWIRL_LIBOBS_NAME "libobs.so.0"
#endif

/* --- State ------------------------------------------------------------------ */

/* Settings (see the top). Read lock-free; written under g_settings_lock. */
static atomic_bool g_enabled = true;
static atomic_bool g_gpu_profiling = false;

/* See the top. */
static swirl_mutex g_settings_lock = SWIRL_MUTEX_INIT;
/* Under g_settings_lock: the requests may change settings and save. */
static bool g_requests_on;
/* UI thread only: the requests are registered with obs-websocket. */
static bool g_requests_registered;

/* Set from start to stop, read by the ticker and the job. */
static atomic_bool g_running;
/* A job is queued on the UI thread and has not finished. */
static atomic_bool g_job_in_flight;

static bool g_started; /* swirl_stats_start got as far as the ticker */
static obs_websocket_vendor g_vendor;
static swirl_thread g_ticker;
static swirl_mutex g_ticker_lock = SWIRL_MUTEX_INIT;
static swirl_cond g_ticker_wake;

/* The source profiler, looked up at start; all NULL when libobs lacks it.
 * Written by the UI thread under g_settings_lock (g_profiler_fill: by the
 * UI thread only, which is also its only reader). */
typedef void (*profiler_enable_fn)(bool enable);
typedef bool (*profiler_fill_fn)(obs_source_t *source, profiler_result_t *result);
static void *g_libobs;
static profiler_enable_fn g_profiler_enable;
static profiler_enable_fn g_profiler_gpu_enable;
static profiler_fill_fn g_profiler_fill;
static bool g_profiler_on;

/* UI thread only (the job): the bit rate baseline and the CPU meter. */
static uint64_t g_last_stream_bytes;
static uint64_t g_last_stream_ns;
static os_cpu_usage_info_t *g_cpu_info;

/* --- Source profiler ------------------------------------------------------- */

static bool profiler_lookup(void)
{
	g_libobs = os_dlopen(SWIRL_LIBOBS_NAME);
	if (!g_libobs)
		return false;
	g_profiler_enable = (profiler_enable_fn)os_dlsym(g_libobs, "source_profiler_enable");
	g_profiler_gpu_enable = (profiler_enable_fn)os_dlsym(g_libobs, "source_profiler_gpu_enable");
	g_profiler_fill = (profiler_fill_fn)os_dlsym(g_libobs, "source_profiler_fill_result");
	if (g_profiler_enable && g_profiler_gpu_enable && g_profiler_fill)
		return true;
	g_profiler_enable = NULL;
	g_profiler_gpu_enable = NULL;
	g_profiler_fill = NULL;
	os_dlclose(g_libobs);
	g_libobs = NULL;
	return false;
}

/* The profiler runs while stats are on; GPU timing only when asked for.
 * libobs applies it on the next frame. Any thread, with g_settings_lock
 * held. */
static void profiler_apply(void)
{
	if (!g_profiler_enable)
		return;
	const bool on = atomic_load(&g_enabled);
	g_profiler_enable(on);
	g_profiler_gpu_enable(on && atomic_load(&g_gpu_profiling));
	g_profiler_on = on;
}

static void profiler_measure(obs_source_t *source, profiler_result_t *out)
{
	memset(out, 0, sizeof(*out));
	g_profiler_fill(source, out);
}

/* --- Settings file ------------------------------------------------------------ */

/* The old plugin's config.json, from this module's config dir; NULL when
 * it cannot be named. bfree the result. */
static char *old_config_path(void)
{
	char *own_dir = obs_module_config_path("");
	if (!own_dir)
		return NULL;
	const size_t len = strlen(own_dir) + sizeof(SWIRL_STATS_OLD_MODULE) + sizeof(SWIRL_STATS_OLD_CONFIG_FILE) + 1;
	char *path = bmalloc(len);
	if (!swirl_stats_sibling_config_path(own_dir, SWIRL_STATS_OLD_MODULE, SWIRL_STATS_OLD_CONFIG_FILE, path, len)) {
		bfree(path);
		path = NULL;
	}
	bfree(own_dir);
	return path;
}

/* UI thread, from swirl_stats_start before any request is registered.
 * stats.json when it exists, else the old plugin's config.json when that
 * exists, else the defaults; a missing key is its default (as in the old
 * plugin's load_settings). The old file is only read. */
static void load_settings(void)
{
	char *new_path = obs_module_config_path(SWIRL_STATS_CONFIG_FILE);
	char *old_path = old_config_path();
	const char *used = NULL;
	if (new_path && os_file_exists(new_path))
		used = new_path;
	else if (old_path && os_file_exists(old_path))
		used = old_path;

	bool enabled = true;
	bool gpu = false;
	if (used) {
		obs_data_t *cfg = obs_data_create_from_json_file(used);
		if (cfg) {
			obs_data_set_default_bool(cfg, "enabled", true);
			obs_data_set_default_bool(cfg, "gpuProfiling", false);
			enabled = obs_data_get_bool(cfg, "enabled");
			gpu = obs_data_get_bool(cfg, "gpuProfiling");
			obs_data_release(cfg);
			blog(LOG_INFO, LOG_PREFIX "settings read from %s", used);
		} else {
			blog(LOG_WARNING, LOG_PREFIX "settings file %s is not valid JSON; using the defaults", used);
		}
	} else {
		blog(LOG_INFO, LOG_PREFIX "no settings file (%s); using the defaults", new_path ? new_path : "?");
	}
	atomic_store(&g_enabled, enabled);
	atomic_store(&g_gpu_profiling, gpu);
	bfree(new_path);
	bfree(old_path);
}

/* With g_settings_lock held (so two saves never interleave). Writes
 * stats.json through a temporary file; never touches the old file. */
static void save_settings(void)
{
	char *dir = obs_module_config_path("");
	if (dir) {
		os_mkdirs(dir);
		bfree(dir);
	}
	char *path = obs_module_config_path(SWIRL_STATS_CONFIG_FILE);
	if (!path)
		return;
	obs_data_t *cfg = obs_data_create();
	obs_data_set_bool(cfg, "enabled", atomic_load(&g_enabled));
	obs_data_set_bool(cfg, "gpuProfiling", atomic_load(&g_gpu_profiling));
	if (!obs_data_save_json_safe(cfg, path, "tmp", NULL))
		blog(LOG_WARNING, LOG_PREFIX "settings not saved to %s", path);
	obs_data_release(cfg);
	bfree(path);
}

/* --- Vendor requests ---------------------------------------------------------- */

/* Both run on obs-websocket's threads (see the top). */

/* GetStatus -> enabled, gpuProfiling, intervalMs, version. */
static void req_get_status(obs_data_t *req, obs_data_t *res, void *priv)
{
	(void)req;
	(void)priv;
	swirl_mutex_lock(&g_settings_lock); /* both settings from one change */
	obs_data_set_bool(res, "enabled", atomic_load(&g_enabled));
	obs_data_set_bool(res, "gpuProfiling", atomic_load(&g_gpu_profiling));
	swirl_mutex_unlock(&g_settings_lock);
	obs_data_set_int(res, "intervalMs", SWIRL_STATS_INTERVAL_MS);
	obs_data_set_string(res, "version", SWIRL_PLUGIN_VERSION);
}

/* SetEnabled { enabled?: bool, gpuProfiling?: bool }: only the fields the
 * caller sent. Any change: apply to the profiler, save, one log line.
 * Nothing sent: no change, no save. Answers enabled and gpuProfiling. */
static void req_set_enabled(obs_data_t *req, obs_data_t *res, void *priv)
{
	(void)priv;
	swirl_mutex_lock(&g_settings_lock);
	if (g_requests_on && req) {
		bool changed = false;
		if (obs_data_has_user_value(req, "enabled")) {
			atomic_store(&g_enabled, obs_data_get_bool(req, "enabled"));
			changed = true;
		}
		if (obs_data_has_user_value(req, "gpuProfiling")) {
			atomic_store(&g_gpu_profiling, obs_data_get_bool(req, "gpuProfiling"));
			changed = true;
		}
		if (changed) {
			profiler_apply();
			save_settings();
			blog(LOG_INFO, LOG_PREFIX "settings changed via obs-websocket: enabled %d, GPU profiling %d",
			     (int)atomic_load(&g_enabled), (int)atomic_load(&g_gpu_profiling));
		}
	}
	obs_data_set_bool(res, "enabled", atomic_load(&g_enabled));
	obs_data_set_bool(res, "gpuProfiling", atomic_load(&g_gpu_profiling));
	swirl_mutex_unlock(&g_settings_lock);
}

/* --- SourceStats --------------------------------------------------------------- */

static bool has_async_video(obs_source_t *source)
{
	return (obs_source_get_output_flags(source) & OBS_SOURCE_ASYNC_VIDEO) == OBS_SOURCE_ASYNC_VIDEO;
}

/* Locale-independent kind of node. */
static const char *category_of(obs_source_t *source)
{
	switch (obs_source_get_type(source)) {
	case OBS_SOURCE_TYPE_INPUT:
		return "source";
	case OBS_SOURCE_TYPE_FILTER:
		return "filter";
	case OBS_SOURCE_TYPE_TRANSITION:
		return "transition";
	case OBS_SOURCE_TYPE_SCENE:
		return obs_source_is_group(source) ? "group" : "scene";
	default:
		return "unknown";
	}
}

/* What a filter renders through: its target, skipping disabled filters. */
static obs_source_t *enabled_target_of(obs_source_t *filter)
{
	obs_source_t *t = obs_filter_get_target(filter);
	while (t && !obs_source_enabled(t))
		t = obs_filter_get_target(t);
	return t;
}

/* A (non-async) filter's numbers without its target's (swirl-stats.h). */
static void subtract_target(obs_source_t *filter, profiler_result_t *perf)
{
	obs_source_t *target = enabled_target_of(filter);
	if (!target)
		return;
	profiler_result_t t;
	profiler_measure(target, &t);

	uint64_t own[SWIRL_STATS_RENDER_TIMES] = {
		[SWIRL_STATS_RENDER_AVG] = perf->render_avg,     [SWIRL_STATS_RENDER_MAX] = perf->render_max,
		[SWIRL_STATS_RENDER_GPU_AVG] = perf->render_gpu_avg, [SWIRL_STATS_RENDER_GPU_MAX] = perf->render_gpu_max,
		[SWIRL_STATS_RENDER_SUM] = perf->render_sum,     [SWIRL_STATS_RENDER_GPU_SUM] = perf->render_gpu_sum,
	};
	const uint64_t of_target[SWIRL_STATS_RENDER_TIMES] = {
		[SWIRL_STATS_RENDER_AVG] = t.render_avg,     [SWIRL_STATS_RENDER_MAX] = t.render_max,
		[SWIRL_STATS_RENDER_GPU_AVG] = t.render_gpu_avg, [SWIRL_STATS_RENDER_GPU_MAX] = t.render_gpu_max,
		[SWIRL_STATS_RENDER_SUM] = t.render_sum,     [SWIRL_STATS_RENDER_GPU_SUM] = t.render_gpu_sum,
	};
	swirl_stats_own_render_cost(own, of_target);
	perf->render_avg = own[SWIRL_STATS_RENDER_AVG];
	perf->render_max = own[SWIRL_STATS_RENDER_MAX];
	perf->render_gpu_avg = own[SWIRL_STATS_RENDER_GPU_AVG];
	perf->render_gpu_max = own[SWIRL_STATS_RENDER_GPU_MAX];
	perf->render_sum = own[SWIRL_STATS_RENDER_SUM];
	perf->render_gpu_sum = own[SWIRL_STATS_RENDER_GPU_SUM];
}

static void set_ms(obs_data_t *d, const char *name, uint64_t ns)
{
	obs_data_set_double(d, name, swirl_stats_ns_to_ms(ns));
}

/* The profiler fields of one node. */
static void add_load(obs_data_t *d, obs_source_t *source, bool is_filter, bool async)
{
	profiler_result_t p;
	profiler_measure(source, &p);
	if (is_filter && !has_async_video(source))
		subtract_target(source, &p);

	set_ms(d, "tickAvg", p.tick_avg);
	set_ms(d, "tickMax", p.tick_max);
	set_ms(d, "renderAvg", p.render_avg);
	set_ms(d, "renderMax", p.render_max);
	set_ms(d, "renderTotal", p.render_sum);
	set_ms(d, "renderGpuAvg", p.render_gpu_avg);
	set_ms(d, "renderGpuMax", p.render_gpu_max);
	set_ms(d, "renderGpuTotal", p.render_gpu_sum);
	const uint64_t all = p.tick_avg + p.render_sum + p.render_gpu_sum;
	set_ms(d, "total", all);

	const double frame_ns = (double)obs_get_frame_interval_ns();
	if (frame_ns > 0.0) {
		obs_data_set_double(d, "cpuPercentage", swirl_stats_frame_percent(p.render_sum + p.tick_avg, frame_ns));
		obs_data_set_double(d, "gpuPercentage", swirl_stats_frame_percent(p.render_gpu_sum, frame_ns));
		obs_data_set_double(d, "totalPercentage", swirl_stats_frame_percent(all, frame_ns));
	}

	if (async) {
		obs_data_set_double(d, "asyncInputFps", p.async_input);
		obs_data_set_double(d, "asyncRenderedFps", p.async_rendered);
		set_ms(d, "asyncInputBest", p.async_input_best);
		set_ms(d, "asyncInputWorst", p.async_input_worst);
		set_ms(d, "asyncRenderedBest", p.async_rendered_best);
		set_ms(d, "asyncRenderedWorst", p.async_rendered_worst);
	}
}

static obs_data_t *source_node(obs_source_t *source);

static void push_node(obs_data_array_t *array, obs_data_t *node)
{
	obs_data_array_push_back(array, node);
	obs_data_release(node);
}

/* obs_source_enum_filters: a filter child. */
static void add_filter_child(obs_source_t *parent, obs_source_t *child, void *param)
{
	(void)parent;
	if (obs_source_get_type(child) == OBS_SOURCE_TYPE_FILTER)
		push_node(param, source_node(child));
}

/* obs_scene_enum_items: a scene item child; "enabled" is the item's
 * visibility, which the source alone does not know. */
static bool add_item_child(obs_scene_t *scene, obs_sceneitem_t *item, void *param)
{
	(void)scene;
	obs_source_t *source = obs_sceneitem_get_source(item);
	if (source) {
		obs_data_t *node = source_node(source);
		obs_data_set_bool(node, "enabled", obs_sceneitem_visible(item));
		push_node(param, node);
	}
	return true;
}

/* One node: the source's own fields, then its scene items (scenes and
 * groups) and its filters as children, recursively. */
static obs_data_t *source_node(obs_source_t *source)
{
	obs_data_t *d = obs_data_create();
	const enum obs_source_type type = obs_source_get_type(source);
	const bool is_filter = type == OBS_SOURCE_TYPE_FILTER;
	const bool async = !is_filter && has_async_video(source);
	const char *kind = obs_source_get_unversioned_id(source);

	obs_data_set_string(d, "name", obs_source_get_name(source));
	obs_data_set_string(d, "category", category_of(source));
	obs_data_set_string(d, "displayName", obs_source_get_display_name(kind));
	if (type == OBS_SOURCE_TYPE_INPUT)
		obs_data_set_string(d, "kindId", kind);
	const char *uuid = obs_source_get_uuid(source);
	if (uuid)
		obs_data_set_string(d, "uuid", uuid);
	obs_data_set_int(d, "width", obs_source_get_width(source));
	obs_data_set_int(d, "height", obs_source_get_height(source));
	obs_data_set_bool(d, "active", obs_source_active(source));
	obs_data_set_bool(d, "rendered", obs_source_showing(source));
	obs_data_set_bool(d, "enabled", is_filter ? obs_source_enabled(source) : true);
	obs_data_set_bool(d, "async", async);
	obs_data_set_bool(d, "filter", is_filter);
	obs_data_set_bool(d, "private", obs_obj_is_private(source));

	add_load(d, source, is_filter, async);

	obs_data_array_t *children = obs_data_array_create();
	obs_scene_t *scene = obs_source_is_group(source) ? obs_group_from_source(source) : obs_scene_from_source(source);
	if (scene)
		obs_scene_enum_items(scene, add_item_child, children);
	if (obs_source_filter_count(source) > 0)
		obs_source_enum_filters(source, add_filter_child, children);
	obs_data_set_int(d, "childCount", (long long)obs_data_array_count(children));
	obs_data_set_array(d, "children", children);
	obs_data_array_release(children);
	return d;
}

/* obs_enum_scenes: every scene is a root node. */
static bool add_scene(void *param, obs_source_t *scene)
{
	push_node(param, source_node(scene));
	return true;
}

static void emit_source_stats(void)
{
	obs_data_t *payload = obs_data_create();
	obs_data_array_t *sources = obs_data_array_create();
	obs_enum_scenes(add_scene, sources);
	obs_data_set_array(payload, "sources", sources);
	set_ms(payload, "frameTime", obs_get_frame_interval_ns());
	obs_websocket_vendor_emit_event(g_vendor, "SourceStats", payload);
	obs_data_array_release(sources);
	obs_data_release(payload);
}

/* --- OutputStats --------------------------------------------------------------- */

/* An encoder block; `encoder` is borrowed (not released). */
static void set_encoder(obs_data_t *parent, const char *name, obs_encoder_t *encoder)
{
	obs_data_t *e = obs_data_create();
	obs_data_set_string(e, "id", obs_encoder_get_id(encoder));
	obs_data_set_string(e, "codec", obs_encoder_get_codec(encoder));
	if (obs_encoder_get_type(encoder) == OBS_ENCODER_VIDEO) {
		obs_data_set_int(e, "width", obs_encoder_get_width(encoder));
		obs_data_set_int(e, "height", obs_encoder_get_height(encoder));
	}
	obs_data_t *settings = obs_encoder_get_settings(encoder);
	if (settings) {
		obs_data_set_int(e, "bitrate", obs_data_get_int(settings, "bitrate"));
		obs_data_release(settings);
	}
	obs_data_set_obj(parent, name, e);
	obs_data_release(e);
}

static void set_obj(obs_data_t *payload, const char *name, obs_data_t *obj)
{
	obs_data_set_obj(payload, name, obj);
	obs_data_release(obj);
}

static obs_data_t *streaming_block(obs_output_t *stream)
{
	obs_data_t *s = obs_data_create();
	obs_data_set_bool(s, "active", stream && obs_output_active(stream));
	if (!stream) {
		/* No output yet: start the bit rate over, so the first sample
		 * after going live is no huge jump. */
		g_last_stream_bytes = 0;
		g_last_stream_ns = 0;
		return s;
	}
	obs_data_set_bool(s, "reconnecting", obs_output_reconnecting(stream));

	const uint64_t bytes = obs_output_get_total_bytes(stream);
	const uint64_t now = os_gettime_ns();
	const double kbps = swirl_stats_kbps(g_last_stream_bytes, g_last_stream_ns, bytes, now);
	g_last_stream_bytes = bytes;
	g_last_stream_ns = now;

	const int dropped = obs_output_get_frames_dropped(stream);
	const int frames = obs_output_get_total_frames(stream);
	obs_data_set_double(s, "kbps", kbps);
	obs_data_set_int(s, "totalBytes", (long long)bytes);
	obs_data_set_int(s, "droppedFrames", dropped);
	obs_data_set_int(s, "totalFrames", frames);
	obs_data_set_double(s, "dropPercent", swirl_stats_ratio_percent(dropped, frames));
	obs_data_set_double(s, "congestion", obs_output_get_congestion(stream));
	obs_data_set_int(s, "connectTimeMs", obs_output_get_connect_time_ms(stream));

	/* Encoding lag: frames the encoder skipped because it fell behind. */
	video_t *video = obs_output_video(stream);
	if (video) {
		const uint32_t skipped = video_output_get_skipped_frames(video);
		const uint32_t encoded = video_output_get_total_frames(video);
		obs_data_set_int(s, "encodeSkippedFrames", skipped);
		obs_data_set_int(s, "encodeTotalFrames", encoded);
		obs_data_set_double(s, "encodeLagPercent", swirl_stats_ratio_percent(skipped, encoded));
	}

	obs_encoder_t *venc = obs_output_get_video_encoder(stream);
	if (venc)
		set_encoder(s, "videoEncoder", venc);
	obs_encoder_t *aenc = obs_output_get_audio_encoder(stream, 0);
	if (aenc)
		set_encoder(s, "audioEncoder", aenc);
	return s;
}

static obs_data_t *recording_block(obs_output_t *record)
{
	obs_data_t *r = obs_data_create();
	obs_data_set_bool(r, "active", obs_frontend_recording_active());
	if (record)
		obs_data_set_int(r, "totalBytes", (long long)obs_output_get_total_bytes(record));
	char *path = obs_frontend_get_current_record_output_path();
	if (path) {
		obs_data_set_int(r, "diskFreeBytes", (long long)os_get_free_disk_space(path));
		bfree(path);
	}
	return r;
}

static obs_data_t *render_block(void)
{
	obs_data_t *r = obs_data_create();
	const uint64_t frame_ns = obs_get_frame_interval_ns();
	const uint32_t frames = obs_get_total_frames();
	const uint32_t lagged = obs_get_lagged_frames();
	obs_data_set_double(r, "activeFps", obs_get_active_fps());
	obs_data_set_double(r, "targetFps", swirl_stats_fps(frame_ns));
	set_ms(r, "avgFrameRenderMs", obs_get_average_frame_time_ns());
	obs_data_set_int(r, "totalFrames", frames);
	obs_data_set_int(r, "laggedFrames", lagged);
	obs_data_set_double(r, "renderLagPercent", swirl_stats_ratio_percent(lagged, frames));
	return r;
}

static obs_data_t *system_block(void)
{
	obs_data_t *s = obs_data_create();
	if (g_cpu_info)
		obs_data_set_double(s, "cpuPercent", os_cpu_usage_info_query(g_cpu_info));
	obs_data_set_int(s, "memoryRssBytes", (long long)os_get_proc_resident_size());
	obs_data_set_int(s, "sysTotalBytes", (long long)os_get_sys_total_size());
	obs_data_set_int(s, "sysFreeBytes", (long long)os_get_sys_free_size());
	return s;
}

/* A scene or transition name; `source` is a new reference, released here. */
static void set_name_of(obs_data_t *d, const char *name, obs_source_t *source)
{
	if (!source)
		return;
	obs_data_set_string(d, name, obs_source_get_name(source));
	obs_source_release(source);
}

static obs_data_t *session_block(void)
{
	obs_data_t *s = obs_data_create();
	obs_data_set_bool(s, "streaming", obs_frontend_streaming_active());
	obs_data_set_bool(s, "recording", obs_frontend_recording_active());
	obs_data_set_bool(s, "studioMode", obs_frontend_preview_program_mode_active());
	set_name_of(s, "programScene", obs_frontend_get_current_scene());
	set_name_of(s, "previewScene", obs_frontend_get_current_preview_scene());
	set_name_of(s, "transition", obs_frontend_get_current_transition());
	return s;
}

static void emit_output_stats(void)
{
	obs_output_t *stream = obs_frontend_get_streaming_output();
	obs_output_t *record = obs_frontend_get_recording_output();

	obs_data_t *payload = obs_data_create();
	set_obj(payload, "streaming", streaming_block(stream));
	set_obj(payload, "recording", recording_block(record));
	set_obj(payload, "render", render_block());
	set_obj(payload, "system", system_block());
	set_obj(payload, "session", session_block());
	obs_websocket_vendor_emit_event(g_vendor, "OutputStats", payload);
	obs_data_release(payload);

	obs_output_release(stream);
	obs_output_release(record);
}

/* --- Ticker --------------------------------------------------------------------- */

/* On OBS's UI thread (obs_queue_task). A job queued before
 * swirl_stats_stop can run after it, even during or after unload: libobs
 * never dlcloses a module (libobs/obs-module.c free_module, lines 789-794
 * in OBS 32.2), so this code and its static state stay. It therefore looks
 * only at static state and returns at once when stopped. The frontend
 * unloads modules from obs_shutdown on its main thread (~OBSApp), the
 * thread UI tasks run on, so a job never runs while swirl_stats_stop
 * tears down the CPU meter and the profiler. */
static void stats_job(void *param)
{
	(void)param;
	if (atomic_load(&g_running) && atomic_load(&g_enabled)) {
		if (g_profiler_fill)
			emit_source_stats();
		emit_output_stats();
	}
	atomic_store(&g_job_in_flight, false);
}

static void *ticker_main(void *arg)
{
	(void)arg;
	const uint64_t interval_ns = (uint64_t)SWIRL_STATS_INTERVAL_MS * 1000000ULL;
	uint64_t next = os_gettime_ns() + interval_ns;
	swirl_mutex_lock(&g_ticker_lock);
	while (atomic_load(&g_running)) {
		const uint64_t now = os_gettime_ns();
		if (now < next) {
			swirl_cond_timedwait(&g_ticker_wake, &g_ticker_lock, next - now);
			continue; /* woken early, stopped or timed out: look again */
		}
		/* Fell behind (a stalled machine): no burst of ticks after it. */
		next = next + interval_ns > now ? next + interval_ns : now + interval_ns;
		/* Stats off: the UI thread is not even woken. */
		if (!atomic_load(&g_enabled))
			continue;
		bool idle = false;
		if (atomic_compare_exchange_strong(&g_job_in_flight, &idle, true)) {
			/* Not waiting for the job (wait = false), and not
			 * holding the lock that swirl_stats_stop takes. */
			swirl_mutex_unlock(&g_ticker_lock);
			obs_queue_task(OBS_TASK_UI, stats_job, NULL, false);
			swirl_mutex_lock(&g_ticker_lock);
		}
	}
	swirl_mutex_unlock(&g_ticker_lock);
	return NULL;
}

/* --- Start / stop ------------------------------------------------------------- */

void swirl_stats_start(void)
{
	if (g_started)
		return;
	/* The old plugin sends the same vendor events: with both loaded, this
	 * one steps aside, whichever loaded first (all modules are loaded
	 * before any post_load). Not even the settings are read. */
	if (obs_get_module(SWIRL_STATS_OLD_MODULE)) {
		blog(LOG_WARNING,
		     LOG_PREFIX "the old %s plugin is installed; this plugin sends no stats (the old one does)",
		     SWIRL_STATS_OLD_MODULE);
		return;
	}
	/* Before the obs-websocket check, as in the old plugin. */
	load_settings();
	/* obs-websocket's API is there once its module loaded, i.e. from
	 * obs_module_post_load on. */
	if (obs_websocket_get_api_version() == 0) {
		blog(LOG_WARNING, LOG_PREFIX "obs-websocket not found; no stats are sent");
		return;
	}
	g_vendor = obs_websocket_register_vendor(SWIRL_STATS_VENDOR);
	if (!g_vendor) {
		blog(LOG_WARNING,
		     LOG_PREFIX "obs-websocket vendor '%s' not registered (is another plugin using that name?); "
				"no stats are sent",
		     SWIRL_STATS_VENDOR);
		return;
	}

	swirl_mutex_lock(&g_settings_lock);
	const bool have_profiler = profiler_lookup();
	if (have_profiler)
		profiler_apply();
	swirl_mutex_unlock(&g_settings_lock);
	if (!have_profiler)
		blog(LOG_WARNING, LOG_PREFIX "this libobs has no source profiler (OBS 31 or newer has it); "
					     "OutputStats only, no SourceStats");
	g_cpu_info = os_cpu_usage_info_start();

	/* After the profiler is set up: from here on a request may come. */
	swirl_mutex_lock(&g_settings_lock);
	g_requests_on = true;
	swirl_mutex_unlock(&g_settings_lock);
	const bool got_status = obs_websocket_vendor_register_request(g_vendor, "GetStatus", req_get_status, NULL);
	const bool got_set = obs_websocket_vendor_register_request(g_vendor, "SetEnabled", req_set_enabled, NULL);
	g_requests_registered = true; /* unregister both at stop, whichever took */
	if (!got_status || !got_set)
		blog(LOG_WARNING, LOG_PREFIX "obs-websocket requests not registered:%s%s", got_status ? "" : " GetStatus",
		     got_set ? "" : " SetEnabled");

	swirl_cond_init(&g_ticker_wake);
	atomic_store(&g_job_in_flight, false);
	atomic_store(&g_running, true);
	if (!swirl_thread_create(&g_ticker, ticker_main, NULL)) {
		atomic_store(&g_running, false);
		swirl_cond_destroy(&g_ticker_wake);
		blog(LOG_WARNING, LOG_PREFIX "ticker thread not started; no stats are sent");
		swirl_stats_stop(); /* the requests, the profiler and the CPU meter */
		return;
	}
	g_started = true;
	blog(LOG_INFO,
	     LOG_PREFIX "obs-websocket vendor '%s': SourceStats%s and OutputStats every %d ms, "
			"requests GetStatus and SetEnabled (plugin %s, enabled %d, GPU profiling %d)",
	     SWIRL_STATS_VENDOR, g_profiler_fill ? "" : " (off: no source profiler)", SWIRL_STATS_INTERVAL_MS,
	     SWIRL_PLUGIN_VERSION, (int)atomic_load(&g_enabled), (int)atomic_load(&g_gpu_profiling));
}

void swirl_stats_stop(void)
{
	/* The requests first, before anything they use is torn down. A
	 * callback already running (or starting late: unregistering may not
	 * wait for one) finds g_requests_on false once it has the lock, and
	 * then only answers from the atomics. */
	if (g_requests_registered) {
		obs_websocket_vendor_unregister_request(g_vendor, "GetStatus");
		obs_websocket_vendor_unregister_request(g_vendor, "SetEnabled");
		g_requests_registered = false;
	}
	swirl_mutex_lock(&g_settings_lock);
	g_requests_on = false;
	swirl_mutex_unlock(&g_settings_lock);

	if (g_started) {
		swirl_mutex_lock(&g_ticker_lock);
		atomic_store(&g_running, false);
		swirl_cond_signal(&g_ticker_wake);
		swirl_mutex_unlock(&g_ticker_lock);
		swirl_thread_join(g_ticker);
		swirl_cond_destroy(&g_ticker_wake);
		g_started = false;
	}
	/* From here on a late stats_job does nothing (g_running is false). */
	swirl_mutex_lock(&g_settings_lock);
	if (g_profiler_on) {
		g_profiler_gpu_enable(false);
		g_profiler_enable(false);
		g_profiler_on = false;
	}
	g_profiler_enable = NULL;
	g_profiler_gpu_enable = NULL;
	g_profiler_fill = NULL;
	swirl_mutex_unlock(&g_settings_lock);
	if (g_libobs) {
		os_dlclose(g_libobs); /* our reference only: libobs stays loaded */
		g_libobs = NULL;
	}
	if (g_cpu_info) {
		os_cpu_usage_info_destroy(g_cpu_info);
		g_cpu_info = NULL;
	}
	/* obs-websocket has no call to unregister a vendor (the old plugin
	 * left it registered too); its requests are unregistered above. */
}

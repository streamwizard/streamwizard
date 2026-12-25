import posthog from "posthog-js";
import { cleanAddress } from "./lib/page-address";
import { maskReplayAttribute, maskReplayText, TEXT_ATTRIBUTES } from "./replay-mask";
import { scrubEvent } from "./scrub";

export interface PostHogConfig {
  key: string;
  host?: string;
}

export function initPostHog({ key, host = "https://eu.i.posthog.com" }: PostHogConfig) {
  posthog.init(key, {
    api_host: "/ingest",
    ui_host: host.replace("i.posthog.com", "posthog.com"),
    defaults: "2026-05-30",
    capture_pageview: false,
    capture_pageleave: true,
    person_profiles: "identified_only",
    cookieless_mode: "on_reject",
    // No analytics cookie at all. PostHog identifies events by the distinct_id
    // in the request body, never by cookie; the default "localStorage+cookie"
    // only exists for cross-subdomain sharing (nothing else on
    // *.streamwizard.org runs PostHog) and rode along on every request to the
    // CDN, docs, staging and cloud OBS nodes for no reason.
    persistence: "localStorage",
    // Autocapture keeps the click counts and element chain (tag, classes,
    // data-attr, href) but not the element's text, nor the attributes that
    // hold text or name a picture: on the dashboard those are Twitch names,
    // clip titles and chat. The public pages lose nothing, their CTAs are
    // named by the cta_clicked / section_viewed events.
    mask_all_text: true,
    autocapture: { element_attribute_ignorelist: [...TEXT_ATTRIBUTES, "src", "srcset"] },
    // The ids ad networks put in a link (gclid, fbclid) point at one person.
    // This keeps that there was one, which is enough to see it was an ad.
    // Every other parameter is handled in lib/page-address.ts.
    mask_personal_data_properties: true,
    // Session replay, for visitors who accepted analytics and nobody else.
    // It stays off here and is switched on by startReplay(), which only runs
    // on a "yes". The SDK has its own check too (it never records while
    // consent is pending or declined); this is the one that does not depend
    // on how a future SDK version reads consent.
    disable_session_recording: true,
    session_recording: {
      // Recordings show where someone clicked and how the page looked, never
      // what the user wrote or what is about them: every input is masked, and
      // every piece of text too, except copy we wrote ourselves and marked
      // data-record="true" (see replay-mask.ts). So are the attributes that
      // hold text, and page addresses lose what someone searched for. All of
      // it happens in the browser before anything is sent. Images and video
      // are left out, and elements marked ph-no-capture are not recorded at all.
      maskAllInputs: true,
      maskTextSelector: "*",
      maskTextFn: maskReplayText,
      maskAttributeFn: maskReplayAttribute,
      // The recorder also runs the address of the page itself through this.
      // Network requests are not recorded (network_timing below).
      maskCapturedNetworkRequestFn: (request) => ({ ...request, name: cleanAddress(request.name) }),
      blockSelector: "img, video",
      recordHeaders: false,
      recordBody: false,
      recordCrossOriginIframes: false,
    },
    enable_recording_console_log: false,
    disable_surveys: true,
    disable_web_experiments: true,
    disable_conversations: true,
    disable_product_tours: true,
    // Replay cannot start without the project's remote config (whether
    // recording is on, which recorder to load), so that request is allowed
    // again; `advanced_disable_flags` used to block it. Remote config can also
    // switch other products on from the PostHog settings page, and nobody
    // reading this file would know. Each of them is pinned off here, so what
    // this site collects is decided in this file and nowhere else.
    enable_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    logs: { captureConsoleLogs: false },
    capture_performance: { web_vitals: true, network_timing: false },
    // Still no feature flag requests: nothing here uses flags.
    advanced_disable_feature_flags: true,
    request_batching: false,
    before_send: scrubEvent,
  });
  // A returning visitor who said yes on an earlier visit.
  if (posthog.get_explicit_consent_status() === "granted") startReplay();
}

/**
 * False without initPostHog: in development, or without a key. The cookie choice
 * still works then, but the SDK logs an error for everything it is asked to send.
 */
export const isPostHogOn = (): boolean => posthog.__loaded;

// Only ever called after an explicit "yes". Nothing is recorded unless
// "Record user sessions" is also on in the PostHog project settings.
export function startReplay(): void {
  posthog.startSessionRecording();
}

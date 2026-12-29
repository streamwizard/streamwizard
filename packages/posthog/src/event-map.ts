// One place for every custom event and the properties it carries. Add here
// first, then capture. No SDK imports: the browser helper (events.ts) and the
// server helper (server.ts) both type against this, and neither should pull in
// the other's SDK.
//
// PostHog enforces no schema, so a misspelled property silently becomes a new
// one and the chart built on the old name goes flat. Typing them here is the
// only check there is.

type NoProps = Record<string, never>;

// Where an overlay page is open: an OBS browser source, a plain browser tab,
// or framed inside another page.
export type OverlayClient = "obs" | "browser" | "embed";

interface Preferences {
  memes_enabled?: boolean;
  sync_clips_on_end?: boolean;
  show_stream_stats?: boolean;
  discord_live_notifications?: boolean;
  discord_live_role?: boolean;
  show_clips_publicly?: boolean;
  onboarding_completed?: boolean;
}

/** Mirrors ContentType in @repo/cms (this package doesn't depend on it). */
type ContentType = "blog" | "guide" | "challenge";

// Blog posts, guides and Minecraft challenges. Same on every content event so
// any of them can be broken down by post, type, category or author. Slugs,
// never user ids.
export interface ContentProps {
  content_type: ContentType;
  content_id: string;
  slug: string;
  /** Primary category slug. */
  category: string | null;
  categories: string[];
  tags: string[];
  authors: string[];
  reading_time_minutes: number;
  word_count: number;
  difficulty: "beginner" | "intermediate" | "advanced" | null;
}

// How a new account found us, sorted from the referring site and UTM tags.
export type SignupChannel = "paid" | "email" | "ai" | "search" | "social" | "referral" | "campaign" | "direct";

// First touch for a sign-up: the first page the visitor opened in the tab they
// signed up from, and where that page was reached from. Only on
// `login_completed` with `is_new_user`. Host names and paths only, never a
// full referring URL or a query string.
export interface SignupSourceProps {
  signup_channel: SignupChannel;
  /** Host of the referring site, null when there was none (typed URL, bookmark, app). */
  signup_referrer: string | null;
  signup_landing_path: string;
  /** The `source` of the Twitch button they pressed (`landing_hero`, `header`, ...). */
  signup_cta?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
}

export type SetupBlockerAnswer =
  | "no_time"
  | "stuck_in_obs"
  | "not_obs"
  | "no_overlay_liked"
  | "not_streaming"
  | "just_looking"
  | "other";

// Why a sign-in with Twitch failed. `access_denied`: they said no at Twitch.
// `other_channel`: they came back with another channel than the account's own.
// `no_channel`: the account has none. `second_twitch_account` and
// `other_sign_in_method`: the database's rules for sign-in methods said no.
// `account_banned`: we banned the account.
export type LoginFailure =
  | "not_started"
  | "access_denied"
  | "provider_error"
  | "exchange_failed"
  | "missing_tokens"
  | "channel_check_failed"
  | "other_channel"
  | "no_channel"
  | "second_twitch_account"
  | "other_sign_in_method"
  | "account_banned"
  | "token_save_failed";

// The parts of the dashboard, for "which part do people come for".
export type ProductArea =
  | "home"
  | "overlays"
  | "widgets"
  | "clips"
  | "vods"
  | "media"
  | "workflows"
  | "irl"
  | "cloud_obs"
  | "discord"
  | "deck"
  | "settings"
  | "upgrade"
  | "other";

// The parts server actions belong to.
export type ActionArea =
  | "overlays"
  | "widgets"
  | "clips"
  | "vods"
  | "media"
  | "workflows"
  | "irl"
  | "cloud_obs"
  | "discord"
  | "twitch"
  | "reader_comments"
  | "account"
  | "other";

// What kind of error an action gave. `refused`: we said no and told them why (a
// limit, a name that is taken). `service`: Twitch, storage or one of our own
// services answered with an error.
export type ActionErrorCode =
  | "refused"
  | "denied"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "timeout"
  | "network"
  | "service"
  | "database"
  | "invalid_data"
  | "unknown";

// `granted` and `revoked` by us, `purchased` and `canceled` through a payment
// provider, `expired` when the end date passed.
export type PlanChangeReason = "granted" | "purchased" | "expired" | "revoked" | "canceled";

// Where a new workflow came from. `template` is one of our own slugs. A
// "ready_made" one came with a command that was switched on.
export type WorkflowOrigin =
  | { source: "blank" }
  | { source: "template"; template: string }
  | { source: "ready_made"; template: string }
  | { source: "library"; shared_workflow_id: string };

export interface EventMap {
  // Anonymous and cookieless. `gpc`: the browser's Global Privacy Control
  // answered before the banner could ask.
  consent_declined: { via: "button" | "gpc" };
  login_clicked: { source?: string };
  login_completed: { destination: "onboarding" | "dashboard"; is_new_user: boolean } & Partial<SignupSourceProps>;
  // Not a login: a signed-in user granting extra Twitch rights for a feature.
  twitch_scope_granted: { feature: string };
  onboarding_started: NoProps;
  // The toggles as they stood when the wizard finished.
  onboarding_completed: Pick<Preferences, "memes_enabled" | "sync_clips_on_end" | "show_stream_stats">;
  // The "what's kept you from getting an overlay on stream?" card on the
  // setup checklist. `shown` is relayed by the browser; the answer itself
  // stays a choice from the list, and any typed details stay in our database.
  setup_blocker_shown: NoProps;
  setup_blocker_dismissed: { dismiss_count: number };
  setup_blocker_answered: { answer: SetupBlockerAnswer; has_details: boolean };

  // Overlay list.
  overlay_created: { overlay_id: string; template: string; render_mode: string };
  overlay_deleted: { overlay_id: string };
  overlay_duplicated: { overlay_id: string; source_overlay_id: string; item_count: number };
  overlay_imported: { overlay_id: string; item_count: number; custom_widget_count: number };
  overlay_exported: { overlay_id: string; item_count: number; custom_widget_count: number };
  /** New URL + subscriber token. legacy_slug: the old URL had the short pre-SW-476 suffix. */
  overlay_url_reset: { overlay_id: string; legacy_slug: boolean };
  overlay_favourite_toggled: { overlay_id: string; favourite: boolean };
  overlay_active_toggled: { overlay_id: string; active: boolean };
  // What one Save in the editor changed. The type lists hold each type once;
  // the counts say how many widgets.
  overlay_saved: {
    overlay_id: string;
    item_count: number;
    added_types: string[];
    added_count: number;
    removed_types: string[];
    removed_count: number;
    reconfigured_types: string[];
    reconfigured_count: number;
  };
  // Sent at save time, one per widget: a widget that was saved onto an
  // overlay, or saved off it. Not a widget dropped on the canvas and undone.
  widget_added: { overlay_id: string; widget: string; custom: boolean; custom_widget_id?: string };
  widget_removed: { overlay_id: string; widget: string; custom: boolean; custom_widget_id?: string };

  // Custom widgets. "starter" is one of our templates, "library" another
  // streamer's published widget.
  custom_widget_created: { widget_id: string };
  custom_widget_published: { widget_id: string };
  custom_widget_installed: { widget_id: string; install_source: "starter" | "library" };

  // Workflows, in the dashboard. `trigger` and `step_types` are our own step
  // types ("twitch.raid"). Never a workflow's name, a step's settings or a
  // library slug: the streamer typed those, or they are made from what they typed.
  workflow_created: {
    workflow_id: string;
    trigger: string;
    /** How many workflows the account has now, this one included, and how many its plan allows. Ready-made ones don't count. */
    workflow_count: number;
    workflow_limit: number;
  } & WorkflowOrigin;
  // A save in the builder. An unfinished workflow saves too, but stays off.
  workflow_saved: {
    workflow_id: string;
    trigger: string;
    /** Each type once, without the trigger and End. */
    step_types: string[];
    step_count: number;
    finished: boolean;
    enabled: boolean;
  };
  // The streamer's own switch, also when switching on saved their edits first.
  workflow_enabled_toggled: { workflow_id: string; enabled: boolean };
  // "Try it", or a past event run again.
  workflow_tested: { workflow_id: string; source: "try_it" | "replay" };
  workflow_deleted: { workflow_id: string };
  /** Sent in for review; not in the library yet. */
  workflow_shared: { workflow_id: string };
  workflow_unshared: { workflow_id: string };
  // The plan said no: one workflow too many, one too many switched on (after a
  // downgrade), or a save with too many steps. The page already disables "new"
  // at the limit, so who used all of theirs shows in `workflow_created`.
  workflow_limit_hit: { limit: "workflows" | "enabled_workflows" | "steps" };
  // From the workflow engine, added up per five minutes: `count` in one event.
  // Real runs only, no tests. `cancelled`: switched off or deleted halfway.
  workflow_ran: { workflow_id: string; trigger: string; outcome: "succeeded" | "failed" | "cancelled"; count: number };
  // The steps in those runs, per account. `skipped`: it couldn't do its work
  // and the run went on (a permission missing, Twitch said not now).
  workflow_steps_ran: { step_type: string; outcome: "ok" | "skipped" | "failed"; count: number };
  // Something started a workflow, but it didn't run. `rate_limited`: over the
  // plan's runs per minute. Someone who may not use a command isn't in here.
  workflow_run_skipped: {
    workflow_id: string;
    trigger: string;
    reason: "rate_limited" | "too_late" | "chain_too_deep" | "check_failed" | "definition_invalid";
    count: number;
  };

  // Media library.
  media_uploaded: { mime_type: string; size_kb: number };
  media_deleted: { mime_type: string; size_kb: number };
  media_downloaded: { files: number };
  media_folder_created: { is_subfolder: boolean };
  media_folder_deleted: NoProps;
  media_moved: { files: number; folders: number };

  // Clips and VODs. `trigger` says what started a sync: the button, the
  // onboarding step, or a stream ending.
  clips_synced: { trigger: "manual" | "stream_end"; skipped: boolean; new_clip_count?: number };
  clip_folder_created: { is_subfolder: boolean };
  clip_folder_deleted: NoProps;
  clip_added_to_folder: NoProps;
  clip_removed_from_folder: NoProps;
  clip_downloaded: { orientation: "landscape" | "portrait" };
  vod_clip_created: { duration_s: number };
  stream_marker_created: NoProps;

  // Paid products. `product_gate_hit` is someone reaching for a product their
  // plan does not include.
  product_gate_hit: { product: string };
  cloud_obs_launched: NoProps;
  cloud_obs_launch_failed: {
    reason: "no_capacity" | "no_subscription" | "instance_limit" | "missing_twitch_scope" | "node_refused" | "check_failed";
    status?: number;
  };
  // "ingest" is the key the phone streams to, "output" the one a platform gets.
  ingest_key_created: { kind: "ingest" | "output" };
  ingest_key_rotated: { kind: "ingest" | "output" };
  ingest_key_deleted: { kind: "ingest" | "output" };
  auto_switcher_config_saved: NoProps;
  scene_override_set: { timed: boolean };
  scene_override_cleared: NoProps;

  // Dashboard actions no server action sees. The browser reports them through
  // POST /api/activity and they arrive with `relayed: true`.
  overlay_url_copied: { overlay_id: string; location: "create_dialog" | "card" | "editor" | "url_reset_dialog" | "onboarding" };
  cloud_obs_started: { location: "dashboard" | "deck" };
  cloud_obs_stopped: { location: "dashboard" | "deck" };
  clip_played: NoProps;
  clip_link_copied: NoProps;
  onboarding_step_completed: { step_id: string; step_index: number; total_steps: number };
  // Once per event type per editor visit, not per click: the simulators loop.
  test_alert_fired: { event_type: string; mode: "local" | "live" };
  // `held`: the auto switcher is on, so the scene was pinned as well.
  deck_scene_switched: { held: boolean };
  clips_filtered: { filters: string[] };
  deck_chat_sent: NoProps;
  stream_info_updated: NoProps;

  // Account.
  login_failed: { reason: LoginFailure };
  // The account's first visit to the dashboard of a day (UTC). `area` is the
  // part that visit started in. Null days: the first visit we counted.
  account_active: { area: ProductArea; days_since_last_visit: number | null };
  // A plan started (`previous_plan` null), changed, or ended (`plan` null).
  // Plan ids, one event per product. Sent by rest-api, within minutes.
  plan_changed: { plan: string | null; previous_plan: string | null; reason: PlanChangeReason };
  // A server action of the dashboard answered with an error. Never the message.
  action_failed: { area: ActionArea; error_code: ActionErrorCode };
  preferences_saved: Preferences;
  data_export_requested: NoProps;
  discord_unlinked: NoProps;
  // reason is left out when the person deleted it themselves.
  account_deleted: { account_age_days: number | null; reason?: "twitch_revoked" | "inactive" | "admin" };
  discord_linked: { role_status: string; source: "onboarding" | "settings" };
  discord_guild_joined: { linked: boolean };
  // The account answered the marketing email question (dashboard prompt or
  // settings). Only sent through syncMarketingConsent, which also mirrors the
  // answer onto the person.
  marketing_consent_changed: { email_opt_in: boolean; source: "dashboard_prompt" | "settings" | "email_unsubscribe" };
  // Sent by the rendered overlay itself, so they describe real use on stream
  // rather than what someone configured. Keyed on the overlay's owner.
  overlay_loaded: {
    overlay_id: string;
    render_mode: string;
    widget_types: string[];
    widget_count: number;
    has_custom_widget: boolean;
    client: OverlayClient;
    obs_version?: string;
  };
  // The first time any of the account's overlays loads in OBS: the moment
  // StreamWizard is on their stream. Once per account, never again.
  overlay_went_live: { overlay_id: string };
  overlay_heartbeat: {
    overlay_id: string;
    uptime_s: number;
    client: OverlayClient;
    // "unknown" until OBS says either way: it reports changes, not the state
    // a source loaded in.
    on_program: boolean | "unknown";
    streaming: boolean | "unknown";
    clips_played: number;
    alerts_shown: number;
  };
  // A slash command or right-click entry in our Discord server. People who
  // have not linked a StreamWizard account all share one id.
  discord_command_used: {
    command: string;
    subcommand?: string;
    kind: "slash" | "context_menu";
    linked: boolean;
    ok: boolean;
  };
  // Support tickets in our Discord server, keyed on the opener's account, so
  // their replays and events sit next to the ticket in PostHog. Only for
  // openers with a linked account. Never the subject, description or messages.
  support_ticket_opened: { ticket_number: number; category: string; product: string | null; opened_by_staff: boolean };
  support_ticket_closed: {
    ticket_number: number;
    category: string;
    product: string | null;
    close_code: string | null;
    closed_by: "opener" | "staff" | "system";
    claimed: boolean;
    duration_seconds: number;
    message_count: number | null;
  };
  // The 1-5 rating from the closing DM. The optional comment is not sent.
  support_ticket_rated: { ticket_number: number; category: string; rating: number };
  // Chat commands the Twitch bot answered in a channel, added up per five
  // minutes: `count` uses in one event. `command` only for our own defaults.
  chat_command_used: { command_type: "custom" | "default"; command?: string; count: number };
  // Public marketing pages. `$pathname` is on every event, so none of these
  // carry the page; `section` / `cta` say where on the page.
  cta_clicked: { cta: string; section: string; href: string; external: boolean };
  section_viewed: { section: string };
  // Demos add their own detail (which tab, which scene), hence the open tail.
  demo_interacted: { demo: string; action: string; first_touch: boolean; [detail: string]: unknown };
  faq_opened: { question: string };
  // A visitor landing on the 404 page. `path` is the dead URL (path only, no
  // query string). `source` says where the link was: on one of our own sites,
  // somewhere else, or nowhere (typed, bookmarked, an app). `referrer_path`
  // only for our own sites: other sites get their host and nothing more.
  // `navigation`: a full page load, or a click inside the app.
  page_not_found: {
    path: string;
    source: "internal" | "external" | "direct";
    referrer_host: string | null;
    referrer_path: string | null;
    navigation: "load" | "client";
  };

  // Blog posts, guides and challenges (the public detail pages).
  content_viewed: ContentProps;
  // The article body passing 25, 50, 75 and 100 percent, once each per view.
  content_read_depth_reached: ContentProps & { depth: 25 | 50 | 75 | 100 };
  // Seconds the tab was visible, sent when the reader leaves or hides it.
  content_read_time: ContentProps & { active_seconds: number };
  // A link inside the article. `target`: the path for our own pages, the host for others.
  content_link_clicked: ContentProps & { link_type: "internal" | "external"; target: string };
  // The /blog, /guides or /minecraft-challenges index after a search or filter
  // change. Never the query itself, only its length; `filters` names the
  // active controls.
  content_searched: { content_type: ContentType; query_length: number; result_count: number };
  content_filtered: {
    content_type: ContentType;
    filters: ("category" | "tag" | "level")[];
    tag_count: number;
    result_count: number;
  };
}

export type AppEvent = keyof EventMap;

// Events without properties can be captured with the name alone.
export type EventProps<E extends AppEvent> = NoProps extends EventMap[E]
  ? [properties?: EventMap[E]]
  : [properties: EventMap[E]];

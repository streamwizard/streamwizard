-- The auto switcher monitor speaks the new switcher (SWIRL-489).
--
-- The widget template auto-switcher-status (seeded in 20260804000000, refreshed
-- in 20260804020000) drew one bar per metric with "bad polls" against the old
-- thresholds. Now it shows the status in words, the scene on air and the
-- countdown to the next switch, from the new optional status fields (mode,
-- progress, actual_scene, pause_reason). A status without them (the old
-- service) still works: the words come from `state`, the countdown from the
-- old streaks.
--
-- Overlays made from the template are copies in overlay_widgets and are left
-- alone; they keep working because the status keeps its old fields.
-- Dollar quoting, so the JS needs no escaped quotes.

UPDATE public.overlay_widget_templates SET
  description = 'The auto switcher''s status in words, the scene on air and the countdown to the next switch. Stays small while all is well.',
  html        = $html$<div class="flex justify-center">
  <div id="card" class="inline-flex flex-col gap-1.5 rounded-2xl border px-4 py-3 backdrop-blur-sm mx-auto">
    <div class="flex items-center gap-2.5">
      <span id="dot" class="inline-flex h-2.5 w-2.5 shrink-0 rounded-full"></span>
      <span id="title" class="font-semibold leading-tight">Waiting for the switcher</span>
    </div>
    <p id="scene" class="text-[0.8em] leading-tight opacity-80"></p>
    <div id="bar" class="h-1.5 overflow-hidden rounded-full bg-white/10">
      <div id="fill" class="h-full rounded-full" style="width:0%"></div>
    </div>
    <p id="note" class="text-[0.72em] leading-tight opacity-80"></p>
  </div>
</div>$html$,
  js          = $js$
/* Auto switcher status, phone monitor edition.
 *
 * Quiet while all is well: hidden, or a small chip with the scene on air.
 * It shows when something builds up, when the switcher is paused or held, or
 * when it has no stats: the status in words, the scene on air and the
 * countdown to the next switch.
 *
 * Events (already on the overlay socket):
 *   streamwizard.auto_switcher_status  the switcher status
 *   streamwizard.obs_scene_changed     the scene OBS is on
 *
 * A status from the old switcher has no mode or progress: the words then come
 * from its state, the countdown from its streaks. Scene names are data and only
 * ever go in through textContent.
 *
 * Test with Demo mode, "Auto switcher degrade + recover".
 */

var F = {};
/* A status comes at least every 5 s while stats arrive; 15 s without one
 * means the switcher is not reporting. The switcher only sends while stats
 * arrive, so without stats (no `latest`, no stream, no picture) or while it
 * holds or pauses, silence is normal. */
var STALE_MS = 15000;

var swStatus = null;
var swStatusAt = 0;
var obsScene = null;
var attentionUntil = 0;
var ticker = null;

window.addEventListener("onWidgetLoad", function (e) {
  F = (e.detail && e.detail.fieldData) || {};
  render();
  /* Countdowns and the stale check move without an event. */
  if (!ticker) ticker = setInterval(render, 500);
});

window.addEventListener("onFieldsUpdate", function (e) {
  F = (e.detail && e.detail.fieldData) || {};
  render();
});

window.addEventListener("onEventReceived", function (e) {
  var listener = e.detail.listener;
  var event = e.detail.event;
  if (listener === "streamwizard.auto_switcher_status") {
    swStatus = event;
    swStatusAt = Date.now();
  }
  if (listener === "streamwizard.obs_scene_changed") obsScene = (event && event.sceneName) || null;
  render();
});

function bool(v, fb) { return v === undefined || v === null ? fb : v !== false; }
function color(key, fb) { return F[key] || fb; }

function remaining(ms) {
  var total = Math.max(0, Math.round(ms / 1000));
  var m = Math.floor(total / 60);
  var s = total % 60;
  return m > 0 ? m + "m " + s + "s" : s + "s";
}

/* The scene on air: what the switcher read from OBS, else the last scene
 * event, else the last switch. */
function sceneOnAir(s) {
  if (s && s.actual_scene && s.actual_scene.name) return s.actual_scene.name;
  if (obsScene) return obsScene;
  if (s && s.last_switch) return s.last_switch.to_scene;
  return null;
}

/* Seconds to the next switch and the share done, or null. */
function countdown(s, sinceFrame) {
  var p = s.progress;
  if (!p) return oldCountdown(s);
  if (!p.toward || !(p.needed_ms > 0)) return null;
  /* Starting up on the fallback scene: only the way back counts. */
  if (s.state === "startup" && p.toward !== "recover") return null;
  /* No samples while the picture is gone, but that time runs on. */
  var elapsed = (Number(p.elapsed_ms) || 0) + (p.toward === "offline" ? Math.max(0, sinceFrame) : 0);
  var done = Math.min(elapsed, p.needed_ms);
  return {
    toward: p.toward,
    left: Math.max(1, Math.ceil((p.needed_ms - done) / 1000)),
    pct: (done / p.needed_ms) * 100
  };
}

/* The old switcher: one sample a second, so a streak is seconds. It switches
 * when any signal is bad long enough and goes back when all are good. */
function oldCountdown(s) {
  var t = s.thresholds;
  var k = s.streaks;
  if (!t || !k) return null;
  var keys = ["bitrate", "rtt", "loss"];
  var best = null;
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (!k[key] || !(t[key + "_trigger_polls"] > 0)) continue;
    if (s.state === "live" && k[key].bad > 0) {
      var need = t[key + "_trigger_polls"];
      var c = { toward: "fallback", left: Math.max(1, need - k[key].bad), pct: (k[key].bad / need) * 100 };
      if (!best || c.left < best.left) best = c;
    }
    if ((s.state === "degraded" || (s.state === "offline" && s.latest)) && t[key + "_recover_polls"]) {
      var needBack = t[key + "_recover_polls"];
      var good = Math.min(k[key].good, needBack);
      var back = { toward: "recover", left: Math.max(1, needBack - good), pct: (good / needBack) * 100 };
      if (!best || back.left > best.left) best = back;
    }
  }
  return best;
}

/* [kind, title, detail]. The dashboard's words (statusText), state by state. */
function words(s, now, cd) {
  if (s.mode === "obs_unavailable") return ["idle", "OBS is not running", "The switcher waits until OBS is back."];
  /* The dashboard adds "below": the scene pickers are under it there. */
  if (s.mode === "unconfigured") return ["idle", "Scenes missing", "Pick a live scene and a connection-lost scene."];
  if (s.state === "privacy" || s.mode === "privacy") {
    return ["hold", "Privacy scene on", "The switcher keeps the privacy scene on."];
  }
  if (s.state === "override" || s.mode === "hold") {
    var held = s.override && s.override.scene_name;
    var until = s.override ? Date.parse(s.override.expires_at) : NaN;
    return ["hold", "Holding " + (held || "a scene"),
      until === until ? "The switcher takes over again in " + remaining(until - now) + "."
                      : "The switcher waits until you release it."];
  }
  if (s.state === "paused" || s.mode === "paused") {
    if (s.pause_reason === "unmanaged_scene") {
      var picked = sceneOnAir(s);
      return ["hold", picked ? "Paused, you picked the scene " + picked : "Paused, you picked another scene",
        "It starts again when you go to one of its own scenes."];
    }
    if (s.pause_reason === "manual_change") {
      return ["hold", "You changed the scene yourself", "It stays until your connection changes."];
    }
    return ["hold", "Paused", null];
  }
  if (s.state === "blind") return ["idle", "No stats coming in", "The switcher does not switch until the stats are back."];
  if (s.state === "startup") return ["startup", "Starting up", "Checking your connection before going live."];
  if (s.state === "live") {
    if (cd && cd.toward === "offline") return ["offline", "No picture coming in", "OBS switches scene if this goes on."];
    if (cd && cd.toward === "fallback") return ["building", "Bad connection", "OBS switches scene if this goes on."];
    return ["live", "Live", "Your connection is good."];
  }
  if (s.state === "degraded") {
    return ["degraded", "Bad connection", "OBS shows another scene until your connection is good again."];
  }
  if (s.state === "offline") {
    return ["offline", "Connection lost", "OBS shows the connection-lost scene until your stream is back."];
  }
  return ["waiting", "Waiting for your stream", "Start streaming and this fills in."];
}

function countdownText(cd) {
  return cd.toward === "recover" ? "Back to live in " + cd.left + " s." : "OBS switches scene in " + cd.left + " s.";
}

function accentFor(kind) {
  if (kind === "live") return color("healthyColor", "#34d399");
  if (kind === "building" || kind === "startup") return color("cautionColor", "#facc15");
  if (kind === "degraded") return color("fallbackColor", "#fb923c");
  if (kind === "offline") return color("criticalColor", "#f87171");
  if (kind === "hold") return color("overrideColor", "#a78bfa");
  return color("offlineColor", "#94a3b8");
}

/* What the card says now. */
function view(now) {
  if (!swStatus) return { kind: "idle", title: "Waiting for the switcher", detail: null, cd: null, quiet: true };
  var s = swStatus;
  var silentOk = !s.armed || !s.latest || s.state === "offline" || s.state === "blind" ||
    s.state === "override" || s.state === "paused" || s.mode === "hold" || s.mode === "paused" ||
    (s.progress && s.progress.toward === "offline");
  if (!silentOk && now - swStatusAt > STALE_MS) {
    return { kind: "idle", title: "No word from the switcher", detail: "Nothing came in for 15 s.", cd: null, quiet: false };
  }
  var cd = countdown(swStatus, now - swStatusAt);
  var w = words(swStatus, now, cd);
  var quiet = (w[0] === "live" && !cd && !swStatus.warning_shown) || w[0] === "waiting";
  return { kind: w[0], title: w[1], detail: w[2], cd: cd, quiet: quiet };
}

function render() {
  var now = Date.now();
  var v = view(now);
  /* Something was wrong: keep the card up a moment after it is good again. */
  if (!v.quiet) attentionUntil = now + (Number(F.holdSeconds) || 6) * 1000;
  var goodAgain = v.quiet && v.kind === "live" && now < attentionUntil;
  var full = !v.quiet || goodAgain;
  var compact = !full && F.idleDisplay === "compact";
  var accent = accentFor(v.kind);
  var scene = sceneOnAir(swStatus);

  var card = document.getElementById("card");
  card.classList.toggle("shown", full || compact);
  card.classList.toggle("compact", compact);
  card.style.background = F.background || "rgba(0,0,0,0.72)";
  card.style.color = F.textColor || "#ffffff";
  card.style.fontSize = (Number(F.fontSize) || 20) + "px";
  card.style.borderColor = v.kind === "live" || v.kind === "idle" || v.kind === "waiting" ? "rgba(255,255,255,0.12)" : accent + "66";

  document.getElementById("dot").style.background = accent;
  document.getElementById("title").textContent = compact && scene ? scene : v.title;
  setLine("scene", full && scene ? "On air: " + scene : "");

  var showCd = full && v.cd && bool(F.showCountdown, true);
  var bar = document.getElementById("bar");
  bar.style.display = showCd && bool(F.showBars, true) ? "" : "none";
  if (showCd) {
    var fill = document.getElementById("fill");
    fill.style.width = Math.min(100, Math.max(0, v.cd.pct)) + "%";
    fill.style.background = v.cd.toward === "recover" ? color("recoverColor", "#34d399") : accent;
  }
  var warned = v.kind === "live" && swStatus && swStatus.warning_shown;
  var note = goodAgain ? "Good again." : showCd ? countdownText(v.cd) : warned ? "The warning source is on." : v.detail;
  setLine("note", full && note ? note : "");
}

function setLine(id, text) {
  var el = document.getElementById(id);
  el.textContent = text;
  el.style.display = text ? "" : "none";
}
$js$,
  extra_css   = $css$/* Hidden until the first render decides; fades, unless reduced motion is on. */
#card {
  opacity: 0;
  visibility: hidden;
  min-width: 260px;
  transition: opacity 0.35s ease-out, visibility 0.35s, border-color 0.4s;
}
#card.shown {
  opacity: 1;
  visibility: visible;
}
#card.compact {
  opacity: 0.85;
  padding: 0.35em 0.7em;
  border-radius: 9999px;
  min-width: 0;
}
#card.compact #title {
  font-size: 0.8em;
  font-weight: 500;
}
#card.compact #scene,
#card.compact #bar,
#card.compact #note {
  display: none !important;
}
#fill {
  transition: width 0.3s ease-out;
}
@media (prefers-reduced-motion: reduce) {
  #card,
  #fill {
    transition: none;
  }
}$css$,
  fields      = '{"card": {"type": "group", "label": "Card", "fields": {"textColor": {"type": "colorpicker", "label": "Text", "value": "#ffffff"}, "background": {"type": "text", "label": "Background (any CSS color)", "value": "rgba(0,0,0,0.72)"}}}, "colors": {"type": "group", "label": "Colors (the words always say the same)", "fields": {"healthyColor": {"type": "colorpicker", "label": "Live", "value": "#34d399"}, "cautionColor": {"type": "colorpicker", "label": "Starting up or counting down", "value": "#facc15"}, "fallbackColor": {"type": "colorpicker", "label": "Bad connection", "value": "#fb923c"}, "criticalColor": {"type": "colorpicker", "label": "Connection lost", "value": "#f87171"}, "recoverColor": {"type": "colorpicker", "label": "Going back to live", "value": "#34d399"}, "overrideColor": {"type": "colorpicker", "label": "Held or paused", "value": "#a78bfa"}, "offlineColor": {"type": "colorpicker", "label": "No stream or no stats", "value": "#94a3b8"}}}, "fontSize": {"max": 48, "min": 10, "step": 1, "type": "slider", "label": "Text size (px)", "value": 20}, "idleDisplay": {"type": "dropdown", "label": "When all is well", "value": "hidden", "options": [{"label": "Hide the widget", "value": "hidden"}, {"label": "Small chip with the scene on air", "value": "compact"}]}, "showCountdown": {"type": "checkbox", "label": "Show the countdown to the next switch", "value": true}, "showBars": {"type": "checkbox", "label": "Show the countdown bar", "value": true}, "holdSeconds": {"max": 30, "min": 1, "step": 1, "type": "slider", "label": "Keep showing after it is good again (seconds)", "value": 6}}'::jsonb
WHERE slug = 'auto-switcher-status';

UPDATE public.overlay_templates SET
  description = 'Shows the auto switcher''s status in words, the scene on air and the countdown to the next switch. Stays small until something builds up.'
WHERE slug = 'auto-switcher-monitor';

-- The template item's field values: showMeasured is gone.
UPDATE public.overlay_template_items SET
  config = '{"field_values": {"fontSize": 22, "showBars": true, "idleDisplay": "compact", "showCountdown": true}}'::jsonb
WHERE template_id = (SELECT id FROM public.overlay_templates WHERE slug = 'auto-switcher-monitor')
  AND type = 'custom_widget';

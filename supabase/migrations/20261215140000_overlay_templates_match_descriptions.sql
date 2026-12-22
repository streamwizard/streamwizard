-- Rebuild the starter overlay templates so they look like what their names,
-- descriptions and onboarding previews promise, and like something a streamer
-- would actually put on stream.
--
--   starting-soon   Was three lines of white text on a transparent canvas.
--                   Now an animated glow backdrop, a "Welcome in" tag, a big
--                   title and countdown, and a bottom bar with the latest
--                   follower and a clock.
--   just-chatting   Said "room for your camera and chat" but had only a label
--                   and a clock. Now a glowing camera frame, a chat panel, a
--                   gradient title tag, the latest follower and a clock.
--   clips-showcase  Said "recent clips" but shuffles the whole library
--                   (20260806120000), and was a bare label over a full-screen
--                   clip. Now the clip plays in a glowing frame on the glow
--                   backdrop, next to a "Be right back" title.
--
-- Two custom-widget templates carry the look (glow-backdrop, glow-frame); the
-- text, countdown, clock, chat and labels stay core widgets so they can be
-- edited in the inspector like any other.
--
-- Only the catalog changes: overlays already made from a template are the
-- streamer's own copies and keep what they have. Safe to re-run: widget
-- templates insert once, and each starter's items are replaced as a set.

-- ---------------------------------------------------------------------------
-- Widget templates the starters are built from (also offered in the library)
-- ---------------------------------------------------------------------------
INSERT INTO public.overlay_widget_templates (slug, name, description, tags, html, js, extra_css, fields, sort_order)
VALUES (
  'glow-backdrop',
  'Glow backdrop',
  $sw$A dark background with soft colour glows that slowly drift across it. Made for starting soon, BRB and ending screens.$sw$,
  ARRAY['background']::text[],
  $sw$<div class="sw-aurora">
  <div class="sw-blob sw-b1"></div>
  <div class="sw-blob sw-b2"></div>
  <div class="sw-blob sw-b3"></div>
  <div id="sw-grid" class="sw-grid"></div>
  <div class="sw-vignette"></div>
</div>$sw$,
  $sw$/* Glow backdrop: a dark base with slow, soft colour glows drifting across
 * it. Pure CSS, so it costs OBS almost nothing. Change the colours, the glow
 * strength and the speed in the widget settings. */
(function () {
  if (fieldData.showGrid === false) {
    document.getElementById('sw-grid').style.display = 'none';
  }
})();$sw$,
  $sw$.sw-aurora {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: {{baseColor}};
}
.sw-blob {
  position: absolute;
  width: 70%;
  aspect-ratio: 1;
  border-radius: 50%;
  opacity: {{glowStrength}};
  will-change: transform;
  animation: sw-drift calc({{motionSeconds}} * 1s) ease-in-out infinite alternate;
}
.sw-b1 {
  left: -18%;
  top: -40%;
  background: radial-gradient(circle at center, {{glowA}} 0%, transparent 62%);
}
.sw-b2 {
  right: -22%;
  bottom: -48%;
  background: radial-gradient(circle at center, {{glowB}} 0%, transparent 62%);
  animation-delay: calc({{motionSeconds}} * -0.5s);
  animation-direction: alternate-reverse;
}
.sw-b3 {
  left: 30%;
  top: 25%;
  width: 45%;
  opacity: calc({{glowStrength}} * 0.55);
  background: radial-gradient(circle at center, {{glowC}} 0%, transparent 60%);
  animation-delay: calc({{motionSeconds}} * -0.25s);
}
.sw-grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(to right, rgba(255, 255, 255, 0.05) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(255, 255, 255, 0.05) 1px, transparent 1px);
  background-size: 64px 64px;
  background-position: center center;
  -webkit-mask-image: radial-gradient(ellipse 60% 55% at center, #000 0%, transparent 100%);
  mask-image: radial-gradient(ellipse 60% 55% at center, #000 0%, transparent 100%);
}
.sw-vignette {
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse 85% 85% at center, transparent 55%, rgba(0, 0, 0, 0.55) 100%);
}
@keyframes sw-drift {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  50% { transform: translate3d(6%, 4%, 0) scale(1.08); }
  100% { transform: translate3d(-4%, 7%, 0) scale(0.96); }
}$sw$,
  $sw${"baseColor":{"type":"colorpicker","label":"Background","value":"#0c0a1d"},"colors":{"type":"group","label":"Glow colours","fields":{"glowA":{"type":"colorpicker","label":"Glow 1","value":"#7c5cff"},"glowB":{"type":"colorpicker","label":"Glow 2","value":"#fe8bbb"},"glowC":{"type":"colorpicker","label":"Glow 3","value":"#ffbd7a"}}},"glowStrength":{"type":"slider","label":"Glow strength","value":0.55,"min":0,"max":1,"step":0.05},"motionSeconds":{"type":"slider","label":"Seconds per drift","value":24,"min":6,"max":60,"step":1},"showGrid":{"type":"checkbox","label":"Show grid","value":true}}$sw$::jsonb,
  2
)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.overlay_widget_templates (slug, name, description, tags, html, js, extra_css, fields, sort_order)
VALUES (
  'glow-frame',
  'Glow frame',
  $sw$A gradient border with a soft glow for your camera or a clip. The middle stays see-through.$sw$,
  ARRAY['frame', 'camera']::text[],
  $sw$<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@700&display=swap" />
<div class="sw-frame-wrap">
  <div class="sw-frame-glow-wrap"><div class="sw-frame-glow"></div></div>
  <div class="sw-frame-border"></div>
  <div id="sw-tag" class="sw-frame-tag"><span class="sw-dot"></span><span id="sw-tag-text"></span></div>
</div>$sw$,
  $sw$/* Glow frame: a gradient border with a soft glow, to put around your camera
 * or a clip. The middle stays see-through. Leave the tag text empty to hide
 * the little label on the top edge. */
(function () {
  var text = (fieldData.tagText || '').trim();
  if (!text) {
    document.getElementById('sw-tag').style.display = 'none';
    return;
  }
  document.getElementById('sw-tag-text').textContent = text;
})();$sw$,
  $sw$.sw-frame-wrap {
  position: absolute;
  inset: 0;
  --sw-pad: 48px;
}
/* The middle of the item, inset by the glow room, is the hole: exactly the
 * area your camera or clip goes in. The border sits just outside it. */
.sw-frame-border,
.sw-frame-glow {
  position: absolute;
  inset: calc(var(--sw-pad) - {{borderWidth}} * 1px);
  border-radius: calc({{cornerRadius}} * 1px);
  padding: calc({{borderWidth}} * 1px);
  background: linear-gradient(135deg, {{colorA}}, {{colorB}} 55%, {{colorC}});
  background-size: 200% 200%;
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
}
.sw-frame-border {
  animation: sw-shine calc({{motionSeconds}} * 1s) ease-in-out infinite alternate;
}
/* The blur sits on a wrapper: a filter on the masked element itself would
 * run before the mask and get cut back to a hard edge. */
.sw-frame-glow-wrap {
  position: absolute;
  inset: 0;
  padding: calc(var(--sw-pad) - {{borderWidth}} * 1px);
  filter: blur(calc({{glowSize}} * 0.5px));
  opacity: {{glowStrength}};
  /* Masks run after filters, so this keeps the blur out of the hole: the
   * glow only spreads outwards, never over the camera or clip. */
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
}
.sw-frame-glow {
  inset: calc(var(--sw-pad) - {{borderWidth}} * 1px - 12px);
  padding: 12px;
}
.sw-frame-tag {
  position: absolute;
  left: calc(var(--sw-pad) + 24px);
  top: calc(var(--sw-pad) - {{borderWidth}} * 0.5px);
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 18px;
  border-radius: 999px;
  background: linear-gradient(90deg, {{colorA}}, {{colorB}});
  color: #fff;
  font: 700 20px/1 "Outfit", "Inter", system-ui, sans-serif;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
}
.sw-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #fff;
  animation: sw-pulse 1.6s ease-in-out infinite;
}
@keyframes sw-shine {
  0% { background-position: 0% 50%; }
  100% { background-position: 100% 50%; }
}
@keyframes sw-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.8); }
}$sw$,
  $sw${"tagText":{"type":"text","label":"Tag on the top edge (empty hides it)","value":""},"colors":{"type":"group","label":"Colours","fields":{"colorA":{"type":"colorpicker","label":"Start","value":"#9e7aff"},"colorB":{"type":"colorpicker","label":"Middle","value":"#fe8bbb"},"colorC":{"type":"colorpicker","label":"End","value":"#ffbd7a"}}},"borderWidth":{"type":"slider","label":"Border width (px)","value":6,"min":1,"max":16,"step":1},"cornerRadius":{"type":"slider","label":"Corner radius (px)","value":8,"min":0,"max":80,"step":1},"glowSize":{"type":"slider","label":"Glow size (px)","value":24,"min":0,"max":30,"step":1},"glowStrength":{"type":"slider","label":"Glow strength","value":0.7,"min":0,"max":1,"step":0.05},"motionSeconds":{"type":"slider","label":"Seconds per shimmer","value":6,"min":2,"max":30,"step":1}}$sw$::jsonb,
  3
)
ON CONFLICT (slug) DO NOTHING;

-- ---------------------------------------------------------------------------
-- The three starters: copy, then their items rebuilt from scratch
-- ---------------------------------------------------------------------------
UPDATE public.overlay_templates SET description = $sw$An animated glow backdrop with a big title, a countdown, your latest follower and a clock. Point OBS at it and go get your coffee.$sw$ WHERE slug = 'starting-soon';

DELETE FROM public.overlay_template_items
 WHERE template_id = (SELECT id FROM public.overlay_templates WHERE slug = 'starting-soon');

INSERT INTO public.overlay_template_items (template_id, type, x, y, w, h, z_index, label, config, widget_template_id, sort_order) VALUES
  ((SELECT id FROM public.overlay_templates WHERE slug = 'starting-soon'), 'custom_widget', 0, 0, 1920, 1080, 0, 'Glow backdrop',
   $sw${"field_values":{}}$sw$::jsonb,
   (SELECT id FROM public.overlay_widget_templates WHERE slug = 'glow-backdrop'), 0),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'starting-soon'), 'shape_widget', 820, 286, 280, 58, 1, 'Tag background',
   $sw${"shape":"rectangle","fillType":"gradient","fillColor":"#9e7aff","gradientColor":"#fe8bbb","gradientAngle":90,"fillOpacity":1,"strokeWidth":0,"rounding":100}$sw$::jsonb,
   NULL, 1),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'starting-soon'), 'text_widget', 820, 286, 280, 58, 2, 'Tag',
   $sw${"text":"Welcome in","fontSize":26,"color":"#ffffff","align":"center","fontWeight":700,"fontFamily":"Outfit","textShadow":false}$sw$::jsonb,
   NULL, 2),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'starting-soon'), 'text_widget', 260, 360, 1400, 200, 2, 'Title',
   $sw${"text":"Starting soon","fontSize":164,"color":"#ffffff","align":"center","fontWeight":700,"fontFamily":"Outfit","textShadow":true}$sw$::jsonb,
   NULL, 3),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'starting-soon'), 'timer_widget', 610, 570, 700, 150, 2, 'Countdown',
   $sw${"countdownMode":"duration","durationSeconds":300,"targetAtIso":"2026-12-15T20:00:00.000Z","finishedText":"Any second now","fontSize":120,"color":"#e4dcff","align":"center","fontWeight":600,"fontFamily":"Outfit"}$sw$::jsonb,
   NULL, 4),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'starting-soon'), 'shape_widget', 96, 936, 1728, 2, 1, 'Divider',
   $sw${"shape":"rectangle","fillType":"solid","fillColor":"#ffffff","fillOpacity":0.14,"strokeWidth":0,"rounding":0}$sw$::jsonb,
   NULL, 5),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'starting-soon'), 'label_widget', 96, 962, 900, 64, 2, 'Latest follower',
   $sw${"labelId":"latest_follower","prefix":"Latest follower","layout":"inline","emptyText":"","animation":"pop","fontFamily":"Outfit","fontSize":28,"fontWeight":600,"color":"#ffffff","prefixColor":"#c4b5fd","align":"left","textShadow":true}$sw$::jsonb,
   NULL, 6),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'starting-soon'), 'clock_widget', 1524, 962, 300, 64, 2, 'Clock',
   $sw${"fontSize":28,"color":"#e4dcff","align":"right","fontWeight":600,"fontFamily":"Outfit","timeZone":"","showDate":false,"showTime":true,"dateStyle":"medium","timeStyle":"short","hour12":false,"showSeconds":false,"layout":"inline"}$sw$::jsonb,
   NULL, 7);

UPDATE public.overlay_templates SET description = $sw$A glowing frame for your camera, live chat, your latest follower, sub, cheer and raid, and a clock. Put your camera in the frame and start talking.$sw$ WHERE slug = 'just-chatting';

DELETE FROM public.overlay_template_items
 WHERE template_id = (SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting');

INSERT INTO public.overlay_template_items (template_id, type, x, y, w, h, z_index, label, config, widget_template_id, sort_order) VALUES
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'custom_widget', 106, 146, 1248, 744, 1, 'Camera frame',
   $sw${"field_values":{"tagText":"Live"}}$sw$::jsonb,
   (SELECT id FROM public.overlay_widget_templates WHERE slug = 'glow-frame'), 0),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 1376, 194, 464, 648, 1, 'Chat panel',
   $sw${"shape":"rectangle","fillType":"solid","fillColor":"#0c0a1d","fillOpacity":0.62,"strokeWidth":0,"rounding":9}$sw$::jsonb,
   NULL, 1),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'text_widget', 1396, 206, 300, 48, 2, 'Chat heading',
   $sw${"text":"Chat","fontSize":26,"color":"#c4b5fd","align":"left","fontWeight":700,"fontFamily":"Outfit","textShadow":false}$sw$::jsonb,
   NULL, 2),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'chat_widget', 1388, 254, 440, 576, 2, 'Chat',
   $sw${"preset":"bubbles","fontFamily":"Inter","fontSize":22,"fontWeight":500,"textColor":"#ffffff","nameColorMode":"user","backgroundColor":"#1b1736","backgroundOpacity":0.9,"radius":14,"gap":8,"padding":10,"textShadow":false,"layout":"vertical","direction":"bottom_up","animationIn":"slide_up","maxMessages":20,"fadeAfterSeconds":0,"showBadges":true,"hideCommands":true}$sw$::jsonb,
   NULL, 3),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 154, 900, 403, 92, 1, 'Latest follower card',
   $sw${"shape":"rectangle","fillType":"solid","fillColor":"#0c0a1d","fillOpacity":0.62,"strokeWidth":0,"rounding":30}$sw$::jsonb,
   NULL, 4),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 170, 922, 6, 48, 2, 'Latest follower accent',
   $sw${"shape":"rectangle","fillType":"gradient","fillColor":"#9e7aff","gradientColor":"#fe8bbb","gradientAngle":180,"fillOpacity":1,"strokeWidth":0,"rounding":100}$sw$::jsonb,
   NULL, 5),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'label_widget', 188, 908, 357, 76, 2, 'Latest follower',
   $sw${"labelId":"latest_follower","template":"","prefix":"Latest follower","layout":"stacked","emptyText":"None yet","animation":"pop","fontFamily":"Outfit","fontSize":30,"fontWeight":600,"color":"#ffffff","prefixColor":"#c4b5fd","align":"left","textShadow":false}$sw$::jsonb,
   NULL, 6),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 581, 900, 403, 92, 1, 'Latest sub card',
   $sw${"shape":"rectangle","fillType":"solid","fillColor":"#0c0a1d","fillOpacity":0.62,"strokeWidth":0,"rounding":30}$sw$::jsonb,
   NULL, 7),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 597, 922, 6, 48, 2, 'Latest sub accent',
   $sw${"shape":"rectangle","fillType":"gradient","fillColor":"#9e7aff","gradientColor":"#fe8bbb","gradientAngle":180,"fillOpacity":1,"strokeWidth":0,"rounding":100}$sw$::jsonb,
   NULL, 8),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'label_widget', 615, 908, 357, 76, 2, 'Latest sub',
   $sw${"labelId":"latest_subscriber","template":"","prefix":"Latest sub","layout":"stacked","emptyText":"None yet","animation":"pop","fontFamily":"Outfit","fontSize":30,"fontWeight":600,"color":"#ffffff","prefixColor":"#c4b5fd","align":"left","textShadow":false}$sw$::jsonb,
   NULL, 9),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 1008, 900, 403, 92, 1, 'Latest cheer card',
   $sw${"shape":"rectangle","fillType":"solid","fillColor":"#0c0a1d","fillOpacity":0.62,"strokeWidth":0,"rounding":30}$sw$::jsonb,
   NULL, 10),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 1024, 922, 6, 48, 2, 'Latest cheer accent',
   $sw${"shape":"rectangle","fillType":"gradient","fillColor":"#9e7aff","gradientColor":"#fe8bbb","gradientAngle":180,"fillOpacity":1,"strokeWidth":0,"rounding":100}$sw$::jsonb,
   NULL, 11),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'label_widget', 1042, 908, 357, 76, 2, 'Latest cheer',
   $sw${"labelId":"latest_cheer","template":"{name} \u00b7 {amount} bits","prefix":"Latest cheer","layout":"stacked","emptyText":"None yet","animation":"pop","fontFamily":"Outfit","fontSize":30,"fontWeight":600,"color":"#ffffff","prefixColor":"#c4b5fd","align":"left","textShadow":false}$sw$::jsonb,
   NULL, 12),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 1435, 900, 403, 92, 1, 'Latest raid card',
   $sw${"shape":"rectangle","fillType":"solid","fillColor":"#0c0a1d","fillOpacity":0.62,"strokeWidth":0,"rounding":30}$sw$::jsonb,
   NULL, 13),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 1451, 922, 6, 48, 2, 'Latest raid accent',
   $sw${"shape":"rectangle","fillType":"gradient","fillColor":"#9e7aff","gradientColor":"#fe8bbb","gradientAngle":180,"fillOpacity":1,"strokeWidth":0,"rounding":100}$sw$::jsonb,
   NULL, 14),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'label_widget', 1469, 908, 357, 76, 2, 'Latest raid',
   $sw${"labelId":"latest_raid","template":"{name} \u00b7 {amount} viewers","prefix":"Latest raid","layout":"stacked","emptyText":"None yet","animation":"pop","fontFamily":"Outfit","fontSize":30,"fontWeight":600,"color":"#ffffff","prefixColor":"#c4b5fd","align":"left","textShadow":false}$sw$::jsonb,
   NULL, 15),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'shape_widget', 1640, 64, 200, 64, 1, 'Clock background',
   $sw${"shape":"rectangle","fillType":"solid","fillColor":"#0c0a1d","fillOpacity":0.6,"strokeWidth":0,"rounding":100}$sw$::jsonb,
   NULL, 16),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'just-chatting'), 'clock_widget', 1640, 64, 200, 64, 2, 'Clock',
   $sw${"fontSize":28,"color":"#e4dcff","align":"center","fontWeight":600,"fontFamily":"Outfit","timeZone":"","showDate":false,"showTime":true,"dateStyle":"medium","timeStyle":"short","hour12":false,"showSeconds":false,"layout":"inline"}$sw$::jsonb,
   NULL, 17);

UPDATE public.overlay_templates SET description = $sw$Your clips play in a glowing frame on an animated backdrop, next to a Be right back title. Great for breaks and stream intros.$sw$ WHERE slug = 'clips-showcase';

DELETE FROM public.overlay_template_items
 WHERE template_id = (SELECT id FROM public.overlay_templates WHERE slug = 'clips-showcase');

INSERT INTO public.overlay_template_items (template_id, type, x, y, w, h, z_index, label, config, widget_template_id, sort_order) VALUES
  ((SELECT id FROM public.overlay_templates WHERE slug = 'clips-showcase'), 'custom_widget', 0, 0, 1920, 1080, 0, 'Glow backdrop',
   $sw${"field_values":{}}$sw$::jsonb,
   (SELECT id FROM public.overlay_widget_templates WHERE slug = 'glow-backdrop'), 0),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'clips-showcase'), 'clips_widget', 672, 216, 1152, 648, 1, 'Clips',
   $sw${"sourceMode":"all","folderIds":[],"gameIds":[],"creatorIds":[],"timeWindow":"all","sort":"random","minViewCount":0,"isFeaturedOnly":false,"clipMuted":false,"clipVolume":1,"clipTransition":"cut","clipTransitionMs":600}$sw$::jsonb,
   NULL, 1),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'clips-showcase'), 'custom_widget', 624, 168, 1248, 744, 2, 'Clip frame',
   $sw${"field_values":{"tagText":"Clips"}}$sw$::jsonb,
   (SELECT id FROM public.overlay_widget_templates WHERE slug = 'glow-frame'), 2),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'clips-showcase'), 'shape_widget', 96, 330, 250, 54, 1, 'Tag background',
   $sw${"shape":"rectangle","fillType":"gradient","fillColor":"#9e7aff","gradientColor":"#fe8bbb","gradientAngle":90,"fillOpacity":1,"strokeWidth":0,"rounding":100}$sw$::jsonb,
   NULL, 3),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'clips-showcase'), 'text_widget', 96, 330, 250, 54, 2, 'Tag',
   $sw${"text":"Short break","fontSize":24,"color":"#ffffff","align":"center","fontWeight":700,"fontFamily":"Outfit","textShadow":false}$sw$::jsonb,
   NULL, 4),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'clips-showcase'), 'text_widget', 84, 400, 560, 260, 2, 'Title',
   $sw${"text":"Be right back","fontSize":112,"color":"#ffffff","align":"left","fontWeight":700,"fontFamily":"Outfit","textShadow":true}$sw$::jsonb,
   NULL, 5),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'clips-showcase'), 'text_widget', 88, 672, 500, 100, 2, 'Subtitle',
   $sw${"text":"Enjoy some clips while you wait.","fontSize":32,"color":"#c4b5fd","align":"left","fontWeight":500,"fontFamily":"Outfit","textShadow":false}$sw$::jsonb,
   NULL, 6),
  ((SELECT id FROM public.overlay_templates WHERE slug = 'clips-showcase'), 'clock_widget', 88, 962, 300, 64, 2, 'Clock',
   $sw${"fontSize":28,"color":"#e4dcff","align":"left","fontWeight":600,"fontFamily":"Outfit","timeZone":"","showDate":false,"showTime":true,"dateStyle":"medium","timeStyle":"short","hour12":false,"showSeconds":false,"layout":"inline"}$sw$::jsonb,
   NULL, 7);

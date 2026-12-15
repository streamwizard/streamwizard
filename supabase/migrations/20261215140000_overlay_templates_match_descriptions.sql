-- Make the starter overlay templates look like what their names, descriptions
-- and onboarding previews promise.
--
--   starting-soon   The preview is a full screen, the template was three lines
--                   of white text on a transparent canvas. It gets a dark
--                   backdrop behind the title, countdown and clock.
--   just-chatting   "Room for your camera and chat", and the preview draws a
--                   camera frame and a chat column, but the template had only a
--                   label and a clock. It gets a live chat widget and a camera
--                   frame where the preview shows them, and the label gets a
--                   backing so it reads over a camera.
--   clips-showcase  Said "recent clips", but plays the whole library shuffled
--                   (20260806120000). The copy now says that, and the
--                   "Be right back" label gets a backing so it reads over video.
--
-- Only the catalog changes: overlays already made from a template are the
-- streamer's own copies and keep what they have.

-- ---------------------------------------------------------------------------
-- Copy
-- ---------------------------------------------------------------------------
UPDATE public.overlay_templates
   SET description = 'Big title, a five-minute countdown and a clock on a dark backdrop. Point OBS at it and go get your coffee.'
 WHERE slug = 'starting-soon';

UPDATE public.overlay_templates
   SET description = 'Live chat, a frame for your camera, a label and a clock. Put your camera in the frame and start talking.'
 WHERE slug = 'just-chatting';

UPDATE public.overlay_templates
   SET description = 'Shuffles through your clips with a Be right back label on top. Great for BRB screens and stream intros.'
 WHERE slug = 'clips-showcase';

-- ---------------------------------------------------------------------------
-- starting-soon: a full-screen backdrop under the existing three items
-- ---------------------------------------------------------------------------
INSERT INTO public.overlay_template_items (template_id, type, x, y, w, h, z_index, label, config, widget_template_id, sort_order)
SELECT t.id, 'shape_widget', 0, 0, 1920, 1080, 0,
  'Backdrop',
  '{"shape":"rectangle","fillType":"gradient","fillColor":"#27272a","gradientColor":"#09090b","gradientAngle":135,"fillOpacity":1,"strokeWidth":0,"rounding":0}'::jsonb,
  NULL,
  -1
  FROM public.overlay_templates t
 WHERE t.slug = 'starting-soon'
   AND NOT EXISTS (
     SELECT 1 FROM public.overlay_template_items i
      WHERE i.template_id = t.id AND i.label = 'Backdrop'
   );

-- ---------------------------------------------------------------------------
-- just-chatting: camera frame and chat column, laid out like the preview
-- ---------------------------------------------------------------------------
INSERT INTO public.overlay_template_items (template_id, type, x, y, w, h, z_index, label, config, widget_template_id, sort_order)
SELECT t.id, 'shape_widget', 154, 194, 1152, 648, 1,
  'Camera frame',
  '{"shape":"rectangle","fillType":"none","fillColor":"#9e7aff","fillOpacity":0,"strokeType":"solid","strokeColor":"#9e7aff","strokeWidth":6,"rounding":0}'::jsonb,
  NULL,
  2
  FROM public.overlay_templates t
 WHERE t.slug = 'just-chatting'
   AND NOT EXISTS (
     SELECT 1 FROM public.overlay_template_items i
      WHERE i.template_id = t.id AND i.label = 'Camera frame'
   );

INSERT INTO public.overlay_template_items (template_id, type, x, y, w, h, z_index, label, config, widget_template_id, sort_order)
SELECT t.id, 'chat_widget', 1400, 194, 440, 648, 2,
  'Chat',
  '{"preset":"bubbles","fontSize":22,"fontWeight":500,"textColor":"#ffffff","nameColorMode":"user","backgroundColor":"#0b0b12","backgroundOpacity":0.7,"radius":12,"gap":8,"padding":12,"textShadow":true,"layout":"vertical","direction":"bottom_up","animationIn":"slide_up","maxMessages":20,"fadeAfterSeconds":0,"showBadges":true,"hideCommands":true}'::jsonb,
  NULL,
  3
  FROM public.overlay_templates t
 WHERE t.slug = 'just-chatting'
   AND NOT EXISTS (
     SELECT 1 FROM public.overlay_template_items i
      WHERE i.template_id = t.id AND i.label = 'Chat'
   );

-- The label sits on top of a camera, so it gets a dark backing sized to the text.
UPDATE public.overlay_template_items i
   SET x = 77, y = 918, w = 300, h = 70, z_index = 4,
       config = i.config || '{"backgroundColor":"#000000","backgroundOpacity":0.6,"backgroundRounding":30,"textShadow":false,"align":"center"}'::jsonb
  FROM public.overlay_templates t
 WHERE t.id = i.template_id
   AND t.slug = 'just-chatting'
   AND i.label = 'Stream label';

UPDATE public.overlay_template_items i
   SET z_index = 5
  FROM public.overlay_templates t
 WHERE t.id = i.template_id
   AND t.slug = 'just-chatting'
   AND i.label = 'Clock';

-- ---------------------------------------------------------------------------
-- clips-showcase: a backing for the label so it reads over any clip
-- ---------------------------------------------------------------------------
UPDATE public.overlay_template_items i
   SET w = 330,
       config = i.config || '{"backgroundColor":"#000000","backgroundOpacity":0.6,"backgroundRounding":30,"textShadow":false,"align":"center"}'::jsonb
  FROM public.overlay_templates t
 WHERE t.id = i.template_id
   AND t.slug = 'clips-showcase'
   AND i.label = 'BRB label';
